// websocket/heartbeatCleanup.ts - Fixed to prevent resetting disconnection timeout

import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState, PlayerState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { broadcastToGame, startTimeout } from './wsUtil';

// Different ping intervals for different user types
const GAME_PING_INTERVAL = 1000; // 1 second for users in games
const REGULAR_PING_INTERVAL = 5000; // 5 seconds for regular users
const REGULAR_USER_TIMEOUT = 3500;
const DISCONNECTION_MOVE_TIMEOUT = 35000; // Time given to disconnected player to reconnect

// Simple counter: how many pings sent without pong
const pingsSent = new Map<string, number>();
const disconnectionInProgress = new Set<string>();

// Track users who already have active disconnection timeouts
const activeDisconnectionTimeouts = new Set<string>();

// Track active game timeouts for cleanup
const activeGameTimeouts = new Map<string, {
  moveTimeout?: NodeJS.Timeout;
  waitTimeout?: NodeJS.Timeout;
}>();

// Track separate ping intervals for different user types
let gamePingInterval: NodeJS.Timer | null = null;
let regularPingInterval: NodeJS.Timer | null = null;

/**
 * Start the heartbeat system with different intervals
 */
export const startHeartbeatCleanup = (): void => {
  console.log('🚀 Starting dual-interval ping system...');

  // Ping interval for users in games (1 second)
  gamePingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      // Skip AI bots
      if (uid.match(/ai_bot/)) return;

      // Only ping users who are currently in a game
      const gameId = playerGameMap.get(uid);
      if (!gameId) return;

      const ws = playerData.ws as ExtendedWebSocket;

      // Skip if already processing disconnection or has active disconnection timeout
      if (disconnectionInProgress.has(uid) || activeDisconnectionTimeouts.has(uid)) return;

      // Skip if socket is not open
      if (ws.readyState !== WebSocket.OPEN) return;

      // Get current ping count
      const currentPings = pingsSent.get(uid) || 0;

      // For game users, disconnect after 4 missed pings (since ping is every 1 second)
      if (currentPings >= 4) {
        console.log('💀 Game user connection lost - no response to ping');
        handleUserDisconnection(uid, 'No response to game ping');
        return;
      }

      // Send ping and increment counter
      try {
        ws.send(JSON.stringify({ type: 'PING' }));
        const newPingCount = currentPings + 1;
        pingsSent.set(uid, newPingCount);
        console.log(`🎮 Game Ping ${newPingCount}/4 → ${uid}`);
      } catch (error) {
        console.error(`❌ Game ping failed for ${uid}:`, error);
        handleUserDisconnection(uid, 'Game ping send failed');
      }
    });
  }, GAME_PING_INTERVAL);

  // Ping interval for regular users (5 seconds)
  regularPingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      // Skip AI bots
      if (uid.match(/ai_bot/)) return;

      // Only ping users who are NOT in a game
      const gameId = playerGameMap.get(uid);
      if (gameId) return; // Skip users in games

      const ws = playerData.ws as ExtendedWebSocket;

      // Skip if already processing disconnection or has active disconnection timeout
      if (disconnectionInProgress.has(uid) || activeDisconnectionTimeouts.has(uid)) return;

      // Skip if socket is not open
      if (ws.readyState !== WebSocket.OPEN) return;

      // Get current ping count
      const currentPings = pingsSent.get(uid) || 0;

      // For regular users, disconnect after 3 missed pings (since ping is every 5 seconds)
      if (currentPings >= 3) {
        console.log('💀 Regular user connection lost - no response after 3 pings');
        handleUserDisconnection(uid, 'No response after 3 regular pings');
        return;
      }

      // Send ping and increment counter
      try {
        ws.send(JSON.stringify({ type: 'PING' }));
        const newPingCount = currentPings + 1;
        pingsSent.set(uid, newPingCount);
        console.log(`👤 Regular Ping ${newPingCount}/3 → ${uid}`);
      } catch (error) {
        console.error(`❌ Regular ping failed for ${uid}:`, error);
        handleUserDisconnection(uid, 'Regular ping send failed');
      }
    });
  }, REGULAR_PING_INTERVAL);
};

/**
 * Stop the heartbeat system
 */
export const stopHeartbeatCleanup = (): void => {
  if (gamePingInterval) {
    clearInterval(gamePingInterval);
    gamePingInterval = null;
  }
  
  if (regularPingInterval) {
    clearInterval(regularPingInterval);
    regularPingInterval = null;
  }
  
  console.log('🛑 Heartbeat system stopped');
};

