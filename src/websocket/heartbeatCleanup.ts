// websocket/heartbeatCleanup.ts
import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { log } from 'console';

// Constants
// const HEARTBEAT_INTERVAL = 30000; // 30 seconds - how often to check for dead connections
// const REGULAR_USER_TIMEOUT = 20000; // 10 seconds for regular disconnection
// const IN_GAME_GRACE_PERIOD = 30000; // 30 seconds grace period for players in games
// const PING_INTERVAL = 25000; // 25 seconds - how often to ping clients
// const PONG_TIMEOUT = 10000; // 10 seconds - timeout for pong response

const HEARTBEAT_INTERVAL = 5000; // 5 seconds - check connections frequently
const REGULAR_USER_TIMEOUT = 10000; // 10 seconds for regular disconnection  
const IN_GAME_GRACE_PERIOD = 8000; // 8 seconds grace period - gives time to reconnect but not too long
const PING_INTERVAL = 4000; // 4 seconds - ping frequently during short games
const PONG_TIMEOUT = 3000; // 3 seconds - quick timeout for responsiveness

interface DisconnectedUserInfo {
  gameId?: string;
  disconnectTime: number;
  timer: NodeJS.Timeout;
  isInGame: boolean;
}

/**
 * Enhanced heartbeat cleanup that handles different timeout scenarios
 */
export const startHeartbeatCleanup = () => {
  console.log('🫀 Starting enhanced heartbeat cleanup system...');

  // Set up custom ping interval to keep connections alive
  const pingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      if (playerData?.uid.match('ai_bot_')) return;
      
      const ws = playerData.ws as ExtendedWebSocket;
      if (ws.readyState === WebSocket.OPEN) {
        // Clear any existing pong timeout for this client
        if (ws.pongTimeout) {
          clearTimeout(ws.pongTimeout);
        }

        // Send custom PING message
        try {
          ws.send(JSON.stringify({
            type: 'PING',
            timestamp: Date.now()
          }));

          // Set timeout for PONG response
          ws.pongTimeout = setTimeout(() => {
            console.warn(`❌ Pong timeout for user ${uid} - marking as dead`);
            ws.isAlive = false;
          }, PONG_TIMEOUT);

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

      // Check if connection is dead or client failed to respond to ping
      if (ws.readyState !== WebSocket.OPEN || ws.isAlive === false) {
        clientsToCleanup.push(uid);
        return;
      }

      // Reset isAlive flag for next heartbeat check
      // Don't reset to false immediately, let ping/pong handle it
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
  process.on('SIGTERM', () => {
    clearInterval(pingInterval);
    clearInterval(heartbeatInterval);
    
    // Clear all pong timeouts
    clients.forEach((playerData, uid) => {
      const ws = playerData.ws as ExtendedWebSocket;
      if (ws.pongTimeout) {
        clearTimeout(ws.pongTimeout);
      }
    });
    
    process.exit(0);
  });

  process.on('SIGINT', () => {
    clearInterval(pingInterval);
    clearInterval(heartbeatInterval);
    
    // Clear all pong timeouts
    clients.forEach((playerData, uid) => {
      const ws = playerData.ws as ExtendedWebSocket;
      if (ws.pongTimeout) {
        clearTimeout(ws.pongTimeout);
      }
    });
    
    process.exit(0);
  });
};

/**
 * Handle PONG response from client
 * Call this when you receive a PONG message from the client
 */
export const handlePongResponse = (uid: string) => {
  const playerData = clients.get(uid);
  if (!playerData) return;

  const ws = playerData.ws as ExtendedWebSocket;
  
  // Clear the pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // Mark connection as alive
  ws.isAlive = true;
  
  console.log(`💓 Received pong from user ${uid} - connection healthy`);
};

/**
 * Handle user disconnection with different timeout strategies
 */
export const handleUserDisconnection = (uid: string) => {
  const playerData = clients.get(uid);
  if (!playerData || uid.match('ai_bot')) return;

  const ws = playerData.ws as ExtendedWebSocket;
  
  // Clear any pending pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  const gameId = playerGameMap.get(uid);
  const isInGame = !!gameId;
  const gameState = gameId ? gameStates.get(gameId) : null;

  console.log(`🔌 User ${uid} disconnected. In game: ${isInGame}`);

  // Remove from active clients immediately
  clients.delete(uid);

  // Handle different disconnection scenarios
  if (isInGame && gameState) {
    handleInGameDisconnection(uid, gameId, gameState);
  } else {
    handleRegularDisconnection(uid);
  }

  // Always broadcast updated online users
  broadcastOnlineUsers();
};

/**
 * Handle disconnection for players currently in a game
 */
const handleInGameDisconnection = (
  uid: string,
  gameId: string,
  gameState: any,
) => {
  const player = gameState.players[uid];
  if (!player) return;

  // Mark player as disconnected in game state
  player.status = 'DISCONNECTED';
  player.reconnectionGraceEndsIn = Date.now() + IN_GAME_GRACE_PERIOD;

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
  }, IN_GAME_GRACE_PERIOD);

  // Store disconnection info
  const disconnectedInfo: DisconnectedUserInfo = {
    gameId,
    disconnectTime: Date.now(),
    timer: graceTimer,
    isInGame: true,
  };

  disconnectedUsers.set(uid, disconnectedInfo);

  // Notify opponent about disconnection
  notifyOpponentOfDisconnection(gameState, uid);

  console.log(
    `⏰ Started ${
      IN_GAME_GRACE_PERIOD / 1000
    }s grace period for player ${uid} in game ${gameId}`,
  );
};

/**
 * Handle regular disconnection (not in game)
 */
const handleRegularDisconnection = (uid: string) => {
  // ✅ Skip cleanup if this is an AI bot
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
    const PLAY_TIMEOUT_DURATION = 35000; // Use fresh timeout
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
 * Notify opponent about player disconnection
 */
const notifyOpponentOfDisconnection = (
  gameState: GameState,
  disconnectedUid: string,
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
          reconnectionGraceEndsIn:
            gameState.players[disconnectedUid].reconnectionGraceEndsIn,
        },
      }),
    );

    console.log(
      `📢 Notified ${opponentId} about ${disconnectedUid}'s disconnection`,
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

  disconnectedUsers.clear();

  console.log('✅ Heartbeat cleanup system stopped');
};