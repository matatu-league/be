// websocket/heartbeatCleanup.ts - Fixed with proper grace period reset and fresh timeouts

import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState, PlayerState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';

import { 
  startGracePeriod, 
  endGracePeriod, 
  isGameInGracePeriod,
  getGracePeriodInfo,
  clearGracePeriod  // Add this import if it exists in wsUtil
} from './wsUtil';
import { WebSocketMessageType } from '../types/messageTypes';

const PING_INTERVAL = 2000;
const REGULAR_USER_TIMEOUT = 40000;
const IN_GAME_GRACE_PERIOD = 35000;

// Simple counter: how many pings sent without pong
const pingsSent = new Map<string, number>();
const disconnectionInProgress = new Set<string>();

// Track active game timeouts for cleanup on reconnection
const activeGameTimeouts = new Map<string, {
  moveTimeout?: NodeJS.Timeout;
  waitTimeout?: NodeJS.Timeout;
  gracePeriodTimeout?: NodeJS.Timeout;
}>();

interface DisconnectedUserInfo {
  gameId?: string;
  disconnectTime: number;
  timer: NodeJS.Timeout;
  isInGame: boolean;
}

/**
 * Start the heartbeat system
 */
export const startHeartbeatCleanup = (): void => {
  console.log('🚀 Starting enhanced ping counter system with grace period support...');

  setInterval(() => {
    clients.forEach((playerData, uid) => {
      // Skip AI bots
      if (uid.match(/ai_bot/)) return;
      
      const ws = playerData.ws as ExtendedWebSocket;
      
      // Skip if already processing disconnection
      if (disconnectionInProgress.has(uid)) return;
      
      // Skip if socket is not open
      if (ws.readyState !== WebSocket.OPEN) return;

      // Get current ping count
      const currentPings = pingsSent.get(uid) || 0;
      
      // If we've already sent 3 pings, disconnect
      if (currentPings >= 3) {
        console.log('💀 Connection lost - no response to pings');
        handleUserDisconnection(uid, 'No response after 3 pings');
        return;
      }

      // Send ping and increment counter
      try {
        ws.send(JSON.stringify({ type: 'PING' }));
        const newPingCount = currentPings + 1;
        pingsSent.set(uid, newPingCount);
        console.log(`📡 Ping ${newPingCount}/3 → ${uid}`);
      } catch (error) {
        console.error(`❌ Ping failed for ${uid}:`, error);
        handleUserDisconnection(uid, 'Ping send failed');
      }
    });
  }, PING_INTERVAL);
};

/**
 * Handle pong response - clear ping counter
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
  
  console.log(`🏓 Pong ← ${uid} (cleared ping counter)`);
};

/**
 * Handle new connection - reset ping counter
 */
export const handleNewConnection = (uid: string, newWs: ExtendedWebSocket): void => {
  const existingPlayerData = clients.get(uid);

  if (existingPlayerData) {
    const existingWs = existingPlayerData.ws as ExtendedWebSocket;
    existingPlayerData.ws = newWs;
    console.log(`🔄 Replacing old connection for ${uid}`);
    
    if (existingWs.pongTimeout) {
      clearTimeout(existingWs.pongTimeout);
      existingWs.pongTimeout = undefined;
    }
    existingWs.isAlive = false;
  }

  // Reset ping counter for fresh start
  pingsSent.set(uid, 0);
  disconnectionInProgress.delete(uid);
  const gameId = playerGameMap.get(uid);

  function findGameByPlayerUid(uid: string) {
    for (const [gameId, gameState] of gameStates.entries()) {
      if (gameState.players[uid]) {
        return gameState;
      }
    }
    return null; // not found
  }
// 
  // log

  // existingPlayerData.ws.send(

  // )

  const gameState = findGameByPlayerUid(uid);

      const {
        moveTimeout,
        waitTimeout,
        pausedMoveTimeRemaining,
        ...cleanGameState
      } = gameState;


      if (gameState?.status === 'SUSPENDED' || gameState.gameOverState) {
        existingPlayerData.ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: { 
            gameState: cleanGameState
          }
        }));
        gameStates.delete(gameState.gameId);
      }


  console.log(`✅✅✅✅✅ New connection registered for ${uid}`,gameId, playerGameMap, gameStates, gameStates.get(gameId));
};

/**
 * Enhanced user disconnection handler with grace period integration
 */
