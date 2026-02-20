// @ts-nocheck
import { WebSocket } from 'ws';
import { IncomingMessage } from 'http';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { handleAIGameRequest } from './aiPlayer';
import { handleGameRequest } from './handlers/handleGameRequest';
import { handleGameRequestAccepted } from './handlers/handleGameRequestAccepted';
import { handleGameRequestDeclined } from './handlers/handleGameRequestDeclined';
import { handleGameStart } from './handlers/handleGameStart';
import { handleIdentify } from './handlers/handleIdentify';
import { handleOnlineUsersRequest } from './handlers/handleOnlineUsersRequest';
import { handlePlayerReady } from './handlers/handlePlayerReady';
import { handleUpdateStake } from './handlers/handleUpdateStake';
import { handleMove } from './handlers/moves';
import { handleTournamentRequest } from './handlers/tournaments';
import { handlePongResponse } from './heartbeatCleanup';
import { clients, gameStates } from './state'; // ✅ Added gameStates import
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { handleDisconnect } from './wsUtil';

// Define ExtendedWebSocket
export interface ExtendedWebSocket extends WebSocket {
  isAlive?: boolean;
  pongTimeout?: NodeJS.Timeout;
  _id?: string;
  lastPingTime?: number;
  isIdentified?: boolean;
  db?: any;
  upgradeReq?: IncomingMessage;
  req?: IncomingMessage;
}

// --- UTILS ---

const isValidDeviceId = (id: string | undefined | null): boolean => {
  if (!id) return false;
  const s = id.toString().trim().toLowerCase();
  return (
    s !== 'undefined' && s !== 'null' && !s.includes('dummy') && s.length > 5
  );
};

const clearPongTimeout = (ws: ExtendedWebSocket) => {
  try {
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }
  } catch (error) {
    console.warn('Error clearing pong timeout:', error);
  }
};

const markConnectionAlive = (ws: ExtendedWebSocket) => {
  try {
    ws.isAlive = true;
  } catch (error) {
    console.warn('Error marking connection alive:', error);
  }
};

const sendErrorResponse = (
  ws: ExtendedWebSocket,
  message: string,
  receivedType?: string,
) => {
  try {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.ERROR,
          data: { message, ...(receivedType && { receivedType }) },
        }),
      );
    }
  } catch (error) {
    console.warn('Error sending error response:', error);
  }
};

const sendHeartbeatAck = (ws: ExtendedWebSocket) => {
  try {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'HEARTBEAT_ACK' }));
    }
  } catch (error) {
    console.warn('Error sending heartbeat ack:', error);
  }
};

const handleEmojiMessage = (data: any) => {
  try {
    const client = clients.get(data.to!);
    if (client?.ws.readyState === WebSocket.OPEN) {
      client.ws.send(
        JSON.stringify({ type: WebSocketMessageType.EMOJI_MESSAGE, data }),
      );
    }
  } catch (error) {
    console.warn('Error handling emoji message:', error);
  }
};

// --- MESSAGE HANDLERS ---

type MessageHandler = (props: {
  ws: ExtendedWebSocket;
  data: any;
}) => Promise<void> | void;

