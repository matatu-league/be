// websocket/heartbeatCleanup.ts - Complete enhanced version with race condition fixes

import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';

const HEARTBEAT_INTERVAL = 1000;
const REGULAR_USER_TIMEOUT = 40000;
const IN_GAME_GRACE_PERIOD = 35000;
const PING_INTERVAL = 3000;
const PONG_TIMEOUT = 3000;
const MAX_CONSECUTIVE_MISSED_PONGS = 3;
const POOR_CONNECTION_THRESHOLD = 2;
const ADAPTIVE_TIMEOUT_MULTIPLIER = 1.5;

// Connection state tracking
interface ConnectionState {
  isProcessingDisconnection: boolean;
  lastValidPong: number;
  disconnectionReason?: string;
}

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

// Track connection health and state for each client
const connectionHealth = new Map<string, ConnectionHealth>();
const connectionStates = new Map<string, ConnectionState>();
const disconnectionInProgress = new Set<string>();

/**
 * Initialize connection tracking for a new client
 */
const initializeConnectionTracking = (uid: string): void => {
  const health: ConnectionHealth = {
    consecutiveMissedPongs: 0,
    lastPongReceived: Date.now(),
    averageResponseTime: 0,
    responseTimeHistory: [],
    isPoorConnection: false,
    adaptiveTimeout: PONG_TIMEOUT,
  };

  const state: ConnectionState = {
    isProcessingDisconnection: false,
    lastValidPong: Date.now(),
  };

  connectionHealth.set(uid, health);
  connectionStates.set(uid, state);
};

/**
 * Set up WebSocket event listeners to catch immediate disconnections
 */
const setupWebSocketEventListeners = (uid: string, ws: ExtendedWebSocket): void => {
  // Handle immediate socket closure
  ws.on('close', (code: number, reason: Buffer) => {
    console.log(`🔌 WebSocket closed for user ${uid} - Code: ${code}, Reason: ${reason.toString()}`);
    // Immediately handle disconnection without waiting for heartbeat
    setImmediate(() => handleUserDisconnection(uid, `WebSocket closed - Code: ${code}`));
  });

  // Handle socket errors
  ws.on('error', (error: Error) => {
    console.error(`❌ WebSocket error for user ${uid}:`, error);
    setImmediate(() => handleUserDisconnection(uid, `WebSocket error: ${error.message}`));
  });

  // Handle unexpected response (connection issues)
  ws.on('unexpected-response', (request: any, response: any) => {
    console.error(`❌ Unexpected response for user ${uid}:`, response.statusCode);
    setImmediate(() => handleUserDisconnection(uid, `Unexpected response: ${response.statusCode}`));
  });
};

/**
 * Check if a client is still valid and not in disconnection process
 */
const isClientValid = (uid: string): boolean => {
  const playerData = clients.get(uid);
  const state = connectionStates.get(uid);
  
  return (
    playerData !== undefined && 
    playerData.ws.readyState === WebSocket.OPEN &&
    !state?.isProcessingDisconnection &&
    !disconnectionInProgress.has(uid)
  );
};

/**
 * Enhanced client validity check with socket state verification
 */
const isConnectionHealthy = (uid: string, ws: ExtendedWebSocket): boolean => {
  const state = connectionStates.get(uid);
  const health = connectionHealth.get(uid);
  
  // Check if already processing disconnection
  if (state?.isProcessingDisconnection || disconnectionInProgress.has(uid)) {
    console.log(`⚠️ Skipping health check for ${uid} - already processing disconnection`);
    return false;
  }

  // CRITICAL: Check socket state first
  if (ws.readyState !== WebSocket.OPEN) {
    console.log(`⚠️ Socket not open for ${uid} - state: ${ws.readyState}`);
    // Immediately handle disconnection if socket is closed
    if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      setImmediate(() => handleUserDisconnection(uid, `Socket state ${ws.readyState}`));
    }
    return false;
  }

  // Check if client data still exists
  if (!clients.has(uid)) {
    console.log(`⚠️ Client data missing for ${uid}`);
    return false;
  }

  // Check if too much time has passed since last valid pong
  const timeSinceLastPong = Date.now() - (health?.lastPongReceived || 0);
  if (timeSinceLastPong > 30000) { // 30 seconds threshold
    console.log(`⚠️ No pong from ${uid} for ${timeSinceLastPong}ms`);
    return false;
  }

  return true;
};

