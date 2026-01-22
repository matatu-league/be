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
import { clients } from './state';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { handleDisconnect } from './wsUtil';

// Define ExtendedWebSocket here to ensure the new property is available
export interface ExtendedWebSocket extends WebSocket {
  isAlive?: boolean;
  pongTimeout?: NodeJS.Timeout; 
  _id?: string; 
  lastPingTime?: number; 
  isIdentified?: boolean; 
  db?: any; // ✅ Added db property to interface
  upgradeReq?: IncomingMessage; // Common property in ws lib
  req?: IncomingMessage; // Alternative property name
}

// ... (Utility functions kept as is) ...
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
        JSON.stringify({
          type: WebSocketMessageType.EMOJI_MESSAGE,
          data,
        }),
      );
    }
  } catch (error) {
    console.warn('Error handling emoji message:', error);
  }
};

// Message handler registry
type MessageHandler = (props: {
  ws: ExtendedWebSocket;
  data: any;
}) => Promise<void> | void;

const messageHandlers: Record<string, MessageHandler> = {
  [WebSocketMessageType.IDENTIFY]: async ({ ws, data }) => {
    try {
      // ⚡️ REVISION: Check if already identified via connection params
      if (ws.isIdentified) {
        // We no longer update country or do anything else if already identified
        return;
      }

      const { User } = ws.db;

      // ⚡️ REVISION: Find user by deviceId if _id is missing
      if (!data._id && data.deviceId && User) {
        try {
          const user = await User.findOne({ deviceId: data.deviceId });
          if (user) {
            data._id = user._id.toString();
            console.log(`🔍 Found user ${data._id} by deviceId ${data.deviceId} during IDENTIFY`);
          }
        } catch (dbError) {
          console.error('Error finding user by deviceId during IDENTIFY:', dbError);
        }
      }

      await handleIdentify({ ws, data });

      // Mark as identified so subsequent requests don't trigger it again
      ws.isIdentified = true;
    } catch (error) {
      console.warn('Error in IDENTIFY handler:', error);
      // If identification failed, allow them to try again (reset flag)
      ws.isIdentified = false;
      sendErrorResponse(ws, 'Failed to identify user');
    }
  },

  [WebSocketMessageType.ONLINE_USERS]: async ({ ws }) => {
    try {
      // ⚡️ REVISION: Just force a broadcast if they ask for it manually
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
  [WebSocketMessageType.TOURNAMENT_GAME_REQUEST]: async ({ ws, data }) => {
    try {
      await handleTournamentRequest({ ws, data });
    } catch (e) {
      sendErrorResponse(ws, 'Failed to process tournament request');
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
      console.log('============',data);
      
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
  HEARTBEAT: ({ ws }) => {
    markConnectionAlive(ws);
    sendHeartbeatAck(ws);
  },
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

// ⚡️ REVISION: Accepted req as second argument here
export const handleMatatuWS = async (ws: ExtendedWebSocket, req?: IncomingMessage) => {
  try {
    ws.isAlive = true;

    // ⚡️ REVISION: Use the req passed from the server
    if (req) {
      try {
        const urlString = req.url || '';
        // Use a dummy base for relative URLs passed in req.url
        const url = new URL(urlString, 'ws://base');
        let _id = url.searchParams.get('_id');
        const deviceId = url.searchParams.get('deviceId');

        // Look up user by deviceId if _id is missing
        if (!_id && deviceId && ws.db) {
           const { User } = ws.db;
           const user = await User.findOne({ deviceId });
           if (user) {
             _id = user._id.toString();
             console.log(`🔍 Found user ${_id} by deviceId ${deviceId} on connection`);
           }
        }

        if (_id) {
          console.log(`⚡️ Pre-identifying user ${_id} from connection params`);
          // Identify user immediately
          await handleIdentify({ 
            ws, 
            data: { 
              _id, 
              deviceId: deviceId || '',
              country: 'UG' // Default
            } 
          });
          // Mark as identified so we don't process a subsequent IDENTIFY message repeatedly
          ws.isIdentified = true;
          ws._id = _id;
        }
      } catch (paramError) {
        console.error('Error handling connection params:', paramError);
      }
    }

    ws.on('error', (error) => {
      console.warn(
        `❌ WebSocket error for user ${ws._id || 'unknown'}:`,
        error,
      );
      clearPongTimeout(ws);
      handleDisconnect(ws); // Ensure we clean up on error
    });

    ws.on('close', () => {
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