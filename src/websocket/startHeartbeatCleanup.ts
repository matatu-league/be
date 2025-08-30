import { WebSocketServer, WebSocket } from 'ws';
import { ExtendedWebSocket } from './types';
import { handlePlayerDisconnect } from './handlers/handlePlayerDisconnect';
import { handleDisconnect } from './wsUtil';
import { gameStates, playerGameMap } from './state';

const HEARTBEAT_INTERVAL = 2000;
let heartbeatInterval: NodeJS.Timeout;


export const handleSmartDisconnect = async (ws: ExtendedWebSocket): Promise<void> => {
  if (!ws?.uid) {
    console.warn('⚠️  WebSocket disconnected without uid');
    return;
  }

  const uid = ws.uid;
  console.log(`🔌 Player ${uid} disconnected`);

  // Check if player is in a game
  const gameId = playerGameMap.get(uid);
  const isInGame = gameId && gameStates.has(gameId);

  if (isInGame) {
    console.log(`🎮 Player ${uid} was in game ${gameId} - using handlePlayerDisconnect`);
    // Use the full game disconnect handler for players in games
    handlePlayerDisconnect(ws);
  } else {
    console.log(`👤 Player ${uid} was just browsing - simple cleanup`);
    // Simple cleanup for players not in games
    await handleDisconnect(ws);
  }
};

export const startHeartbeatCleanup = (wss: WebSocketServer) => {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
  }

  heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
      const extWs = ws as ExtendedWebSocket;
      
      try {
        // Check if connection is already closed/closing
        if (extWs.readyState === WebSocket.CLOSED || extWs.readyState === WebSocket.CLOSING) {
          console.log(`🔌 Connection already closed: ${extWs.uid ?? '[unknown UID]'}`);
          handleSmartDisconnect(extWs);
          return;
        }
        
        // If no pong received since last ping, connection is stale
        if (extWs.isAlive === false) {
          console.log(`🔥 Terminating stale connection: ${extWs.uid ?? '[unknown UID]'}`);
          
          // Use smart disconnect instead of always calling handlePlayerDisconnect
          handleSmartDisconnect(extWs);
          extWs.terminate();
          return;
        }
        
        // Only ping if connection is open
        if (extWs.readyState === WebSocket.OPEN) {
          extWs.isAlive = false;
          extWs.ping();
        }
        
      } catch (error) {
        console.error(`❌ Error during heartbeat check for ${extWs.uid}:`, error);
        handleSmartDisconnect(extWs);
        try {
          extWs.terminate();
        } catch (termError) {
          console.error(`❌ Error terminating connection for ${extWs.uid}:`, termError);
        }
      }
    });
  }, HEARTBEAT_INTERVAL);
};

export const stopHeartbeatCleanup = () => {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
  }
};