// websocket/heartbeatCleanup.ts - Immediate disconnection on first pong timeout

import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { 
  broadcastToGame, 
  startTimeout,
  setDisconnectionTimeout,
  clearDisconnectionTimeout,
  clearAllGameTimeouts
} from './wsUtil';

// Configuration
const PING_INTERVAL = 1000; // 1 second
const PONG_TIMEOUT = 2000; // 2 seconds to respond to ping
const MAX_FAILED_ATTEMPTS = 1; // Disconnect after 1 failed attempt (immediate)
const DISCONNECTION_MOVE_TIMEOUT = 35000; // Time to reconnect in games

// Track failed ping attempts per user (now only 0 or 1)
const failedPingAttempts = new Map<string, number>();
const disconnectionInProgress = new Set<string>();
const activeDisconnectionTimeouts = new Set<string>();

let pingInterval: NodeJS.Timeout | null = null;

/**
 * Start the reliable heartbeat system
 */
export const startHeartbeatCleanup = (): void => {
  console.log('Starting immediate disconnection heartbeat system...');

  pingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      // Skip AI bots
      if (uid.match(/ai_bot/)) return;
      
      // Skip if currently processing disconnection
      if (disconnectionInProgress.has(uid)) return;

      const ws = playerData.ws as ExtendedWebSocket;

      // Skip if socket is not open
      if (ws.readyState !== WebSocket.OPEN) return;

      // Skip if already waiting for pong response
      if (ws.pongTimeout) return;

      sendPingWithTimeout(uid, ws);
    });
  }, PING_INTERVAL);
};

/**
 * Send ping and set pong timeout
 */
const sendPingWithTimeout = (uid: string, ws: ExtendedWebSocket): void => {
  try {
    // Send ping
    ws.send(JSON.stringify({ type: 'PING' }));
    
    // Set pong timeout
    ws.pongTimeout = setTimeout(() => {
      handlePongTimeout(uid, ws);
    }, PONG_TIMEOUT);

    // console.log(`Ping sent to ${uid}, waiting for pong...`);
  } catch (error) {
    console.error(`Failed to send ping to ${uid}:`, error);
    handlePongTimeout(uid, ws);
  }
};

/**
 * Handle pong timeout (no response received) - IMMEDIATE DISCONNECTION
 */
const handlePongTimeout = (uid: string, ws: ExtendedWebSocket): void => {
  // Clear the timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // Check if already processing disconnection to prevent duplicates
  if (disconnectionInProgress.has(uid) || activeDisconnectionTimeouts.has(uid)) {
    console.log(`Pong timeout for ${uid} - already processing disconnection, skipping`);
    return;
  }

  // Set failed attempt to 1 (immediate disconnection)
  failedPingAttempts.set(uid, 1);

  console.log(`Pong timeout for ${uid} - initiating immediate disconnection`);
  
  // Immediate disconnection on first failed attempt
  handleUserDisconnection(uid, 'Pong timeout - immediate disconnection');
};

/**
 * Handle pong response - ALWAYS reset failed attempts
 */
export const handlePongResponse = (uid: string): void => {
  const playerData = clients.get(uid);
  if (!playerData) return;

  const ws = playerData.ws as ExtendedWebSocket;
  
  // Clear pong timeout if exists
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // CRITICAL: Always reset failed attempts to 0 when pong is received
  // This ensures we don't accumulate stale failed attempts
  failedPingAttempts.set(uid, 0);
  ws.isAlive = true;

  // console.log(`Pong received from ${uid} - connection confirmed`);

  // Handle reconnection if user was disconnected
  if (activeDisconnectionTimeouts.has(uid)) {
    // console.log(`${uid} reconnected via pong response`);
    handleUserReconnection(uid, ws);
  }
};

/**
 * Stop the heartbeat system
 */
export const stopHeartbeatCleanup = (): void => {
  if (pingInterval) {
    clearInterval(pingInterval);
    pingInterval = null;
  }

  // Clear all pending pong timeouts
  clients.forEach((playerData, uid) => {
    const ws = playerData.ws as ExtendedWebSocket;
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }
  });
  
  console.log('Immediate disconnection heartbeat system stopped');
};

/**
 * Handle new connection
 */
export const handleNewConnection = (uid: string, newWs: ExtendedWebSocket): void => {
  // Reset failed attempts
  failedPingAttempts.set(uid, 0);
  disconnectionInProgress.delete(uid);
  
  // Clear any existing pong timeout
  if (newWs.pongTimeout) {
    clearTimeout(newWs.pongTimeout);
    newWs.pongTimeout = undefined;
  }
  
  newWs.isAlive = true;
  console.log(`New connection established for ${uid}`);
};

/**
 * Handle user disconnection
 */
export const handleUserDisconnection = (uid: string, reason?: string): void => {
  // Prevent duplicate processing
  if (disconnectionInProgress.has(uid) || activeDisconnectionTimeouts.has(uid)) {
    console.log(`Disconnection already in progress for ${uid}, skipping duplicate`);
    return;
  }

  const playerData = clients.get(uid);
  if (!playerData || uid.match(/ai_bot/)) return;

  disconnectionInProgress.add(uid);
  
  console.log(`User disconnection: ${uid} - Reason: ${reason}`);

  const ws = playerData.ws as ExtendedWebSocket;
  const gameId = playerGameMap.get(uid);

  // Clean up WebSocket timeouts
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }
  
  ws.isAlive = false;

  // Handle based on whether user is in game
  if (gameId) {
    const gameState = gameStates.get(gameId);
    if (gameState) {
      handleInGameDisconnection(uid, gameId, gameState);
    }
  } else {
    handleRegularDisconnection(uid);
  }

  // Reset failed attempts but keep tracking for potential reconnection
  failedPingAttempts.set(uid, 0);
  
  setTimeout(() => {
    disconnectionInProgress.delete(uid);
  }, 1000);

  broadcastOnlineUsers();
};