/**
 * Handle pong response - clear ping counter and remove from disconnection tracking
 */
export const handlePongResponse = (uid: string): void => {
  // Skip if processing disconnection
  if (disconnectionInProgress.has(uid)) return;

  const playerData = clients.get(uid);
  if (!playerData) return;

  const ws = playerData.ws as ExtendedWebSocket;
  ws.isAlive = true;

  // Clear ping counter
  pingsSent.set(uid, 0);

  // Remove from active disconnection timeouts if present (in case they reconnected)
  activeDisconnectionTimeouts.delete(uid);

  const gameId = playerGameMap.get(uid);
  const userType = gameId ? 'GAME' : 'REGULAR';
  console.log(`🏓 Pong ← ${uid} (${userType} user, cleared ping counter)`);
};

/**
 * Handle new connection - reset ping counter and clear disconnection tracking
 */
export const handleNewConnection = (uid: string, newWs: ExtendedWebSocket): void => {
  const existingPlayerData = clients.get(uid);

  // if (existingPlayerData) {
  //   const existingWs = existingPlayerData.ws as ExtendedWebSocket;
  //   console.log(`🔄 Replacing old connection for ${uid}`);

  //   if (existingWs.pongTimeout) {
  //     clearTimeout(existingWs.pongTimeout);
  //     existingWs.pongTimeout = undefined;
  //   }
  //   existingWs.isAlive = false;
  // }

  // Reset ping counter for fresh start
  pingsSent.set(uid, 0);
  disconnectionInProgress.delete(uid);
  activeDisconnectionTimeouts.delete(uid);

  const gameId = playerGameMap.get(uid);
  const userType = gameId ? 'GAME' : 'REGULAR';
  console.log(`✅ New ${userType} connection registered for ${uid}`);
};

/**
 * Handle when user joins a game (to switch from regular to game ping interval)
 */
export const handleUserJoinedGame = (uid: string, gameId: string): void => {
  // Reset ping counter when switching to game mode
  pingsSent.set(uid, 0);
  activeDisconnectionTimeouts.delete(uid);
  console.log(`🎮 ${uid} joined game ${gameId} - switched to game ping interval (1s)`);
};

/**
 * Handle when user leaves a game (to switch from game to regular ping interval)
 */
export const handleUserLeftGame = (uid: string): void => {
  // Reset ping counter when switching to regular mode
  pingsSent.set(uid, 0);
  activeDisconnectionTimeouts.delete(uid);
  console.log(`👤 ${uid} left game - switched to regular ping interval (5s)`);
};

/**
 * Fixed user disconnection handler - only set timeout once per disconnection
 */
export const handleUserDisconnection = (uid: string, reason?: string): void => {
  // Prevent duplicate processing
  if (disconnectionInProgress.has(uid) || activeDisconnectionTimeouts.has(uid)) {
    console.log(`🔄 Skipping duplicate disconnection for ${uid} - already processing or timeout active`);
    return;
  }

  const playerData = clients.get(uid);
  if (!playerData || uid.match(/ai_bot/)) return;

  disconnectionInProgress.add(uid);
  activeDisconnectionTimeouts.add(uid); // Mark that this user has an active disconnection timeout
  
  const gameId = playerGameMap.get(uid);
  const userType = gameId ? 'GAME' : 'REGULAR';
  console.log(`👋 ${userType} user ${uid} disconnecting: ${reason || 'Unknown'}`);

  const ws = playerData.ws as ExtendedWebSocket;

  // Clean up WebSocket
  try {
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }
    ws.isAlive = false;
  } catch (error) {
    console.error('❌ Error cleaning up WebSocket:', error);
  }

  // Handle game-related cleanup
  const isInGame = !!gameId;
  const gameState = gameId ? gameStates.get(gameId) : null;

  if (isInGame && gameState) {
    handleInGameDisconnection(uid, gameId, gameState);
  } else {
    handleRegularDisconnection(uid);
  }

  // Clean up tracking
  pingsSent.delete(uid);
  setTimeout(() => {
    disconnectionInProgress.delete(uid);
  }, 1000);

  broadcastOnlineUsers();
};

/**
 * Simplified in-game disconnection using moveTimeout with custom duration
 */
