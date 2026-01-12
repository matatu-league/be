// @ts-nocheck
import { WebSocket } from 'ws';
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
// import { ExtendedWebSocket } from './types'; // Defined locally below based on your snippet
import { handlePongResponse } from './heartbeatCleanup';
import { clients } from './state';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { handleDisconnect } from './wsUtil';
import User from '@common/models/User';

// Define ExtendedWebSocket here to ensure the new property is available
export interface ExtendedWebSocket extends WebSocket {
  isAlive?: boolean;
  pongTimeout?: NodeJS.Timeout; // Add this for custom ping/pong timeout handling
  _id?: string; // Optional: store user ID directly on WebSocket
  lastPingTime?: number; // Optional: track when last ping was sent
  isIdentified?: boolean; // New flag to prevent double identification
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
        // Update only the country in database for already identified user
        const userId = ws._id || data._id;
        if (userId && data.country) {
          try {
            // Update user's country in database
            await User.findByIdAndUpdate(
              userId,
              { country: data.country },
              { new: true },
            );

            // Also update in-memory client data
            const client = clients.get(String(userId));
            if (client) {
              client.country = data.country;
            }
          } catch (dbError) {
            console.error('Failed to update country in database:', dbError);
          }
        }
        return;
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
      // or use the handleOnlineUsersRequest if you want to send JUST to them.
      // For now, let's use the single-broadcast to keep them in sync.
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
      if (data.tournamentId) {
        console.log('====', data);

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

export const handleWhotWS = (ws: ExtendedWebSocket) => {
  try {
    ws.isAlive = true;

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
