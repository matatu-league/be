// @ts-nocheck

import { WebSocket } from 'ws';
import { WebSocketMessageType } from '../types/messageTypes';
import { handleAIGameRequest, manageAIMove } from './aiPlayer';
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
import { ExtendedWebSocket } from './types';
import { handlePongResponse } from './heartbeatCleanup';
import { clients } from './state';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';

// Utility functions to eliminate repetition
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
          data: {
            message,
            ...(receivedType && { receivedType }),
          },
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
    if (client?.ws.readyState === client.ws.OPEN) {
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

// Message handler registry - eliminates the large switch statement
type MessageHandler = (props: {
  ws: ExtendedWebSocket;
  data: any;
}) => Promise<void> | void;

const messageHandlers: Record<string, MessageHandler> = {
  [WebSocketMessageType.IDENTIFY]: async ({ ws, data }) => {
    try {
      await handleIdentify({ ws, data });
    } catch (error) {
      console.warn('Error in IDENTIFY handler:', error);
      sendErrorResponse(ws, 'Failed to identify user');
    }
  },

  [WebSocketMessageType.UPDATE_STAKE]: async ({ ws, data }) => {
    try {
      await handleUpdateStake({ ws, data });
    } catch (error) {
      console.warn('Error in UPDATE_STAKE handler:', error);
      sendErrorResponse(ws, 'Failed to update stake');
    }
  },

  [WebSocketMessageType.TOURNAMENT_GAME_REQUEST]: async ({ ws, data }) => {
    try {
      await handleTournamentRequest({ ws, data });
    } catch (error) {
      console.warn('Error in TOURNAMENT_GAME_REQUEST handler:', error);
      sendErrorResponse(ws, 'Failed to process tournament request');
    }
  },

  [WebSocketMessageType.START]: async ({ ws, data }) => {
    try {
      await handleGameStart({ ws, data });
    } catch (error) {
      console.warn('Error in START handler:', error);
      sendErrorResponse(ws, 'Failed to start game');
    }
  },

  [WebSocketMessageType.MOVE]: async ({ ws, data }) => {
    try {
      await handleMove({ ws, data });
    } catch (error) {
      console.warn('Error in MOVE handler:', error);
      sendErrorResponse(ws, 'Failed to process move');
    }
  },

  [WebSocketMessageType.PLAYER_READY]: async ({ ws, data }) => {
    try {
      console.log('=====data=====', data);

      await handlePlayerReady({ ws, data });
    } catch (error) {
      console.warn('Error in PLAYER_READY handler:', error);
      sendErrorResponse(ws, 'Failed to mark player ready');
    }
  },

  [WebSocketMessageType.GAME_REQUEST_ACCEPTED]: async ({ ws, data }) => {
    try {
      await handleGameRequestAccepted({ ws, data });
    } catch (error) {
      console.warn('Error in GAME_REQUEST_ACCEPTED handler:', error);
      sendErrorResponse(ws, 'Failed to accept game request');
    }
  },

  [WebSocketMessageType.GAME_REQUEST_DECLINED]: async ({ ws, data }) => {
    try {
      await handleGameRequestDeclined({ ws, data });
    } catch (error) {
      console.warn('Error in GAME_REQUEST_DECLINED handler:', error);
      sendErrorResponse(ws, 'Failed to decline game request');
    }
  },

  [WebSocketMessageType.ONLINE_USERS]: async ({ ws }) => {
    try {
      console.log('===ONLINE_USER===');
      await handleOnlineUsersRequest(ws);
    } catch (error) {
      console.warn('Error in ONLINE_USERS handler:', error);
      sendErrorResponse(ws, 'Failed to fetch online users');
    }
  },

  [WebSocketMessageType.EMOJI_MESSAGE]: ({ data }) => {
    try {
      handleEmojiMessage(data);
    } catch (error) {
      console.warn('Error in EMOJI_MESSAGE handler:', error);
    }
  },

  [WebSocketMessageType.PONG]: ({ ws }) => {
    try {
      markConnectionAlive(ws);
      if (ws._id) {
        handlePongResponse(ws._id);
      }
    } catch (error) {
      console.warn('Error in PONG handler:', error);
    }
  },

  [WebSocketMessageType.GAME_REQUEST]: async ({ ws, data }) => {
    try {
      if (data.opponent._id.match('ai_bot')) {
        await handleAIGameRequest({ ws, data });
        return;
      }
      await handleGameRequest({ ws, data });
    } catch (error) {
      console.warn('Error in GAME_REQUEST handler:', error);
      sendErrorResponse(ws, 'Failed to process game request');
    }
  },

  HEARTBEAT: ({ ws }) => {
    try {
      markConnectionAlive(ws);
      sendHeartbeatAck(ws);
    } catch (error) {
      console.warn('Error in HEARTBEAT handler:', error);
    }
  },

  // RECONNECTION_ATTEMPT: async ({ ws, data }) => {
  //   try {
  //     console.log(`🔄 Reconnection attempt from user ${data._id}`);
  //     await handleIdentify({ ws, data });
  //   } catch (error) {
  //     console.warn('Error in RECONNECTION_ATTEMPT handler:', error);
  //     sendErrorResponse(ws, 'Failed to reconnect');
  //   }
  // },
};

// Main message processing function
const processMessage = async (ws: ExtendedWebSocket, payload: any) => {
  try {
    const { type, data } = payload;

    // Mark connection as alive for any message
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

// Enhanced error handling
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

// Main WebSocket connection handler
export const handleWebSocketConnection = (ws: ExtendedWebSocket) => {
  try {
    // Initialize heartbeat properties
    ws.isAlive = true;

    // Handle connection errors
    ws.on('error', (error) => {
      try {
        console.warn(
          `❌ WebSocket error for user ${ws._id || 'unknown'}:`,
          error,
        );
        clearPongTimeout(ws);
      } catch (err) {
        console.warn('Error in error handler:', err);
      }
    });

    // Handle incoming messages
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

// Export utility functions for potential reuse in other modules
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