const handleInGameDisconnection = (uid: string, gameId: string, gameState: GameState): void => {
  console.log(`🎮 In-game disconnect: ${uid} from game ${gameId} - Setting single disconnection timeout`);

  // Update player status to DISCONNECTED
  if (gameState.players[uid] && gameState.players[uid].status !== 'DISCONNECTED') {
    console.log('==ONE========================RUN ONCE ');
    gameState.players[uid].status = 'DISCONNECTED';
    gameState.players[uid].disconectedAt = Date.now();
    gameState.players[uid].reconnectionGraceEndsIn = Date.now() + DISCONNECTION_MOVE_TIMEOUT;

    gameStates.set(gameId, gameState);
  }

  // Create custom disconnection timeout - THIS WILL ONLY RUN ONCE
  const disconnectionMoveTimeout = setTimeout(async () => {
    console.log(`⏰ Disconnection timeout expired for ${uid} in game ${gameId}`);

    // Remove from active disconnection timeouts
    activeDisconnectionTimeouts.delete(uid);

    // Get fresh game state
    const currentGameState = gameStates.get(gameId);
    if (!currentGameState) {
      console.log(`❌ Game ${gameId} no longer exists`);
      disconnectedUsers.delete(uid);
      playerGameMap.delete(uid);
      clearGameTimeouts(gameId);
      return;
    }

    // Find the opponent
    const allPlayerIds = Object.keys(currentGameState.players);
    const opponentId = allPlayerIds.find(playerId => playerId !== uid);

    if (opponentId && currentGameState.players[uid]) {
      const disconnectedPlayerStake = currentGameState.stake;

      // Send timeout notification
      await sendGameLostTimeoutNotification({
        uid,
        stake: disconnectedPlayerStake,
      });

      // End the game
      await endGame({
        gameId,
        winner: opponentId,
        loser: {
          stake: disconnectedPlayerStake,
          uid
        },
        reason: 'TIMEOUT',
      });
    }

    // Clean up
    disconnectedUsers.delete(uid);
    playerGameMap.delete(uid);
    clearGameTimeouts(gameId);
    clearAllGameTimeouts(gameId);
  }, DISCONNECTION_MOVE_TIMEOUT);

  // Clear existing timeouts and set the custom disconnection timeout
  const updatedGameState = gameStates.get(gameId);
  if (updatedGameState) {
    // Clear existing timeouts
    if (updatedGameState.moveTimeout) clearTimeout(updatedGameState.moveTimeout);
    if (updatedGameState.waitTimeout) clearTimeout(updatedGameState.waitTimeout);

    updatedGameState.moveTimeout = disconnectionMoveTimeout;
    updatedGameState.waitTimeout = null;
    updatedGameState.turnExpiresAt = Date.now() + DISCONNECTION_MOVE_TIMEOUT;
    updatedGameState.moveTimeLimit = DISCONNECTION_MOVE_TIMEOUT;
    updatedGameState.status = 'SUSPENDED';
    gameStates.set(gameId, updatedGameState);
  }

  // Store the timeout for cleanup tracking
  storeGameTimeout(gameId, 'moveTimeout', disconnectionMoveTimeout);

  // Track disconnected user
  disconnectedUsers.set(uid, {
    gameId,
    disconnectTime: Date.now(),
    timer: disconnectionMoveTimeout,
    isInGame: true,
  });

  // Broadcast to remaining players
  console.log('===PLAYER_DISCONNECTED===');

  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_DISCONNECTED',
      disconnectedPlayer: uid,
      reconnectionTimeLimit: DISCONNECTION_MOVE_TIMEOUT,
      turnExpiresAt: Date.now() + DISCONNECTION_MOVE_TIMEOUT,
      gameStatus: 'SUSPENDED',
      message: `Player ${uid} disconnected. ${DISCONNECTION_MOVE_TIMEOUT / 1000}s to reconnect or game ends.`
    }
  });

  console.log(`🕐 Disconnection timeout started for ${uid} - ${DISCONNECTION_MOVE_TIMEOUT / 1000}s to reconnect (WILL NOT RESET)`);
};

/**
 * Handle regular disconnection (non-game)
 */
const handleRegularDisconnection = (uid: string): void => {
  console.log(`👤 Regular disconnect: ${uid}`);

  const disconnectionTimer = setTimeout(() => {
    console.log(`🧹 Cleaning up ${uid}`);
    disconnectedUsers.delete(uid);
    activeDisconnectionTimeouts.delete(uid);
  }, REGULAR_USER_TIMEOUT);

  disconnectedUsers.set(uid, {
    disconnectTime: Date.now(),
    timer: disconnectionTimer,
    isInGame: false,
  });
};