/**
 * Update connection health with improved validation
 */
const updateConnectionHealth = (uid: string, responseTime: number): void => {
  const health = connectionHealth.get(uid);
  const state = connectionStates.get(uid);
  
  if (!health || !state) {
    console.log(`⚠️ Missing health/state data for user ${uid} - reinitializing`);
    initializeConnectionTracking(uid);
    return;
  }

  // Don't update if processing disconnection
  if (state.isProcessingDisconnection || disconnectionInProgress.has(uid)) {
    console.log(`⚠️ Ignoring health update for ${uid} - processing disconnection`);
    return;
  }

  // Reset consecutive missed pongs on successful response
  health.consecutiveMissedPongs = 0;
  health.lastPongReceived = Date.now();
  state.lastValidPong = Date.now();
  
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
  connectionStates.set(uid, state);
};

/**
 * Handle missed pong with improved state management
 */
const handleMissedPong = (uid: string): boolean => {
  const health = connectionHealth.get(uid);
  const state = connectionStates.get(uid);
  
  if (!health || !state) {
    initializeConnectionTracking(uid);
    return false;
  }

  // Don't process if already handling disconnection
  if (state.isProcessingDisconnection || disconnectionInProgress.has(uid)) {
    return false;
  }

  health.consecutiveMissedPongs++;
  
  const timeSinceLastPong = Date.now() - health.lastPongReceived;
  
  console.warn(`⚠️ Missed pong ${health.consecutiveMissedPongs}/${MAX_CONSECUTIVE_MISSED_PONGS} from user ${uid} (${timeSinceLastPong}ms since last pong)`);
  
  // For poor connections, be more lenient
  const effectiveMaxMissed = health.isPoorConnection ? MAX_CONSECUTIVE_MISSED_PONGS + 2 : MAX_CONSECUTIVE_MISSED_PONGS;
  
  if (health.consecutiveMissedPongs >= effectiveMaxMissed) {
    console.error(`❌ Connection dead for user ${uid} (missed ${health.consecutiveMissedPongs} consecutive pongs)`);
    state.disconnectionReason = `Missed ${health.consecutiveMissedPongs} consecutive pongs`;
    return true; // Mark as dead
  }
  
  return false; // Keep alive but flag as concerning
};

/**
 * Enhanced ping sending with better error handling
 */
const sendPingToClient = (uid: string, ws: ExtendedWebSocket, health: ConnectionHealth): boolean => {
  const pingTimestamp = Date.now();
  
  try {
    // Double check socket is still open before sending
    if (ws.readyState !== WebSocket.OPEN) {
      console.log(`⚠️ Cannot ping ${uid} - socket state: ${ws.readyState}`);
      return false;
    }

    ws.send(JSON.stringify({
      type: 'PING',
      timestamp: pingTimestamp,
      connectionQuality: health.isPoorConnection ? 'poor' : 'good',
      adaptiveTimeout: health.adaptiveTimeout
    }));

    ws.lastPingTimestamp = pingTimestamp;
    console.log(`🏓 Sent ping to ${uid} (timeout: ${health.adaptiveTimeout}ms)`);
    return true;

  } catch (error) {
    console.error(`❌ Failed to send ping to user ${uid}:`, error);
    // Schedule disconnection handling on next tick to avoid blocking
    setImmediate(() => handleUserDisconnection(uid, `Ping failed: ${error.message}`));
    return false;
  }
};

/**
 * Safely terminate a WebSocket connection
 */
const terminateWebSocket = (ws: ExtendedWebSocket, uid: string, reason?: string): void => {
  const state = connectionStates.get(uid);
  
  // Mark as processing disconnection to prevent race conditions
  if (state) {
    state.isProcessingDisconnection = true;
    if (reason) state.disconnectionReason = reason;
    connectionStates.set(uid, state);
  }

  try {
    // Clear any pending pong timeout
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }

    // Mark as not alive to prevent further processing
    ws.isAlive = false;

    // Force terminate the connection if it's still open
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      console.log(`🔌 Terminating WebSocket for user ${uid} (state: ${ws.readyState}) - Reason: ${reason || 'Unknown'}`);
      // ws.terminate();
    }
  } catch (error) {
    console.error(`❌ Error terminating WebSocket for user ${uid}:`, error);
  }
};