export const handleUserDisconnection = (uid: string, reason?: string): void => {
  // Prevent duplicate processing
  if (disconnectionInProgress.has(uid)) return;
  
  const playerData = clients.get(uid);
  if (!playerData || uid.match(/ai_bot/)) return;

  disconnectionInProgress.add(uid);
  console.log(`👋 ${uid} disconnecting: ${reason || 'Unknown'}`);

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
  const gameId = playerGameMap.get(uid);
  const isInGame = !!gameId;
  const gameState = gameId ? gameStates.get(gameId) : null;

  if (isInGame && gameState) {
    handleInGameDisconnectionWithGracePeriod(uid, gameId, gameState);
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
 * Enhanced in-game disconnection handler using grace period system
 */
const handleInGameDisconnectionWithGracePeriod = (uid: string, gameId: string, gameState: GameState): void => {
  console.log(`🎮 In-game disconnect: ${uid} from game ${gameId}`);

  // Check if game is already in a grace period
  if (isGameInGracePeriod(gameId)) {
    console.log(`⚠️ Game ${gameId} already in grace period - handling immediate disconnection`);
    handleImmediateGameDisconnection(uid, gameId, gameState);
    return;
  }

  // Clear any existing game timeouts for this game
  clearAllGameTimeouts(gameId);

  // Start grace period using the utils function
  startGracePeriod(gameId, uid, IN_GAME_GRACE_PERIOD);

  // Update player status to DISCONNECTED in the game state
  if (gameState.players[uid]) {
    gameState.players[uid].status = 'DISCONNECTED';
    gameState.players[uid].disconectedAt = Date.now();
    gameState.players[uid].reconnectionGraceEndsIn = Date.now() + IN_GAME_GRACE_PERIOD;
    
    // Store the remaining move time if player was on turn
    if (gameState.currentTurn === uid && gameState.moveTimeout) {
      // Calculate how much time was left on their move
      const timeElapsed = Date.now() - (gameState.turnStartTime || Date.now());
      const moveTimeLimit = gameState.moveTimeLimit || 30000; // Default 30s
      gameState.pausedMoveTimeRemaining = Math.max(0, moveTimeLimit - timeElapsed);
      
      // Clear the active move timeout
      clearTimeout(gameState.moveTimeout);
      delete gameState.moveTimeout;
    }
    
    gameStates.set(gameId, gameState);
  }

  // Set up disconnection tracking with grace period timer
  const gracePeriodTimer = setTimeout(async () => {
    console.log(`⏰ Grace period expired for ${uid} in game ${gameId}`);
    
    // Get fresh game state in case it changed during grace period
    const currentGameState = gameStates.get(gameId);
    if (!currentGameState) {
      console.log(`❌ Game ${gameId} no longer exists`);
      disconnectedUsers.delete(uid);
      // playerGameMap.delete(uid);
      clearGameTimeouts(gameId);
      return;
    }

    // End grace period as expired (not reconnected)
    endGracePeriod(gameId, false);

    // Find the opponent (the other player in the game)
    const allPlayerIds = Object.keys(currentGameState.players);
    const opponentId = allPlayerIds.find(playerId => playerId !== uid);
    
    if (opponentId && currentGameState.players[uid]) {
      const disconnectedPlayerStake = currentGameState.stake;

      console.log('===================END', {
        gameId,
        winner: opponentId,
        loser: { 
          stake: disconnectedPlayerStake, 
          uid 
        },
        reason: 'TIMEOUT',
      });
      
      // End the game with the opponent as winner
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
    
    // Clean up disconnected user tracking
    disconnectedUsers.delete(uid);
    // playerGameMap.delete(uid);
    clearGameTimeouts(gameId);
  }, IN_GAME_GRACE_PERIOD);

  // Store the grace period timeout for potential cleanup
  storeGameTimeout(gameId, 'gracePeriodTimeout', gracePeriodTimer);

  // Track disconnected user
  disconnectedUsers.set(uid, {
    gameId,
    disconnectTime: Date.now(),
    timer: gracePeriodTimer,
    isInGame: true,
  });

  console.log(`🕐 Grace period started for ${uid} - ${IN_GAME_GRACE_PERIOD / 1000}s to reconnect`);
};

/**
 * Handle immediate disconnection when game is already in grace period
 */
const handleImmediateGameDisconnection = async (uid: string, gameId: string, gameState: GameState): void => {
  const gracePeriodInfo = getGracePeriodInfo(gameId);
  
  if (gracePeriodInfo && gracePeriodInfo.playerId !== uid) {
    // Different player disconnected while another is in grace period
    console.log(`🚨 Both players disconnected in game ${gameId} - ending game immediately`);
    clearAllGameTimeouts(gameId);
    await endGame({ gameId, reason: 'Both players disconnected' });
  } else {
    // Same player disconnected again - treat as regular disconnection
    console.log(`🔄 Player ${uid} disconnected again during grace period`);
    handleRegularDisconnection(uid);
  }
};

/**
 * Handle regular disconnection (non-game)
 */
const handleRegularDisconnection = (uid: string): void => {
  console.log(`👤 Regular disconnect: ${uid}`);
  
  const disconnectionTimer = setTimeout(() => {
    console.log(`🧹 Cleaning up ${uid}`);
    disconnectedUsers.delete(uid);
  }, REGULAR_USER_TIMEOUT);

  disconnectedUsers.set(uid, {
    disconnectTime: Date.now(),
    timer: disconnectionTimer,
    isInGame: false,
  });
};

/**
 * Enhanced user reconnection with grace period integration and timeout reset
 */
export const handleUserReconnection = async (uid: string, newWs: ExtendedWebSocket): Promise<boolean> => {
  const disconnectedInfo = disconnectedUsers.get(uid);
  
  if (!disconnectedInfo) return false;

  const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
  const maxGracePeriod = disconnectedInfo.isInGame ? IN_GAME_GRACE_PERIOD : REGULAR_USER_TIMEOUT;
  
  console.log(`🔄 Reconnection attempt for ${uid} after ${timeSinceDisconnect}ms`);

  if (timeSinceDisconnect <= maxGracePeriod) {
    // Clear disconnection timer
    clearTimeout(disconnectedInfo.timer);
    disconnectedUsers.delete(uid);
    
    console.log('handleNewConnection=====3');
    // Register new connection
    handleNewConnection(uid, newWs);

    // Handle game reconnection with grace period integration
    if (disconnectedInfo.isInGame && disconnectedInfo.gameId) {
      await handleInGameReconnectionWithGracePeriod(uid, disconnectedInfo.gameId);
    }

    console.log(`✅ ${uid} reconnected within ${timeSinceDisconnect}ms`);
    return true;
  }

  console.log(`❌ ${uid} reconnection failed - grace period expired`);
  return false;
};

/**
 * Enhanced in-game reconnection with grace period management and fresh timeouts
 */
const handleInGameReconnectionWithGracePeriod = async (uid: string, gameId: string): Promise<void> => {
  const gameState = gameStates.get(gameId);
  if (!gameState) {
    console.log(`❌ Game ${gameId} not found for reconnection`);
    return;
  }

  // Check if player exists in the Record<string, PlayerState>
  const playerState = gameState.players[uid];
  if (!playerState) {
    console.log(`❌ Player ${uid} not found in game ${gameId}`);
    return;
  }

  console.log(`🎮 Processing reconnection for ${uid} in game ${gameId}`);

  // Update player status back to PLAYING
  playerState.status = 'PLAYING';
  delete playerState.reconnectionGraceEndsIn;
  delete playerState.disconectedAt;

  // Clear any existing grace period and timeouts for this game
  clearAllGameTimeouts(gameId);

  // Check if this reconnection should end a grace period
  const gracePeriodInfo = getGracePeriodInfo(gameId);
  if (gracePeriodInfo && gracePeriodInfo.playerId === uid) {
    console.log(`🕐 Ending grace period for successful reconnection of ${uid}`);
    endGracePeriod(gameId, true);
  }

  playerGameMap.set(uid, gameId);

  // Reset game timeouts with fresh time - not paused time
  resetGameTimeouts(gameState, gameId);

  // Re-establish player-game mapping
  
  
  // Update game state
  gameStates.set(gameId, gameState);
  
  // Send current game state to reconnected player
  const playerData = clients.get(uid);
  if (playerData) {
    const {
      moveTimeout,
      waitTimeout,
      pausedMoveTimeRemaining,
      ...cleanGameState
    } = gameState;

    try {
      playerData.ws.send(JSON.stringify({
        type: 'MOVE',
        data: { gameState: cleanGameState },
        message: 'Reconnected to game successfully',
        gracePeriodEnded: !!gracePeriodInfo,
        freshTimeouts: true // Indicate that timeouts are reset
      }));
      
      console.log(`🎮 ${uid} successfully reconnected to game ${gameId} with fresh timeouts`);
    } catch (error) {
      console.error(`❌ Failed to sync game state for ${uid}:`, error);
    }
  }
};

/**
 * Reset game timeouts with fresh time (not paused time)
 */
const resetGameTimeouts = (gameState: GameState, gameId: string): void => {
  // Clear any existing paused time - user gets fresh time on reconnection
  delete gameState.pausedMoveTimeRemaining;
  
  // If it's the reconnecting player's turn, start fresh move timeout
  if (gameState.status === 'PLAYING' && gameState.currentTurn) {
    const moveTimeLimit = gameState.moveTimeLimit || 30000; // Default 30s
    
    // Set fresh turn start time
    gameState.turnStartTime = Date.now();
    
    // Create fresh move timeout
    const moveTimeout = setTimeout(() => {
      // Handle move timeout logic here
      console.log(`⏰ Fresh move timeout for player ${gameState.currentTurn} in game ${gameId}`);
      // Add your move timeout handler logic here
      
    }, moveTimeLimit);
    
    gameState.moveTimeout = moveTimeout;
    storeGameTimeout(gameId, 'moveTimeout', moveTimeout);
    
    console.log(`🕐 Fresh move timeout set for ${gameState.currentTurn}: ${moveTimeLimit}ms`);
  }
};

/**
 * Store game timeout for cleanup tracking
 */
const storeGameTimeout = (gameId: string, type: 'moveTimeout' | 'waitTimeout' | 'gracePeriodTimeout', timeout: NodeJS.Timeout): void => {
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