// websocket/heartbeatCleanup.ts - Fixed with proper GameState structure for two players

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
  getGracePeriodInfo 
} from './wsUtil';

const PING_INTERVAL = 2000;
const REGULAR_USER_TIMEOUT = 40000;
const IN_GAME_GRACE_PERIOD = 35000;

// Simple counter: how many pings sent without pong
const pingsSent = new Map<string, number>();
const disconnectionInProgress = new Set<string>();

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
  
  // Terminate old connection if exists
  if (existingPlayerData) {
    const existingWs = existingPlayerData.ws as ExtendedWebSocket;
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
  console.log(`✅ New connection registered for ${uid}`);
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

  // Remove from clients
  clients.delete(uid);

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

  // Start grace period using the utils function
  startGracePeriod(gameId, uid, IN_GAME_GRACE_PERIOD);

  // Update player status to DISCONNECTED in the game state
  if (gameState.players[uid]) {
    gameState.players[uid].status = 'DISCONNECTED';
    gameState.players[uid].reconnectionGraceEndsIn = Date.now() + IN_GAME_GRACE_PERIOD;
    gameStates.set(gameId, gameState);
  }

  // Set up disconnection tracking with grace period timer
  const disconnectionTimer = setTimeout(async () => {
    console.log(`⏰ Grace period expired for ${uid} in game ${gameId}`);
    
    // Get fresh game state in case it changed during grace period
    const currentGameState = gameStates.get(gameId);
    if (!currentGameState) {
      console.log(`❌ Game ${gameId} no longer exists`);
      disconnectedUsers.delete(uid);
      playerGameMap.delete(uid);
      return;
    }

    // End grace period as expired (not reconnected)
    endGracePeriod(gameId, false);

    // Find the opponent (the other player in the game)
    const allPlayerIds = Object.keys(currentGameState.players);
    const opponentId = allPlayerIds.find(playerId => playerId !== uid);
    
    if (opponentId && currentGameState.players[uid]) {
      const disconnectedPlayerStake = currentGameState.stake;

      console.log('===================END',{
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
    } else {
      // Fallback - end game without specific winner/loser if opponent not found
      console.log(`⚠️ Could not determine opponent for ${uid} in game ${gameId}`);
      // await endGame({
      //   gameId,
      //   reason: 'PLAYER_DISCONNECTED_TIMEOUT',
      // });
    }
    
    // Clean up disconnected user tracking
    disconnectedUsers.delete(uid);
    playerGameMap.delete(uid);
    
    // Send timeout notification if needed
    // try {
    //   await sendGameLostTimeoutNotification(currentGameState);
    // } catch (error) {
    //   console.error('❌ Failed to send timeout notification:', error);
    // }
  }, IN_GAME_GRACE_PERIOD);

  // Track disconnected user
  disconnectedUsers.set(uid, {
    gameId,
    disconnectTime: Date.now(),
    timer: disconnectionTimer,
    isInGame: true,
  });

  console.log(`🕐 Grace period started for ${uid} - ${IN_GAME_GRACE_PERIOD / 1000}s to reconnect`);
};

/**
 * Handle grace period expiry - determine game outcome for two-player game
 */
const handleGracePeriodExpiry = async (uid: string, gameId: string): Promise<void> => {
  const currentGameState = gameStates.get(gameId);
  if (!currentGameState) return;

  // Get all player UIDs from the Record<string, PlayerState>
  const allPlayerIds = Object.keys(currentGameState.players);
  const remainingPlayerIds = allPlayerIds.filter(playerId => {
    const player = currentGameState.players[playerId];
    return playerId !== uid && player.status !== 'DISCONNECTED' && player.status !== 'OFFLINE';
  });
  
  if (remainingPlayerIds.length === 0) {
    // All players disconnected
    await endGame(gameId, 'All players disconnected');
  } else if (remainingPlayerIds.length === 1 && currentGameState.status !== 'ENDED') {
    // One player remaining in two-player game - they win by default
    const winnerId = remainingPlayerIds[0];
    await endGame(gameId, 'Opponent disconnected during grace period', winnerId);
  } else {
    // Should not happen in a two-player exclusive game, but handle gracefully
    console.warn(`⚠️ Unexpected player count in two-player game ${gameId}: ${remainingPlayerIds.length} remaining`);
    
    // Remove disconnected player from game state
    delete currentGameState.players[uid];
    
    // If it was the disconnected player's turn, pass to the other player
    if (currentGameState.currentTurn === uid && remainingPlayerIds.length > 0) {
      currentGameState.currentTurn = remainingPlayerIds[0];
    }
    
    gameStates.set(gameId, currentGameState);
  }
};

/**
 * Handle immediate disconnection when game is already in grace period
 */
const handleImmediateGameDisconnection = async (uid: string, gameId: string, gameState: GameState): void => {
  const gracePeriodInfo = getGracePeriodInfo(gameId);
  
  if (gracePeriodInfo && gracePeriodInfo.playerId !== uid) {
    // Different player disconnected while another is in grace period
    // In a two-player game, this means both players are now disconnected
    console.log(`🚨 Both players disconnected in game ${gameId} - ending game immediately`);
    await endGame(gameId, 'Both players disconnected');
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
 * Enhanced user reconnection with grace period integration
 */
export const handleUserReconnection = async (uid: string, newWs: ExtendedWebSocket): Promise<boolean> => {
  const disconnectedInfo = disconnectedUsers.get(uid);
  if (!disconnectedInfo) return false;

  const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
  const maxGracePeriod = disconnectedInfo.isInGame ? IN_GAME_GRACE_PERIOD : REGULAR_USER_TIMEOUT;

  if (timeSinceDisconnect <= maxGracePeriod) {
    // Clear disconnection timer
    clearTimeout(disconnectedInfo.timer);
    disconnectedUsers.delete(uid);

    // Register new connection
    handleNewConnection(uid, newWs);

    // Handle game reconnection with grace period integration
    if (disconnectedInfo.isInGame && disconnectedInfo.gameId) {
      await handleInGameReconnectionWithGracePeriod(uid, disconnectedInfo.gameId);
    }

    console.log(`🔄 ${uid} reconnected within ${timeSinceDisconnect}ms`);
    return true;
  }

  console.log(`❌ ${uid} reconnection failed - grace period expired`);
  return false;
};

/**
 * Enhanced in-game reconnection with grace period management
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

  // Update player status back to PLAYING
  playerState.status = 'PLAYING';
  delete playerState.reconnectionGraceEndsIn;

  // Check if this reconnection should end a grace period
  const gracePeriodInfo = getGracePeriodInfo(gameId);
  if (gracePeriodInfo && gracePeriodInfo.playerId === uid) {
    console.log(`🕐 Ending grace period for successful reconnection of ${uid}`);
    endGracePeriod(gameId, true);
  }

  // Re-establish player-game mapping
  playerGameMap.set(uid, gameId);
  
  // Update game state
  gameStates.set(gameId, gameState);
  
  // Send current game state to reconnected player
  const playerData = clients.get(uid);
  if (playerData) {
    try {
      playerData.ws.send(JSON.stringify({
        type: 'GAME_STATE_SYNC',
        gameState,
        message: 'Reconnected to game successfully',
        gracePeriodEnded: !!gracePeriodInfo
      }));
      
      console.log(`🎮 ${uid} successfully reconnected to game ${gameId}`);
    } catch (error) {
      console.error(`❌ Failed to sync game state for ${uid}:`, error);
    }
  }
};