/**
 * Handle new connection with improved cleanup and event listeners
 */
export const handleNewConnection = (uid: string, newWs: ExtendedWebSocket): void => {
  const existingPlayerData = clients.get(uid);
  
  if (existingPlayerData) {
    const existingWs = existingPlayerData.ws as ExtendedWebSocket;
    console.log(`🔄 Multiple connections detected for user ${uid}. Terminating old connection.`);
    terminateWebSocket(existingWs, uid, 'New connection replacing old one');
  }
  
  // Clean up old tracking data
  connectionHealth.delete(uid);
  connectionStates.delete(uid);
  disconnectionInProgress.delete(uid);
  
  // Initialize fresh tracking for the new connection
  initializeConnectionTracking(uid);
  
  // CRITICAL: Set up WebSocket event listeners
  setupWebSocketEventListeners(uid, newWs);
  
  console.log(`✅ Registered new connection for user ${uid}`);
};

/**
 * Enhanced heartbeat system with better race condition handling
 */
export const startHeartbeatCleanup = () => {
  console.log('🫀 Starting enhanced heartbeat cleanup system...');

  // Ping interval with improved validation
  const pingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      if (playerData?.uid.match('ai_bot_')) return;
      
      const ws = playerData.ws as ExtendedWebSocket;
      
      // Skip if not healthy or already processing disconnection
      if (!isConnectionHealthy(uid, ws)) return;
      
      const health = connectionHealth.get(uid);
      if (!health) {
        initializeConnectionTracking(uid);
        return;
      }
      
      // Clear any existing pong timeout
      if (ws.pongTimeout) {
        clearTimeout(ws.pongTimeout);
      }

      // Send ping with error handling
      if (!sendPingToClient(uid, ws, health)) {
        return; // Error already handled in sendPingToClient
      }

      // Set adaptive timeout
      ws.pongTimeout = setTimeout(() => {
        // Double-check client is still valid and not processing disconnection
        if (!isConnectionHealthy(uid, ws)) return;
        
        const isDead = handleMissedPong(uid);
        if (isDead) {
          ws.isAlive = false;
        }
      }, health.adaptiveTimeout);
    });
  }, PING_INTERVAL);

  // Main heartbeat cleanup with improved detection
  const heartbeatInterval = setInterval(() => {
    const currentTime = Date.now();
    const clientsToCleanup: Array<{uid: string, reason: string}> = [];

    clients.forEach((playerData, uid) => {
      // Skip AI bots
      if (uid.match(/ai_bot/)) return;
      
      const ws = playerData.ws as ExtendedWebSocket;
      const health = connectionHealth.get(uid);
      const state = connectionStates.get(uid);

      // Skip if already processing disconnection
      if (state?.isProcessingDisconnection || disconnectionInProgress.has(uid)) {
        return;
      }

      let disconnectReason = '';

      // PRIORITY 1: Check socket state first
      if (ws.readyState === WebSocket.CLOSED) {
        disconnectReason = 'Socket already closed';
      } else if (ws.readyState === WebSocket.CLOSING) {
        disconnectReason = 'Socket closing';
      }
      // PRIORITY 2: Check if connection is marked as dead
      else if (ws.isAlive === false) {
        disconnectReason = state?.disconnectionReason || 'Connection marked as dead';
      }
      // PRIORITY 3: Check for timeout (only if socket is still open)
      else if (health && ws.readyState === WebSocket.OPEN) {
        const timeSinceLastPong = currentTime - health.lastPongReceived;
        const timeoutThreshold = health.adaptiveTimeout * 4; // 4x the normal timeout
        
        if (timeSinceLastPong > timeoutThreshold) {
          disconnectReason = `No response for ${timeSinceLastPong}ms (threshold: ${timeoutThreshold}ms)`;
        }
      }

      if (disconnectReason) {
        clientsToCleanup.push({uid, reason: disconnectReason});
        return;
      }

      // Reset isAlive flag for next check (only for open sockets)
      if (ws.readyState === WebSocket.OPEN && ws.isAlive === undefined) {
        ws.isAlive = true;
      }
    });

    // Process cleanup
    clientsToCleanup.forEach(({uid, reason}) => {
      console.log(`🧹 Cleaning up user ${uid} - Reason: ${reason}`);
      handleUserDisconnection(uid, reason);
    });
  }, HEARTBEAT_INTERVAL);

  // Cleanup on process termination
  const cleanup = () => {
    clearInterval(pingInterval);
    clearInterval(heartbeatInterval);
    
    clients.forEach((playerData, uid) => {
      const ws = playerData.ws as ExtendedWebSocket;
      terminateWebSocket(ws, uid, 'Server shutdown');
    });
    
    connectionHealth.clear();
    connectionStates.clear();
    disconnectionInProgress.clear();
  };

  // process.on('SIGTERM', cleanup);
  // process.on('SIGINT', cleanup);
};

