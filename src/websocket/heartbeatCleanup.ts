import { WebSocket } from 'ws';
import {
  clients,
  gameStates,
  PLAY_TIMEOUT_DURATION,
  playerGameMap,
} from './state';
import { ExtendedWebSocket } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { broadcastToGame, startTimeout } from './wsUtil';

const PING_INTERVAL = 3000;
const PONG_TIMEOUT = 5000;

let pingInterval: NodeJS.Timeout | null = null;

export const startHeartbeatCleanup = (): void => {
  console.log('🚀 Starting heartbeat system...');

  pingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      // Skip AI bots
      if (uid.match(/ai_bot/)) return;

      const ws = playerData.ws as ExtendedWebSocket;

      // Skip if socket not open or already waiting for pong
      if (ws.readyState !== WebSocket.OPEN || ws.pongTimeout) return;

      try {
        ws.send(JSON.stringify({ type: 'PING' }));

        // Set timeout to handle no pong response
        ws.pongTimeout = setTimeout(() => {
          handleDisconnection(uid);
        }, PONG_TIMEOUT);
      } catch (error) {
        console.error(`Error sending ping to ${uid}:`, error);
        handleDisconnection(uid);
      }
    });
  }, PING_INTERVAL);
};

export const handlePongResponse = (uid: string): void => {
  const playerData = clients.get(uid);
  if (!playerData) {
    // User not in clients - check if they're in a game (reconnection scenario)
    // checkForReconnection(uid);
    return;
  }

  const ws = playerData.ws as ExtendedWebSocket;

  // Clear pending pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  ws.isAlive = true;

  // Check if this is a reconnection (user is in a game but was disconnected)
  // checkForReconnection(uid);
};

// const checkForReconnection = (uid: string): void => {
//   const gameId = playerGameMap.get(uid);

//   // Not in a game - not a reconnection scenario
//   if (!gameId) return;

//   const gameState = gameStates.get(gameId);
//   if (!gameState || !gameState.players[uid]) return;

//   // Check if player was disconnected
//   if (gameState.players[uid].status === 'DISCONNECTED') {
//     console.log(`🔄 Reconnection detected for ${uid} in game ${gameId}`);

//     // handleReconnection(uid, gameId);
//   }
// };

const handleDisconnection = (uid: string): void => {
  const playerData = clients.get(uid);
  if (!playerData) return;

  console.log(`🔴 Disconnection: ${uid}`);

  const ws = playerData.ws as ExtendedWebSocket;

  // Clear pong timeout and terminate socket
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  try {
    ws.terminate();
  } catch (error) {
    console.error(`Error terminating socket for ${uid}:`, error);
  }

  const gameId = playerGameMap.get(uid);

  if (gameId) {
    // In game - give grace period
    handleInGameDisconnection(uid, gameId);
  } else {
    // In lobby - remove immediately
    console.log(`🏠 Lobby user ${uid} disconnected - removing`);
    clients.delete(uid);
    playerGameMap.delete(uid);
  }

  broadcastOnlineUsers();
};

const handleInGameDisconnection = (uid: string, gameId: string): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState || !gameState.players[uid]) {
    console.error(`❌ Game state not found for ${uid} in game ${gameId}`);
    clients.delete(uid);
    return;
  }

  startTimeout(gameId);
  // Notify players in game
  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_DISCONNECTED',
      disconnectedPlayer: uid,
      gracePeriod: Date.now() + PLAY_TIMEOUT_DURATION,
    },
  });

  console.log(
    `⏳ Grace period: ${uid} has ${PLAY_TIMEOUT_DURATION / 1000}s to reconnect`,
  );
};

export const handleReconnection = (uid: string, gameId: string): void => {
  const gameState = gameStates.get(gameId);

  if (!gameState || !gameState.players[uid] || gameState.gameOverState) {
    console.error(`❌ Cannot reconnect ${uid} - game not found`);
    return;
  }

  // Get the new WebSocket from clients map
  const playerData = clients.get(uid);
  if (!playerData) {
    console.error(`❌ No client data for ${uid}`);
    return;
  }

  // Update player status
  gameState.players[uid].status = 'PLAYING';
  gameState.status = 'PLAYING';

  startTimeout(gameId);

  // Send to reconnected player first
  const { waitTimeout, ...cleanGameState } = gameState;

  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_RECONNECTED',
      reconnectedPlayer: uid,
      gameStatus: 'PLAYING',
      turnExpiresAt: gameState.turnExpiresAt,
      currentTurn: gameState.currentTurn,
      message: `Player reconnected. Game resumed.`,
      data: { gameState: cleanGameState },
    },
  });

  console.log(`✅ Reconnection complete: ${uid} in game ${gameId}`);
  broadcastOnlineUsers();
};
