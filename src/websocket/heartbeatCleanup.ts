// websocket/heartbeatCleanup.ts
import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';

const HEARTBEAT_INTERVAL = 1000;
const REGULAR_USER_TIMEOUT = 40000;
const IN_GAME_GRACE_PERIOD = 35000;
const PING_INTERVAL = 2000;
const PONG_TIMEOUT = 2000; // Increased from 3000 for poor connections
const MAX_CONSECUTIVE_MISSED_PONGS = 3; // Allow multiple missed pongs before marking as dead
const POOR_CONNECTION_THRESHOLD = 2; // Number of missed pongs before considering connection poor
const ADAPTIVE_TIMEOUT_MULTIPLIER = 1.5; // Increase timeouts for poor connections

interface DisconnectedUserInfo {
  gameId?: string;
  disconnectTime: number;
  timer: NodeJS.Timeout;
  isInGame: boolean;
}

interface ConnectionHealth {
  consecutiveMissedPongs: number;
  lastPongReceived: number;
  averageResponseTime: number;
  responseTimeHistory: number[];
  isPoorConnection: boolean;
  adaptiveTimeout: number;
}

// Track connection health for each client
const connectionHealth = new Map<string, ConnectionHealth>();

/**
 * Initialize connection health tracking for a new client
 */
const initializeConnectionHealth = (uid: string): ConnectionHealth => {
  const health: ConnectionHealth = {
    consecutiveMissedPongs: 0,
    lastPongReceived: Date.now(),
    averageResponseTime: 0,
    responseTimeHistory: [],
    isPoorConnection: false,
    adaptiveTimeout: PONG_TIMEOUT,
  };
  connectionHealth.set(uid, health);
  return health;
};

/**
 * Update connection health based on pong response time
 */
const updateConnectionHealth = (uid: string, responseTime: number): void => {
  const health = connectionHealth.get(uid) || initializeConnectionHealth(uid);
  
  // Reset consecutive missed pongs on successful response
  health.consecutiveMissedPongs = 0;
  health.lastPongReceived = Date.now();
  
  // Track response time history (keep last 10 responses)
  health.responseTimeHistory.push(responseTime);
  if (health.responseTimeHistory.length > 10) {
    health.responseTimeHistory.shift();
  }
  
  // Calculate average response time
  health.averageResponseTime = 
    health.responseTimeHistory.reduce((sum, time) => sum + time, 0) / 
    health.responseTimeHistory.length;
  
  // Determine if connection is poor based on response times
  const slowResponses = health.responseTimeHistory.filter(time => time > 2000).length;
  health.isPoorConnection = slowResponses >= 3 || health.averageResponseTime > 1500;
  
  // Adjust adaptive timeout based on connection quality
  if (health.isPoorConnection) {
    health.adaptiveTimeout = Math.min(
      PONG_TIMEOUT * ADAPTIVE_TIMEOUT_MULTIPLIER * 2,
      10000 // Cap at 10 seconds
    );
  } else {
    health.adaptiveTimeout = PONG_TIMEOUT;
  }
  
  connectionHealth.set(uid, health);
  
  if (health.isPoorConnection) {
    console.log(`📶 Poor connection detected for user ${uid} (avg: ${Math.round(health.averageResponseTime)}ms)`);
  }
};

/**
 * Handle missed pong with graduated response
 */
const handleMissedPong = (uid: string): boolean => {
  const health = connectionHealth.get(uid) || initializeConnectionHealth(uid);
  health.consecutiveMissedPongs++;
  
  const timeSinceLastPong = Date.now() - health.lastPongReceived;
  
  console.warn(`⚠️ Missed pong ${health.consecutiveMissedPongs}/${MAX_CONSECUTIVE_MISSED_PONGS} from user ${uid} (${timeSinceLastPong}ms since last pong)`);
  
  // For poor connections, be more lenient
  const effectiveMaxMissed = health.isPoorConnection ? MAX_CONSECUTIVE_MISSED_PONGS + 2 : MAX_CONSECUTIVE_MISSED_PONGS;
  
  if (health.consecutiveMissedPongs >= effectiveMaxMissed) {
    console.error(`❌ Connection dead for user ${uid} (missed ${health.consecutiveMissedPongs} consecutive pongs)`);
    return true; // Mark as dead
  }
  
  // For poor connections, send a connectivity check message
  if (health.isPoorConnection && health.consecutiveMissedPongs >= POOR_CONNECTION_THRESHOLD) {
    sendConnectivityCheck(uid);
  }
  
  return false; // Keep alive but flag as concerning
};

