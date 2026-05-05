// @ts-nocheck
import { WebSocket } from 'ws';
import { IncomingMessage } from 'http';
import mongoose from 'mongoose'; // Added for ObjectId casting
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
import { clients, gameStates } from './state';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { handleDisconnect } from './wsUtil';

// 🟢 Import the support chat handlers
import { handleSupportChatSend, handleSupportChatHistory } from './handlers/handleSupportChat';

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

// 📢 ANNOUNCEMENT HELPER (INSTANT PUSH)
const pushUnseenAnnouncements = async (ws: ExtendedWebSocket, userId: string) => {
  try {
    if (ws.readyState !== WebSocket.OPEN) return;

    const { User, Announcement } = ws.db || {};
    if (!User || !Announcement) return;

    // Force explicit ObjectId casting to guarantee DB operations work securely
    const userObjId = new mongoose.Types.ObjectId(userId);
    const user = await User.findById(userObjId).select('viewedAnnouncements').lean();
    if (!user) return;

    const now = new Date();
    
    // Fetch active announcements that have not expired
    const activeAnnouncements = await Announcement.find({ 
      status: 'active',
      $or: [
        { expiresAt: { $exists: false } }, 
        { expiresAt: null }, 
        { expiresAt: { $gt: now } }
      ]
    }).lean();

    const viewed = (user.viewedAnnouncements || []).map((id: any) => id.toString());
    
    const unseen = activeAnnouncements.filter((a: any) => {
      const annViewedBy = a.viewedBy || [];
      const hasViewedInAnnouncement = annViewedBy.some((vId: any) => vId.toString() === userId.toString());
      const hasViewedInUser = viewed.includes(a._id.toString());
      return !hasViewedInAnnouncement && !hasViewedInUser;
    });
    
    if (unseen.length > 0) {
      const unseenIdsObj = unseen.map((a: any) => new mongoose.Types.ObjectId(a._id));
      const unseenIdsStr = unseen.map((a: any) => a._id.toString());
      
      // Mark as read immediately in DB to prevent duplicate pushes
      await Promise.all([
        User.updateOne(
          { _id: userObjId },
          { $addToSet: { viewedAnnouncements: { $each: unseenIdsStr } } },
          { strict: false } // Allows saving to schema even if missing
        ).exec().catch(() => {}),
        Announcement.updateMany(
          { _id: { $in: unseenIdsObj } },
          { $addToSet: { viewedBy: userObjId } }
        ).exec().catch(() => {})
      ]);

      // Push payload to client instantly
      if (ws.readyState === WebSocket.OPEN) {
        console.log(`[WS] 📢 Pushing ${unseen.length} instant announcements to user ${userId}`);
        ws.send(JSON.stringify({
          type: 'PUBLIC_ANNOUNCEMENTS',
          data: unseen.map((a: any) => ({
            id: a._id.toString(),
            text: a.message || a.text || 'New Announcement',
            duration: a.duration || 0,
            isDismissable: a.isDismissable || false
          }))
        }));
      }
    }
  } catch (error) {
    console.error('[WS] Error sending instant announcements:', error);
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

      // 📢 Push Announcements instantly after successful IDENTIFY
      if (data._id) {
        pushUnseenAnnouncements(ws, data._id);
      }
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
        await handleAIGameRequest({ ws, data });
        return;
      }
      await handleGameRequest({ ws, data });
    } catch (error) {
      sendErrorResponse(ws, 'Failed to process game request');
    }
  },
  // 🟢 AI Chat Endpoints
  e: async ({ ws, data }) => {
    try {
      await handleSupportChatSend({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to process chat message');
    }
  },
  SUPPORT_CHAT_HISTORY_REQUEST: async ({ ws }) => {
    try {
      await handleSupportChatHistory({ ws });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to fetch chat history');
    }
  },
  HEARTBEAT: ({ ws }) => {
    markConnectionAlive(ws);
    sendHeartbeatAck(ws);
  },
  CLIENT_PING: ({ ws }) => {
    markConnectionAlive(ws);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'CLIENT_PONG' }));
    }
  },
  NETWORK_QUALITY: ({ ws, data }) => {
    try {
      const { gameId, latency } = data;
      const senderId = ws._id;

      if (!gameId || !senderId || !gameStates) return;

      const gameState = gameStates.get(gameId);
      if (!gameState) return;

      Object.keys(gameState.players).forEach((playerId) => {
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
      sendErrorResponse(ws, 'Unknown message type', type);
    }
  } catch (error) {
    console.warn('Error in processMessage:', error);
    sendErrorResponse(ws, 'Failed to process message');
  }
};

const handleMessageError = (ws: ExtendedWebSocket, error: unknown) => {
  try {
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

    ws.on('error', (error) => {
      clearPongTimeout(ws);
      handleDisconnect(ws);
    });

    ws.on('close', (code, reason) => {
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

    ws.on('pong', () => {
      markConnectionAlive(ws);
      if (ws._id) handlePongResponse(ws._id);
    });

    if (req) {
      try {
        const urlString = req.url || '';
        const url = new URL(urlString, 'ws://base');

        let _id = url.searchParams.get('_id');
        const deviceId = url.searchParams.get('deviceId');
        const country = url.searchParams.get('country') || 'UG';

        const { User } = ws.db;

        if (!_id) {
          if (deviceId) {
            const user = await User.findOne({ deviceId: deviceId })
              .select('_id')
              .lean();
            if (user) {
              _id = user._id.toString();
            } else {
              ws.send(
                JSON.stringify({
                  type: 'AUTH_REQUIRED',
                  data: {
                    message: 'Device not registered',
                    code: 'DEVICE_NOT_FOUND',
                  },
                }),
              );
              return;
            }
          } else {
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

        if (_id && deviceId) {
          const user = await User.findById(_id);

          if (user) {
            const storedDevice = user.deviceId;

            const isBypassUser = user.phoneNumber === '0712345678';

            // 2. Only check for mismatch if they are NOT the bypass user
            if (!isBypassUser) {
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
                return;
              }
            }

            if (!storedDevice && deviceId && isValidDeviceId(deviceId)) {
              user.deviceId = deviceId;
              await user.save();
            }
          }
        }

        if (_id) {
          await handleIdentify({
            ws,
            data: {
              _id,
              deviceId: deviceId || '',
              country: country,
            },
          });

          ws.isIdentified = true;
          ws._id = _id;
          
          // 📢 Push Announcements instantly on Auto-Identify (Initial Connection)
          pushUnseenAnnouncements(ws, _id);
        }
      } catch (paramError) {
        console.error('[WS] Error handling connection params:', paramError);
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