/**
 * Handle in-game disconnection
 */
const handleInGameDisconnection = (uid: string, gameId: string, gameState: GameState): void => {
  console.log(`In-game disconnect: ${uid} from game ${gameId}`);

  // Add to active disconnection timeouts ONLY here, after we confirm it's a game disconnection
  activeDisconnectionTimeouts.add(uid);

  // Update player status
  if (gameState.players[uid]) {
    gameState.players[uid].status = 'DISCONNECTED';
    gameState.players[uid].disconectedAt = Date.now();
    gameState.players[uid].reconnectionGraceEndsIn = Date.now() + DISCONNECTION_MOVE_TIMEOUT;
    gameStates.set(gameId, gameState);
  }

  // Check if disconnection timeout already exists to prevent duplicates
  const existingDisconnectedUser = disconnectedUsers.get(uid);
  if (existingDisconnectedUser && existingDisconnectedUser.isInGame) {
    console.log(`Disconnection timeout already exists for ${uid}, skipping duplicate`);
    return;
  }

  console.log(`Disconnection timeout set for ${uid} in game ${gameId} - 35s`);

  // Set disconnection timeout
  const timeoutHandler = async () => {
    console.log(`Disconnection timeout expired for ${uid} in game ${gameId}`);
    
    activeDisconnectionTimeouts.delete(uid);
    failedPingAttempts.delete(uid);

    const currentGameState = gameStates.get(gameId);
    if (!currentGameState) return;

    // Find opponent and end game
    const allPlayerIds = Object.keys(currentGameState.players);
    const opponentId = allPlayerIds.find(playerId => playerId !== uid);

    if (opponentId && currentGameState.players[uid]) {
      const disconnectedPlayerStake = currentGameState.stake;

      await sendGameLostTimeoutNotification({
        uid,
        stake: disconnectedPlayerStake,
      });

      console.log('========end GAME RUN');
      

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

    disconnectedUsers.delete(uid);
    playerGameMap.delete(uid);
  };

  const disconnectionTimeout = setDisconnectionTimeout(
    gameId, 
    uid, 
    DISCONNECTION_MOVE_TIMEOUT, 
    timeoutHandler
  );

  disconnectedUsers.set(uid, {
    gameId,
    disconnectTime: Date.now(),
    timer: disconnectionTimeout,
    isInGame: true,
  });

  // Broadcast to game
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
};

/**
 * Handle regular user disconnection
 */
const handleRegularDisconnection = (uid: string): void => {
  const REGULAR_CLEANUP_TIMEOUT = 10000; // 10 seconds
  
  const disconnectionTimer = setTimeout(() => {
    console.log(`Cleaning up regular user: ${uid}`);
    disconnectedUsers.delete(uid);
    activeDisconnectionTimeouts.delete(uid);
    failedPingAttempts.delete(uid);
  }, REGULAR_CLEANUP_TIMEOUT);

  disconnectedUsers.set(uid, {
    disconnectTime: Date.now(),
    timer: disconnectionTimer,
    isInGame: false,
  });
};

/**
 * Handle user reconnection
 */
export const handleUserReconnection = async (uid: string, newWs: ExtendedWebSocket): Promise<boolean> => {
  const disconnectedInfo = disconnectedUsers.get(uid);
  if (!disconnectedInfo) return false;

  const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
  const maxReconnectTime = disconnectedInfo.isInGame ? DISCONNECTION_MOVE_TIMEOUT : 10000;

  if (timeSinceDisconnect <= maxReconnectTime) {
    // Clear disconnection timer
    if (disconnectedInfo.timer) {
      clearTimeout(disconnectedInfo.timer);
      disconnectedUsers.delete(uid);
    }
    
    // Remove from tracking
    activeDisconnectionTimeouts.delete(uid);
    
    // Reset connection
    handleNewConnection(uid, newWs);

    // Handle game reconnection
    if (disconnectedInfo.isInGame && disconnectedInfo.gameId) {
      await handleInGameReconnection(uid, disconnectedInfo.gameId);
    }

    console.log(`${uid} successfully reconnected after ${timeSinceDisconnect}ms`);
    return true;
  }

  console.log(`${uid} reconnection failed - timeout expired`);
  return false;
};

/**
 * Handle in-game reconnection
 */
const handleInGameReconnection = async (uid: string, gameId: string): Promise<void> => {
  const gameState = gameStates.get(gameId);
  if (!gameState || !gameState.players[uid]) return;

  console.log(`Processing game reconnection for ${uid} in game ${gameId}`);

  // Update player status
  gameState.players[uid].status = 'PLAYING';
  delete gameState.players[uid].disconectedAt;
  delete gameState.players[uid].reconnectionGraceEndsIn;

  // 🧹 Clear old timeouts
  clearDisconnectionTimeout(gameId);
  clearAllGameTimeouts(gameId);  // <--- ADD THIS LINE

  // Restart game timeout logic
  gameState.status = 'PLAYING';
  gameStates.set(gameId, gameState);
  startTimeout(gameId);

  // Re-establish mapping
  playerGameMap.set(uid, gameId);

  // Broadcast reconnection
  const { moveTimeout, waitTimeout, ...cleanGameState } = gameState;
  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_RECONNECTED',
      data: { gameState: cleanGameState }
    }
  });

  console.log(`${uid} successfully reconnected to game ${gameId}`);
};