/**
 * Send connectivity check message to client
 */
const sendConnectivityCheck = (uid: string): void => {
  const playerData = clients.get(uid);
  if (!playerData) return;
  
  const ws = playerData.ws as ExtendedWebSocket;
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify({
        type: 'CONNECTIVITY_CHECK',
        timestamp: Date.now(),
        message: 'Your connection seems unstable. Please ensure stable internet.'
      }));
      console.log(`📡 Sent connectivity check to user ${uid}`);
    } catch (error) {
      console.error(`❌ Failed to send connectivity check to user ${uid}:`, error);
    }
  }
};

/**
 * Enhanced heartbeat cleanup that handles poor connections gracefully
 */
export const startHeartbeatCleanup = () => {
  console.log('🫀 Starting enhanced heartbeat cleanup system with poor connection handling...');

  // Set up custom ping interval with adaptive timing
  const pingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      if (playerData?.uid.match('ai_bot_')) return;
      
      const ws = playerData.ws as ExtendedWebSocket;
      const health = connectionHealth.get(uid) || initializeConnectionHealth(uid);
      
      if (ws.readyState === WebSocket.OPEN) {
        // Clear any existing pong timeout for this client
        if (ws.pongTimeout) {
          clearTimeout(ws.pongTimeout);
        }

        const pingTimestamp = Date.now();
        
        // Send custom PING message with connection quality info
        try {
          ws.send(JSON.stringify({
            type: 'PING',
            timestamp: pingTimestamp,
            connectionQuality: health.isPoorConnection ? 'poor' : 'good',
            adaptiveTimeout: health.adaptiveTimeout
          }));

          // Set adaptive timeout based on connection quality
          ws.pongTimeout = setTimeout(() => {
            const isDead = handleMissedPong(uid);
            if (isDead) {
              ws.isAlive = false;
            }
          }, health.adaptiveTimeout);

          // Store ping timestamp for response time calculation
          ws.lastPingTimestamp = pingTimestamp;

        } catch (error) {
          console.error(`❌ Failed to send ping to user ${uid}:`, error);
          ws.isAlive = false;
        }
      }
    });
  }, PING_INTERVAL);

  // Main heartbeat cleanup interval
  const heartbeatInterval = setInterval(() => {
    const currentTime = Date.now();
    const clientsToCleanup: string[] = [];

    clients.forEach((playerData, uid) => {
      const ws = playerData.ws as ExtendedWebSocket;
      const health = connectionHealth.get(uid);

      // Check if connection is dead
      if (ws.readyState !== WebSocket.OPEN || ws.isAlive === false) {
        clientsToCleanup.push(uid);
        return;
      }

      // Additional check for long periods without any pong response
      if (health && (currentTime - health.lastPongReceived) > (health.adaptiveTimeout * 3)) {
        console.warn(`❌ No pong received from ${uid} for ${currentTime - health.lastPongReceived}ms - marking as dead`);
        clientsToCleanup.push(uid);
        return;
      }

      // Reset isAlive flag for next heartbeat check
      if (ws.isAlive === undefined) {
        ws.isAlive = true;
      }
    });

    // Process cleanup for dead connections
    clientsToCleanup.forEach((uid) => {
      handleUserDisconnection(uid);
    });
  }, HEARTBEAT_INTERVAL);

  // Cleanup intervals on process termination
  const cleanup = () => {
    clearInterval(pingInterval);
    clearInterval(heartbeatInterval);
    
    // Clear all pong timeouts
    clients.forEach((playerData, uid) => {
      const ws = playerData.ws as ExtendedWebSocket;
      if (ws.pongTimeout) {
        clearTimeout(ws.pongTimeout);
      }
    });
    
    connectionHealth.clear();
  };

  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
};

