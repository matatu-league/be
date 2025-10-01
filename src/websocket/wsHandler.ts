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
import { handleTournamentRequest } from './handlers/tournaments'; // Add tournament handler
import { ExtendedWebSocket } from './types';
import {
  handlePongResponse,
  handleUserDisconnection,
} from './heartbeatCleanup';
import { clients } from './state';

// Utility functions to eliminate repetition
const clearPongTimeout = (ws: ExtendedWebSocket) => {
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }
};

const markConnectionAlive = (ws: ExtendedWebSocket) => {
  ws.isAlive = true;
};

const sendErrorResponse = (ws: ExtendedWebSocket, message: string, receivedType?: string) => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: WebSocketMessageType.ERROR,
      data: {
        message,
        ...(receivedType && { receivedType })
      },
    }));
  }
};

const sendHeartbeatAck = (ws: ExtendedWebSocket) => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'HEARTBEAT_ACK' }));
  }
};

const handleEmojiMessage = (data: any) => {
  const client = clients.get(data.to!);
  if (client?.ws.readyState === client.ws.OPEN) {
    client.ws.send(JSON.stringify({
      type: WebSocketMessageType.EMOJI_MESSAGE,
      data,
    }));
  }
};

// Connection cleanup handler
const handleConnectionCleanup = (ws: ExtendedWebSocket, reason: string) => {
  clearPongTimeout(ws);
  
  if (ws.uid) {
    handleUserDisconnection(ws.uid, reason);
  } else {
    // No UID (unauthenticated/never identified), just hard cleanup
    try {
      ws.terminate();
    } catch (err) {
      console.error('Error terminating untracked socket:', err);
    }
  }
};

// Message handler registry - eliminates the large switch statement
type MessageHandler = (props: { ws: ExtendedWebSocket; data: any }) => Promise<void> | void;

const messageHandlers: Record<string, MessageHandler> = {
  [WebSocketMessageType.IDENTIFY]: handleIdentify,
  [WebSocketMessageType.UPDATE_STAKE]: handleUpdateStake,
  [WebSocketMessageType.TOURNAMENT_GAME_REQUEST]: handleTournamentRequest, // Fix: was calling handleUpdateStake
  [WebSocketMessageType.START]: handleGameStart,
  [WebSocketMessageType.MOVE]: handleMove,
  [WebSocketMessageType.PLAYER_READY]: handlePlayerReady,
  [WebSocketMessageType.GAME_REQUEST]: async ({ ws, data }) => {
    console.log('=====data.opponent=====', data.opponent);
    
    // Handle AI game requests
    if (data.opponent.uid.match('ai_bot')) {
      await handleAIGameRequest({ ws, data });
      return;
    }
    await handleGameRequest({ ws, data });
  },
  [WebSocketMessageType.GAME_REQUEST_ACCEPTED]: handleGameRequestAccepted,
  [WebSocketMessageType.GAME_REQUEST_DECLINED]: handleGameRequestDeclined,
  [WebSocketMessageType.ONLINE_USERS]: async ({ ws }) => handleOnlineUsersRequest(ws),
  [WebSocketMessageType.EMOJI_MESSAGE]: ({ data }) => handleEmojiMessage(data),
  
  // Special handlers
  [WebSocketMessageType.PONG]: ({ ws }) => {
    markConnectionAlive(ws);
    if (ws.uid) {
      handlePongResponse(ws.uid);
    }
  },
  
  [WebSocketMessageType.GAME_REQUEST]: async ({ ws, data }) => {
    // Handle AI game requests
    if (data.opponent.uid.match('ai_bot')) {
      await handleAIGameRequest({ ws, data });
      return;
    }
    await handleGameRequest({ ws, data });
  },
  
  // Legacy heartbeat support
  'HEARTBEAT': ({ ws }) => {
    markConnectionAlive(ws);
    sendHeartbeatAck(ws);
  },
  
  'RECONNECTION_ATTEMPT': async ({ ws, data }) => {
    console.log(`🔄 Reconnection attempt from user ${data.uid}`);
    await handleIdentify({ ws, data });
  },
};

// Main message processing function
const processMessage = async (ws: ExtendedWebSocket, payload: any) => {
  const { type, data } = payload;
  
  // Mark connection as alive for any message
  markConnectionAlive(ws);
  
  const handler = messageHandlers[type];
  
  if (handler) {
    await handler({ ws, data });
  } else {
    console.warn(`⚠️ Unknown message type: ${type} from user ${ws.uid || 'unknown'}`);
    sendErrorResponse(ws, 'Unknown message type', type);
  }
};

// Enhanced error handling
const handleMessageError = (ws: ExtendedWebSocket, error: unknown) => {
  console.error(`❌ Error handling message from user ${ws.uid || 'unknown'}:`, error);
  
  if (ws.readyState === WebSocket.OPEN) {
    const message = error instanceof Error ? error.message : 'An unknown error occurred.';
    sendErrorResponse(ws, message);
  }
};

// Main WebSocket connection handler
export const handleWebSocketConnection = (ws: ExtendedWebSocket) => {
  // Initialize heartbeat properties
  ws.isAlive = true;

  // Handle connection close with proper cleanup
  ws.on('close', () => {
    handleConnectionCleanup(ws, 'Socket closed');
  });

  // Handle connection errors
  ws.on('error', (error) => {
    console.error(`❌ WebSocket error for user ${ws.uid || 'unknown'}:`, error);
    clearPongTimeout(ws);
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
};

// Export utility functions for potential reuse in other modules
export {
  clearPongTimeout,
  markConnectionAlive,
  sendErrorResponse,
  sendHeartbeatAck,
  handleEmojiMessage,
  handleConnectionCleanup,
  processMessage,
  handleMessageError,
  messageHandlers
};