/**
 * Enhanced PONG response handler with race condition prevention
 */
export const handlePongResponse = (uid: string, originalTimestamp?: number) => {
  // Validate that this client is still active and not processing disconnection
  const state = connectionStates.get(uid);
  if (state?.isProcessingDisconnection || disconnectionInProgress.has(uid)) {
    console.log(`⚠️ Ignoring pong from user ${uid} - already processing disconnection`);
    return;
  }

  if (!isClientValid(uid)) {
    console.log(`⚠️ Ignoring pong from disconnected user ${uid}`);
    return;
  }
  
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
  
  // Calculate response time
  let responseTime = 0;
  if (originalTimestamp || ws.lastPingTimestamp) {
    responseTime = pongTimestamp - (originalTimestamp || ws.lastPingTimestamp || pongTimestamp);
    updateConnectionHealth(uid, responseTime);
  }
  
  const health = connectionHealth.get(uid);
  const connectionStatus = health?.isPoorConnection ? '📶 poor' : '📶 good';
  
  console.log(`💓 Pong from ${uid} (${responseTime}ms) - ${connectionStatus}`);
};

/**
 * Enhanced user disconnection handler with deduplication
 */
export const handleUserDisconnection = (uid: string, reason?: string) => {
  // Prevent duplicate disconnection handling
  if (disconnectionInProgress.has(uid)) {
    console.log(`⚠️ Disconnection already in progress for user ${uid}`);
    return;
  }

  const playerData = clients.get(uid);
  if (!playerData || uid.match(/ai_bot/)) return;

  // Mark disconnection as in progress
  disconnectionInProgress.add(uid);

  const ws = playerData.ws as ExtendedWebSocket;
  const state = connectionStates.get(uid);
  
  const health = connectionHealth.get(uid);
  const connectionType = health?.isPoorConnection ? 'poor connection' : 'stable connection';
  
  console.log(`🔌 User ${uid} disconnecting (${connectionType}). Socket state: ${ws.readyState}. Reason: ${reason || 'Unknown'}`);

  // Mark state as processing and terminate connection
  if (state) {
    state.isProcessingDisconnection = true;
    if (reason) state.disconnectionReason = reason;
    connectionStates.set(uid, state);
  }

  terminateWebSocket(ws, uid, reason);

  const gameId = playerGameMap.get(uid);
  const isInGame = !!gameId;
  const gameState = gameId ? gameStates.get(gameId) : null;

  // Remove from active clients
  clients.delete(uid);

  // Handle disconnection scenarios
  if (isInGame && gameState) {
    const adjustedGracePeriod = health?.isPoorConnection ? 
      Math.round(IN_GAME_GRACE_PERIOD * 1.5) : 
      IN_GAME_GRACE_PERIOD;
    
    handleInGameDisconnection(uid, gameId, gameState, adjustedGracePeriod);
  } else {
    handleRegularDisconnection(uid);
  }

  // Clean up tracking data
  connectionHealth.delete(uid);
  connectionStates.delete(uid);
  
  // Remove from disconnection tracking after a delay
  setTimeout(() => {
    disconnectionInProgress.delete(uid);
  }, 1000);

  broadcastOnlineUsers();
};

/**
 * Handle in-game disconnection with enhanced timeout management
 */