/**
 * Enhanced PONG response handler with response time tracking
 */
export const handlePongResponse = (uid: string, originalTimestamp?: number) => {
  const playerData = clients.get(uid);
  if (!playerData) return;

  const ws = playerData.ws as ExtendedWebSocket;
  const pongTimestamp = Date.now();
  
  // Clear the pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // Mark connection as alive
  ws.isAlive = true;
  
  // Calculate response time if we have the original ping timestamp
  let responseTime = 0;
  if (originalTimestamp || ws.lastPingTimestamp) {
    responseTime = pongTimestamp - (originalTimestamp || ws.lastPingTimestamp || pongTimestamp);
    updateConnectionHealth(uid, responseTime);
  }
  
  const health = connectionHealth.get(uid);
  const connectionStatus = health?.isPoorConnection ? '📶 poor' : '📶 good';
  
  console.log(`💓 Received pong from user ${uid} (${responseTime}ms) - ${connectionStatus}`);
  
  // Send connection quality feedback to client if connection is poor
  if (health?.isPoorConnection && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify({
        type: 'CONNECTION_QUALITY_UPDATE',
        quality: 'poor',
        averageResponseTime: Math.round(health.averageResponseTime),
        suggestion: 'Consider switching to a more stable internet connection'
      }));
    } catch (error) {
      console.error(`❌ Failed to send connection quality update to ${uid}:`, error);
    }
  }
};

/**
 * Handle user disconnection with connection quality consideration
 */
export const handleUserDisconnection = (uid: string) => {
  const playerData = clients.get(uid);
  if (!playerData || uid.match('ai_bot')) return;

  const ws = playerData.ws as ExtendedWebSocket;
  const health = connectionHealth.get(uid);
  
  // Clear any pending pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // Clean up connection health tracking
  connectionHealth.delete(uid);

  const gameId = playerGameMap.get(uid);
  const isInGame = !!gameId;
  const gameState = gameId ? gameStates.get(gameId) : null;

  const connectionType = health?.isPoorConnection ? 'poor connection' : 'stable connection';
  console.log(`🔌 User ${uid} disconnected (${connectionType}). In game: ${isInGame}`);

  // Remove from active clients immediately
  clients.delete(uid);

  // Handle different disconnection scenarios
  if (isInGame && gameState) {
    // For poor connections, provide longer grace period
    const adjustedGracePeriod = health?.isPoorConnection ? 
      Math.round(IN_GAME_GRACE_PERIOD * 1.5) : 
      IN_GAME_GRACE_PERIOD;
    
    handleInGameDisconnection(uid, gameId, gameState, adjustedGracePeriod);
  } else {
    handleRegularDisconnection(uid);
  }

  // Always broadcast updated online users
  broadcastOnlineUsers();
};

/**
 * Handle disconnection for players currently in a game with adaptive grace period
 */
const handleInGameDisconnection = (
  uid: string,
  gameId: string,
  gameState: any,
  gracePeriod: number = IN_GAME_GRACE_PERIOD
) => {
  const player = gameState.players[uid];
  if (!player) return;

  // Mark player as disconnected in game state
  player.status = 'DISCONNECTED';
  player.reconnectionGraceEndsIn = Date.now() + gracePeriod;

  // Pause the move timeout if it's the disconnected player's turn
  if (gameState.currentTurn === uid && gameState.moveTimeout) {
    const remainingTime = gameState.turnExpiresAt
      ? Math.max(0, gameState.turnExpiresAt - Date.now())
      : 0;

    gameState.pausedMoveTimeRemaining = remainingTime;
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;

    console.log(
      `⏸️ Paused move timeout for disconnected player ${uid} with ${remainingTime}ms remaining`,
    );
  }

  // Set up grace period timer
  const graceTimer = setTimeout(async () => {
    await handleGracePeriodExpired(uid, gameId, gameState);
  }, gracePeriod);

  // Store disconnection info
  const disconnectedInfo: DisconnectedUserInfo = {
    gameId,
    disconnectTime: Date.now(),
    timer: graceTimer,
    isInGame: true,
  };

  disconnectedUsers.set(uid, disconnectedInfo);

  // Notify opponent about disconnection with grace period info
  notifyOpponentOfDisconnection(gameState, uid, gracePeriod);

  console.log(
    `⏰ Started ${gracePeriod / 1000}s grace period for player ${uid} in game ${gameId}`,
  );
};