/**
 * Simplified user reconnection
 */
export const handleUserReconnection = async (uid: string, newWs: ExtendedWebSocket): Promise<boolean> => {
  const disconnectedInfo = disconnectedUsers.get(uid);

  if (!disconnectedInfo) return false;

  const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
  const maxReconnectTime = disconnectedInfo.isInGame ? DISCONNECTION_MOVE_TIMEOUT : REGULAR_USER_TIMEOUT;

  console.log(`🔄 Reconnection attempt for ${uid} after ${timeSinceDisconnect}ms`);

  if (timeSinceDisconnect <= maxReconnectTime) {
    // Clear disconnection timer
    clearTimeout(disconnectedInfo.timer);
    disconnectedUsers.delete(uid);
    activeDisconnectionTimeouts.delete(uid); // Remove from active timeouts

    // Register new connection
    handleNewConnection(uid, newWs);

    // Handle game reconnection
    if (disconnectedInfo.isInGame && disconnectedInfo.gameId) {
      await handleInGameReconnection(uid, disconnectedInfo.gameId);
    }

    console.log(`✅ ${uid} reconnected within ${timeSinceDisconnect}ms`);
    return true;
  }

  console.log(`❌ ${uid} reconnection failed - timeout expired`);
  return false;
};

/**
 * Simplified in-game reconnection using startTimeout from wsUtil
 */
const handleInGameReconnection = async (uid: string, gameId: string): Promise<void> => {
  const gameState = gameStates.get(gameId);
  if (!gameState) {
    console.log(`❌ Game ${gameId} not found for reconnection`);
    return;
  }

  const playerState = gameState.players[uid];
  if (!playerState) {
    console.log(`❌ Player ${uid} not found in game ${gameId}`);
    return;
  }

  console.log(`🎮 Processing reconnection for ${uid} in game ${gameId}`);

  // Update player status back to PLAYING
  playerState.status = 'PLAYING';
  gameState.turnExpiresAt = Date.now() + REGULAR_USER_TIMEOUT;

  // Clear existing timeouts
  clearAllGameTimeouts(gameId);

  // Reset game status to PLAYING
  gameState.status = 'PLAYING';
  gameStates.set(gameId, gameState);

  // Use startTimeout from wsUtil to set normal game timeout
  startTimeout(gameId);

  // Re-establish player-game mapping
  playerGameMap.set(uid, gameId);

  // Remove from active disconnection timeouts
  activeDisconnectionTimeouts.delete(uid);

  // Send current game state to reconnected player
  const playerData = clients.get(uid);
  if (playerData) {
    const updatedGameState = gameStates.get(gameId);
    const { moveTimeout, waitTimeout, ...cleanGameState } = updatedGameState!;

    try {
      // Broadcast reconnection to all players
      console.log('=====PLAYER_RECONNECTED=======');

      broadcastToGame({
        gameId,
        message: {
          type: 'PLAYER_RECONNECTED',
          data: { gameState: cleanGameState }
        }
      });

      delete playerState.reconnectionGraceEndsIn;
      delete playerState.disconectedAt;

      console.log(`🎮 ${uid} successfully reconnected to game ${gameId} using startTimeout`);
    } catch (error) {
      console.error(`❌ Failed to sync game state for ${uid}:`, error);
    }
  }
};

/**
 * Store game timeout for cleanup tracking
 */
const storeGameTimeout = (gameId: string, type: 'moveTimeout' | 'waitTimeout', timeout: NodeJS.Timeout): void => {
  if (!activeGameTimeouts.has(gameId)) {
    activeGameTimeouts.set(gameId, {});
  }

  const timeouts = activeGameTimeouts.get(gameId)!;

  // Clear existing timeout of same type
  if (timeouts[type]) {
    clearTimeout(timeouts[type]);
  }

  timeouts[type] = timeout;
};

/**
 * Clear specific game timeout
 */
const clearGameTimeouts = (gameId: string): void => {
  activeGameTimeouts.delete(gameId);
};

/**
 * Clear all timeouts for a specific game
 */
const clearAllGameTimeouts = (gameId: string): void => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (timeouts) {
    Object.values(timeouts).forEach(timeout => {
      if (timeout) {
        clearTimeout(timeout);
      }
    });
    activeGameTimeouts.delete(gameId);
  }

  console.log(`🧹 Cleared all timeouts for game ${gameId}`);
};