const messageHandlers: Record<string, MessageHandler> = {
  [WebSocketMessageType.IDENTIFY]: async ({ ws, data }) => {
    try {
      if (ws.isIdentified) return;

      const { User } = ws.db;

      if (!data._id && data.deviceId && User) {
        try {
          const user = await User.findOne({ deviceId: data.deviceId }).select(
            '_id',
          );
          if (user) data._id = user._id.toString();
        } catch (dbError) {
          console.error(
            'Error finding user by deviceId during IDENTIFY:',
            dbError,
          );
        }
      }

      await handleIdentify({ ws, data });
      ws.isIdentified = true;
    } catch (error) {
      console.warn('Error in IDENTIFY handler:', error);
      ws.isIdentified = false;
      sendErrorResponse(ws, 'Failed to identify user');
    }
  },
  [WebSocketMessageType.ONLINE_USERS]: async ({ ws }) => {
    try {
      broadcastOnlineUsers();
    } catch (error) {
      console.warn('Error in ONLINE_USERS handler:', error);
    }
  },
  [WebSocketMessageType.UPDATE_STAKE]: async ({ ws, data }) => {
    console.log('====== UPDATE_STAKE  ======');

    try {
      await handleUpdateStake({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to update stake');
    }
  },
  [WebSocketMessageType.START]: async ({ ws, data }) => {
    try {
      await handleGameStart({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to start game');
    }
  },
  [WebSocketMessageType.MOVE]: async ({ ws, data }) => {
    try {
      await handleMove({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to process move');
    }
  },
  [WebSocketMessageType.PLAYER_READY]: async ({ ws, data }) => {
    try {
      await handlePlayerReady({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to mark player ready');
    }
  },
  [WebSocketMessageType.GAME_REQUEST_ACCEPTED]: async ({ ws, data }) => {
    try {
      await handleGameRequestAccepted({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to accept game request');
    }
  },
  [WebSocketMessageType.GAME_REQUEST_DECLINED]: async ({ ws, data }) => {
    try {
      await handleGameRequestDeclined({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to decline game request');
    }
  },
  [WebSocketMessageType.EMOJI_MESSAGE]: ({ data }) => {
    handleEmojiMessage(data);
  },
  [WebSocketMessageType.PONG]: ({ ws }) => {
    markConnectionAlive(ws);
    if (ws._id) handlePongResponse(ws._id);
  },
  [WebSocketMessageType.GAME_REQUEST]: async ({ ws, data }) => {
    try {
      if (data.tournamentId) {
        await handleTournamentRequest({ ws, data });
        return;
      }
      if (data.opponent.isAI) {
        console.log('===============', data);
        
        await handleAIGameRequest({ ws, data });
        return;
      }
      await handleGameRequest({ ws, data });
    } catch (error) {
      sendErrorResponse(ws, 'Failed to process game request');
    }
  },
  HEARTBEAT: ({ ws }) => {
    markConnectionAlive(ws);
    sendHeartbeatAck(ws);
  },
  // 🟢 UPDATED: Respond with PONG so client can calculate latency
  CLIENT_PING: ({ ws }) => {
    markConnectionAlive(ws);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'CLIENT_PONG' }));
    }
  },
  // 🟢 NEW: Relay Network Quality to Opponent
  NETWORK_QUALITY: ({ ws, data }) => {
    try {
      const { gameId, latency } = data;
      const senderId = ws._id;
      
      if (!gameId || !senderId || !gameStates) return;

      const gameState = gameStates.get(gameId);
      if (!gameState) return;

      // Broadcast to other players in this game
      Object.keys(gameState.players).forEach((playerId) => {
        // Don't send back to self, and don't try to send to AI
        if (playerId !== senderId) {
          const opponent = gameState.players[playerId];
          if (opponent && !opponent.isAI) {
            const client = clients.get(playerId);
            if (client && client.ws && client.ws.readyState === WebSocket.OPEN) {
              client.ws.send(JSON.stringify({
                type: 'NETWORK_QUALITY',
                data: {
                  userId: senderId,
                  latency: latency
                }
              }));
            }
          }
        }
      });
    } catch (error) {
      console.warn('Error handling NETWORK_QUALITY:', error);
    }
  }
};

const processMessage = async (ws: ExtendedWebSocket, payload: any) => {
  try {
    const { type, data } = payload;
    markConnectionAlive(ws);
    const handler = messageHandlers[type];
    if (handler) {
      await handler({ ws, data });
    } else {
      console.warn(
        `⚠️ Unknown message type: ${type} from user ${ws._id || 'unknown'}`,
      );
      sendErrorResponse(ws, 'Unknown message type', type);
    }
  } catch (error) {
    console.warn('Error in processMessage:', error);
    sendErrorResponse(ws, 'Failed to process message');
  }
};

const handleMessageError = (ws: ExtendedWebSocket, error: unknown) => {
  try {
    console.warn(
      `❌ Error handling message from user ${ws._id || 'unknown'}:`,
      error,
    );
    if (ws.readyState === WebSocket.OPEN) {
      const message =
        error instanceof Error ? error.message : 'An unknown error occurred.';
      sendErrorResponse(ws, message);
    }
  } catch (err) {
    console.warn('Error in handleMessageError:', err);
  }
};

// ----------------------------------------------------------------------
// 🚀 MAIN CONNECTION HANDLER
// ----------------------------------------------------------------------
export const handleMatatuWS = async (
  ws: ExtendedWebSocket,
  req?: IncomingMessage,
) => {
  try {
    ws.isAlive = true;

    // 1. SETUP LISTENERS IMMEDIATELY (So socket stays open & interactive)
    ws.on('error', (error) => {
      console.warn(
        `❌ WebSocket error for user ${ws._id || 'unknown'}:`,
        error,
      );
      clearPongTimeout(ws);
      handleDisconnect(ws);
    });

    ws.on('close', (code, reason) => {
      console.log(`[WS] Connection closed for ${ws._id || 'unknown'}: Code ${code}, Reason: ${reason}`);
      handleDisconnect(ws);
    });

    ws.on('message', async (message: string) => {
      try {
        const payload = JSON.parse(message);
        await processMessage(ws, payload);
      } catch (error) {
        handleMessageError(ws, error);
      }
    });

    // ✅ NEW: Handle pong events from WebSocket protocol-level pings
    ws.on('pong', () => {
      markConnectionAlive(ws);
      if (ws._id) handlePongResponse(ws._id);
    });

    // 2. ATTEMPT AUTO-IDENTIFICATION
    if (req) {
      try {
        const urlString = req.url || '';
        const url = new URL(urlString, 'ws://base');

        let _id = url.searchParams.get('_id');
        const deviceId = url.searchParams.get('deviceId');
        const appVersion = url.searchParams.get('v');
        const country = url.searchParams.get('country') || 'UG';

        const { User } = ws.db;

        // A. LOOKUP BY DEVICE ID IF NEEDED
        if (!_id) {
          if (deviceId) {
            const user = await User.findOne({ deviceId: deviceId })
              .select('_id')
              .lean();
            if (user) {
              _id = user._id.toString();
              console.log(
                `[WS] 🔍 Auto-Resolved User ${_id} from DeviceID ${deviceId}`,
              );
            } else {
              // ⛔️ AUTH FAILED: Device not found
              console.log(
                `[WS] ⚠️ DeviceID ${deviceId} not registered. Sending AUTH_REQUIRED.`,
              );
              ws.send(
                JSON.stringify({
                  type: 'AUTH_REQUIRED',
                  data: {
                    message: 'Device not registered',
                    code: 'DEVICE_NOT_FOUND',
                  },
                }),
              );
              return; // Exit identification flow, but socket stays OPEN
            }
          } else {
            // ⛔️ AUTH FAILED: No credentials
            console.log(
              `[WS] ⚠️ No credentials provided. Sending AUTH_REQUIRED.`,
            );
            ws.send(
              JSON.stringify({
                type: 'AUTH_REQUIRED',
                data: {
                  message: 'Authentication required',
                  code: 'NO_CREDENTIALS',
                },
              }),
            );
            return;
          }
        }

        // B. VALIDATE & ENFORCE SINGLE DEVICE PRINCIPLE
        if (_id && deviceId) {
          // Fetch full user to check current device binding
          const user = await User.findById(_id);

          if (user) {
            const storedDevice = user.deviceId;
            
            // 🔒 SINGLE DEVICE CHECK
            // If the user already has a deviceId, and it doesn't match the incoming one...
            // STRICTLY REJECT. Do NOT update.
            if (storedDevice && storedDevice !== deviceId) {
                console.log(
                  `[WS] 🚫 DEVICE MISMATCH for user ${_id}. Stored: ${storedDevice}, Incoming: ${deviceId}`,
                );
                ws.send(
                  JSON.stringify({
                    type: 'AUTH_REQUIRED',
                    data: {
                      message: 'Account bound to another device. Single device policy enforced.',
                      code: 'DEVICE_MISMATCH',
                    },
                  }),
                );
                return; // Stop processing, connection remains open but user is not identified/authenticated
            }

            // Only bind if the stored device is empty (First time use)
            if (!storedDevice && deviceId && isValidDeviceId(deviceId)) {
                console.log(`[WS] 📱 First Device Binding for user ${_id}: ${deviceId}`);
                user.deviceId = deviceId;
                await user.save();
            }
          }
        }

        // C. PERFORM IDENTIFICATION
        if (_id) {
          console.log(`[WS] 🚀 Auto-Identifying User: ${_id}`);

          await handleIdentify({
            ws,
            data: {
              _id,
              deviceId: deviceId || '',
              appVersion: appVersion || '',
              country: country,
            },
          });

          ws.isIdentified = true;
          ws._id = _id;
        }
      } catch (paramError) {
        console.error('[WS] Error handling connection params:', paramError);
        // Even on error, we send a message, not close.
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            data: { message: 'Internal Handshake Error' },
          }),
        );
      }
    }
  } catch (error) {
    console.warn('Error in handleWebSocketConnection:', error);
  }
};

export {
  clearPongTimeout,
  markConnectionAlive,
  sendErrorResponse,
  sendHeartbeatAck,
  handleEmojiMessage,
  processMessage,
  handleMessageError,
  messageHandlers,
};