/**
 * Handle regular disconnection (not in game)
 */
const handleRegularDisconnection = (uid: string) => {
  // Skip cleanup if this is an AI bot
  if (uid.match('ai_bot_')) {
    console.log(`🤖 Skipping disconnection cleanup for AI bot ${uid}`);
    return;
  }

  // Set up regular timeout
  const regularTimer = setTimeout(() => {
    // Final cleanup after regular timeout
    disconnectedUsers.delete(uid);
    console.log(
      `🧹 Final cleanup for regular user ${uid} after ${
        REGULAR_USER_TIMEOUT / 1000
      }s`,
    );
  }, REGULAR_USER_TIMEOUT);

  // Store disconnection info
  const disconnectedInfo: DisconnectedUserInfo = {
    disconnectTime: Date.now(),
    timer: regularTimer,
    isInGame: false,
  };

  disconnectedUsers.set(uid, disconnectedInfo);

  console.log(
    `⏰ Started ${
      REGULAR_USER_TIMEOUT / 1000
    }s cleanup timer for regular user ${uid}`,
  );
};

/**
 * Handle reconnection within grace period
 */
export const handleUserReconnection = async (uid: string) => {
  const disconnectedInfo = disconnectedUsers.get(uid);
  if (!disconnectedInfo) return false;

  const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
  const maxGracePeriod = disconnectedInfo.isInGame
    ? IN_GAME_GRACE_PERIOD
    : REGULAR_USER_TIMEOUT;

  if (timeSinceDisconnect <= maxGracePeriod) {
    // Clear the cleanup timer
    clearTimeout(disconnectedInfo.timer);
    disconnectedUsers.delete(uid);

    // Initialize fresh connection health for reconnected user
    initializeConnectionHealth(uid);

    if (disconnectedInfo.isInGame && disconnectedInfo.gameId) {
      await handleInGameReconnection(uid, disconnectedInfo.gameId);
    }

    console.log(
      `✅ Player ${uid} reconnected within grace period (${timeSinceDisconnect}ms)`,
    );
    return true;
  }

  console.log(
    `❌ Player ${uid} reconnection failed - grace period expired (${timeSinceDisconnect}ms > ${maxGracePeriod}ms)`,
  );
  return false;
};

/**
 * Handle reconnection for in-game players
 */
const handleInGameReconnection = async (uid: string, gameId: string) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  const player = gameState.players[uid];
  if (!player) return;

  // Update player status
  player.status = 'WAITING';
  delete player.reconnectionGraceEndsIn;

  // Resume move timeout with fresh time if it's the player's turn
  if (gameState.currentTurn === uid && gameState.pausedMoveTimeRemaining) {
    const PLAY_TIMEOUT_DURATION = 35000;
    const freshTime = PLAY_TIMEOUT_DURATION;
    gameState.turnExpiresAt = Date.now() + freshTime;

    gameState.moveTimeout = setTimeout(async () => {
      console.log(`⏰ Move timeout expired for reconnected player ${uid}`);
      const opponentId = Object.keys(gameState.players).find(
        (id) => id !== uid,
      );
      if (opponentId) {
        sendGameLostTimeoutNotification({
          uid,
          stake: gameState.stake.amount,
        });
        await endGame({
          gameId,
          winner: opponentId,
          loser: { uid, stake: gameState.stake },
          reason: 'TIMEOUT',
        });
      }
    }, freshTime);

    delete gameState.pausedMoveTimeRemaining;
    console.log(`▶️ Resumed move timeout for ${uid} with fresh ${freshTime}ms`);
  }

  // Notify opponent of reconnection
  notifyOpponentOfReconnection(gameState, uid);
};