const handleInGameDisconnection = (uid: string, gameId: string, gameState: GameState, gracePeriod: number) => {
  console.log(`⏱️ Player ${uid} disconnected from game ${gameId}. Grace period: ${gracePeriod}ms`);

  const disconnectTime = Date.now();
  
  const disconnectionTimer = setTimeout(async () => {
    console.log(`⏰ Grace period expired for player ${uid} in game ${gameId}`);
    
    // Remove from disconnected users
    disconnectedUsers.delete(uid);
    
    // Remove player from game
    playerGameMap.delete(uid);
    
    const currentGameState = gameStates.get(gameId);
    if (!currentGameState) return;

    // Remove player from game state
    const updatedPlayers = currentGameState.players.filter(p => p.uid !== uid);
    
    if (updatedPlayers.length === 0) {
      // End game if no players left
      await endGame(gameId, 'All players disconnected');
    } else if (updatedPlayers.length === 1 && currentGameState.status === 'active') {
      // End game if only one player left in active game
      const winner = updatedPlayers[0];
      await endGame(gameId, 'Opponent disconnected', winner.uid);
    } else {
      // Update game state with remaining players
      currentGameState.players = updatedPlayers;
      gameStates.set(gameId, currentGameState);
    }

    // Send timeout notification
    try {
      await sendGameLostTimeoutNotification(uid, gameId);
    } catch (error) {
      console.error('Failed to send timeout notification:', error);
    }
    
  }, gracePeriod);

  // Store disconnection info for potential reconnection
  const disconnectedInfo: DisconnectedUserInfo = {
    gameId,
    disconnectTime,
    timer: disconnectionTimer,
    isInGame: true,
  };

  disconnectedUsers.set(uid, disconnectedInfo);
  console.log(`💾 Stored disconnection info for player ${uid} with ${gracePeriod}ms grace period`);
};

/**
 * Handle regular disconnection (non-game)
 */
const handleRegularDisconnection = (uid: string) => {
  console.log(`👋 Regular disconnection for user ${uid}`);
  
  const disconnectTime = Date.now();
  
  const disconnectionTimer = setTimeout(() => {
    console.log(`⏰ Regular timeout expired for user ${uid}`);
    disconnectedUsers.delete(uid);
  }, REGULAR_USER_TIMEOUT);

  const disconnectedInfo: DisconnectedUserInfo = {
    disconnectTime,
    timer: disconnectionTimer,
    isInGame: false,
  };

  disconnectedUsers.set(uid, disconnectedInfo);
};

/**
 * Handle in-game reconnection
 */
const handleInGameReconnection = async (uid: string, gameId: string) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) {
    console.log(`⚠️ Game ${gameId} not found for reconnecting player ${uid}`);
    return;
  }

  // Check if player is still in the game
  const playerInGame = gameState.players.find(p => p.uid === uid);
  if (!playerInGame) {
    console.log(`⚠️ Player ${uid} not found in game ${gameId}`);
    return;
  }

  // Re-establish game mapping
  playerGameMap.set(uid, gameId);
  
  const playerData = clients.get(uid);
  if (playerData) {
    try {
      // Send current game state to reconnected player
      playerData.ws.send(JSON.stringify({
        type: 'GAME_STATE_SYNC',
        gameState,
        message: 'Reconnected to game'
      }));
      
      console.log(`✅ Player ${uid} reconnected to game ${gameId}`);
    } catch (error) {
      console.error(`❌ Failed to sync game state for reconnected player ${uid}:`, error);
    }
  }
};

/**
 * Handle reconnection with improved validation
 */
export const handleUserReconnection = async (uid: string, newWs: ExtendedWebSocket) => {
  const disconnectedInfo = disconnectedUsers.get(uid);
  if (!disconnectedInfo) return false;

  const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
  const maxGracePeriod = disconnectedInfo.isInGame
    ? IN_GAME_GRACE_PERIOD * 1.5 // Extended for in-game
    : REGULAR_USER_TIMEOUT;

  if (timeSinceDisconnect <= maxGracePeriod) {
    clearTimeout(disconnectedInfo.timer);
    disconnectedUsers.delete(uid);

    handleNewConnection(uid, newWs);

    if (disconnectedInfo.isInGame && disconnectedInfo.gameId) {
      await handleInGameReconnection(uid, disconnectedInfo.gameId);
    }

    console.log(`✅ Player ${uid} reconnected within grace period (${timeSinceDisconnect}ms)`);
    return true;
  }

  console.log(`❌ Player ${uid} reconnection failed - grace period expired (${timeSinceDisconnect}ms > ${maxGracePeriod}ms)`);
  return false;
};