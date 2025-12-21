// @ts-nocheck
import { WebSocket } from 'ws';
import {
  clients,
  gameStates,
  PLAY_TIMEOUT_DURATION,
  playerGameMap,
} from './state';
import { ExtendedWebSocket } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { broadcastToGame, startTimeout } from './wsUtil';
import {
  cleanupOldGames,
  populateGameStatesFromDB,
} from '../models/GameSession';

const PING_INTERVAL = 3000;
const PONG_TIMEOUT = 10000;

let pingInterval: NodeJS.Timeout | null = null;

export const startHeartbeatCleanup = (): void => {
  console.log('🚀 Starting heartbeat system...');

  cleanupOldGames();

  // populateGameStatesFromDB()

  pingInterval = setInterval(() => {
    clients.forEach((playerData, _id) => {
      // ⚡️ FIX: Check the isAI flag properly. 
      // Regex on ID is unreliable now that we use Mongo ObjectIds.
      if (playerData.isAI) return;

      const ws = playerData.ws as ExtendedWebSocket;

      // Skip if socket not open or already waiting for pong
      if (ws.readyState !== WebSocket.OPEN || ws.pongTimeout) return;

      try {
        ws.send(JSON.stringify({ type: 'PING' }));

        // Set timeout to handle no pong response
        ws.pongTimeout = setTimeout(() => {
          handleDisconnection(_id);
        }, PONG_TIMEOUT);
      } catch (error) {
        console.error(`Error sending ping to ${_id}:`, error);
        handleDisconnection(_id);
      }
    });
  }, PING_INTERVAL);
};

export const handlePongResponse = (_id: string): void => {
  const playerData = clients.get(_id);
  if (!playerData) {
    return;
  }

  const ws = playerData.ws as ExtendedWebSocket;

  // Clear pending pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  ws.isAlive = true;
};

const handleDisconnection = (_id: string): void => {
  const playerData = clients.get(_id);
  if (!playerData) return;

  console.log(`🔴 Disconnection: ${_id}`);

  const ws = playerData.ws as ExtendedWebSocket;

  // Clear pong timeout
  if (ws && ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // ⚡️ FIX: Safely terminate socket
  // AI bots or mocked sockets might not have terminate()
  try {
    if (ws && typeof ws.terminate === 'function') {
      ws.terminate();
    }
  } catch (error) {
    console.error(`Error terminating socket for ${_id}:`, error);
  }

  const gameId = playerGameMap.get(_id);

  if (gameId) {
    // In game - give grace period
    handleInGameDisconnection(_id, gameId);
  } else {
    // In lobby - remove immediately
    console.log(`🏠 Lobby user ${_id} disconnected - removing`);
    clients.delete(_id);
    playerGameMap.delete(_id);
    
    // Broadcast update since a user left the lobby
    // (Optional: debounce this if high traffic)
    broadcastOnlineUsers();
  }
};

const handleInGameDisconnection = (_id: string, gameId: string): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState || !gameState.players[_id]) {
    console.error(`❌ Game state not found for ${_id} in game ${gameId}`);
    clients.delete(_id);
    return;
  }

  startTimeout(gameId);
  
  // Notify players in game
  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_DISCONNECTED',
      disconnectedPlayer: _id,
      gracePeriod: Date.now() + PLAY_TIMEOUT_DURATION,
    },
  });

  console.log(
    `⏳ Grace period: ${_id} has ${PLAY_TIMEOUT_DURATION / 1000}s to reconnect`,
  );
};

export const handleReconnection = (_id: string, gameId: string): void => {
  const gameState = gameStates.get(gameId);

  if (!gameState || !gameState.players[_id] || gameState.gameOverState) {
    console.error(`❌ Cannot reconnect ${_id} - game not found`);
    return;
  }

  // Get the new WebSocket from clients map
  const playerData = clients.get(_id);
  if (!playerData) {
    console.error(`❌ No client data for ${_id}`);
    return;
  }

  // Update player status
  gameState.players[_id].status = 'PLAYING';
  gameState.status = 'PLAYING';

  startTimeout(gameId);

  // Send to reconnected player first
  const { waitTimeout, ...cleanGameState } = gameState;

  console.log(
    '========PLAYER_RECONNECTED',
    cleanGameState.players,
    cleanGameState.actions,
  );

  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_RECONNECTED',
      data: { gameState: cleanGameState },
    },
  });

  console.log(`✅ Reconnection complete: ${_id} in game ${gameId}`);
  broadcastOnlineUsers(ws);
};