/**
 * Handle grace period expiration for in-game players
 */
const handleGracePeriodExpired = async (
  uid: string,
  gameId: string,
  gameState: any,
) => {
  console.log(`⏰ Grace period expired for player ${uid} in game ${gameId}`);

  // Remove from disconnected users
  disconnectedUsers.delete(uid);

  // Find opponent
  const opponentId = Object.keys(gameState.players).find((id) => id !== uid);
  if (!opponentId) return;

  // End the game with timeout reason
  await endGame({
    gameId,
    winner: opponentId,
    loser: {
      uid,
      stake: gameState.players[uid]?.stake || gameState.stake,
    },
    reason: 'DISCONNECTION_TIMEOUT',
  });

  // Clean up game state
  gameStates.delete(gameId);
  playerGameMap.delete(uid);
  playerGameMap.delete(opponentId);

  console.log(
    `🎮 Game ${gameId} ended due to player ${uid} disconnection timeout`,
  );
};

/**
 * Notify opponent about player disconnection with grace period info
 */
const notifyOpponentOfDisconnection = (
  gameState: GameState,
  disconnectedUid: string,
  gracePeriod: number = IN_GAME_GRACE_PERIOD
) => {
  const opponentId = Object.keys(gameState.players).find(
    (id) => id !== disconnectedUid,
  );
  if (!opponentId) return;

  const opponent = clients.get(opponentId);
  if (opponent?.ws.readyState === WebSocket.OPEN) {
    const {
      moveTimeout,
      waitTimeout,
      pausedMoveTimeRemaining,
      ...cleanGameState
    } = gameState;

    opponent.ws.send(
      JSON.stringify({
        type: 'PLAYER_DISCONNECTED',
        data: {
          disconnectedPlayer: disconnectedUid,
          gameState: cleanGameState,
          reconnectionGraceEndsIn: gameState.players[disconnectedUid].reconnectionGraceEndsIn,
          gracePeriodMs: gracePeriod,
        },
      }),
    );

    console.log(
      `📢 Notified ${opponentId} about ${disconnectedUid}'s disconnection (${gracePeriod}ms grace period)`,
    );
  }
};

/**
 * Notify opponent about player reconnection
 */
const notifyOpponentOfReconnection = (
  gameState: GameState,
  reconnectedUid: string,
) => {
  const opponentId = Object.keys(gameState.players).find(
    (id) => id !== reconnectedUid,
  );
  if (!opponentId) return;

  const opponent = clients.get(opponentId);
  if (opponent?.ws.readyState === WebSocket.OPEN) {
    const {
      moveTimeout,
      waitTimeout,
      pausedMoveTimeRemaining,
      ...cleanGameState
    } = gameState;

    opponent.ws.send(
      JSON.stringify({
        type: 'PLAYER_RECONNECTED',
        data: {
          reconnectedPlayer: reconnectedUid,
          gameState: cleanGameState,
        },
      }),
    );

    console.log(
      `📢 Notified ${opponentId} about ${reconnectedUid}'s reconnection`,
    );
  }
};

/**
 * Clean up resources when server shuts down
 */
export const cleanupHeartbeatSystem = () => {
  console.log('🧹 Cleaning up heartbeat system...');

  // Clear all disconnection timers
  disconnectedUsers.forEach((info, uid) => {
    clearTimeout(info.timer);
  });

  // Clear all pong timeouts
  clients.forEach((playerData, uid) => {
    const ws = playerData.ws as ExtendedWebSocket;
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
    }
  });

  // Clear connection health tracking
  connectionHealth.clear();
  disconnectedUsers.clear();

  console.log('✅ Heartbeat cleanup system stopped');
};