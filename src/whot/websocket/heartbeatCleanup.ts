import { WebSocket } from 'ws';
import { Model } from 'mongoose'; // ✅ Import Model
import { clients, gameStates } from './state';
import { ExtendedWebSocket } from './types';
import {
  handleDisconnect,
  broadcastToGame,
  startTimeout,
  // ❌ REMOVED: clearTimeout as clearGameTimeout (Not exported by wsUtil)
} from './wsUtil';
import { cleanupOldGames } from '@common/models/GameSession';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';

const PING_INTERVAL = 3000; // Ping every 3 seconds
const PONG_TIMEOUT = 9000; // Allow 3 missed pings
const MAX_PING_FAILURES = 3; // Strike-based disconnect
const RECONNECT_GRACE_PERIOD = 30000; // 30s to reconnect

let pingInterval: NodeJS.Timeout | null = null;

// Track all active timeouts for cleanup
const activeTimeouts = new Map<string, NodeJS.Timeout>();

/**
 * Safely clear a timeout and remove from tracking
 */
const clearTrackedTimeout = (key: string): void => {
  const timeout = activeTimeouts.get(key);
  if (timeout) {
    clearTimeout(timeout);
    activeTimeouts.delete(key);
  }
};

/**
 * Clean up all websocket-related timeouts for a user
 */
export const cleanupConnectionTimeouts = (_id: string): void => {
  const playerData = clients.get(_id);
  if (!playerData) return;

  const ws = playerData.ws as ExtendedWebSocket;

  // Clear pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // Clear tracked timeout
  clearTrackedTimeout(_id);

  // Reset failure counter
  ws.pingFailures = 0;
};

// ✅ UPDATED: Accepts GameSessionModel
export const startHeartbeatCleanup = (GameSessionModel: Model<any>): void => {
  console.log(
    `🚀 Starting heartbeat system (Interval: ${PING_INTERVAL}ms, Timeout: ${PONG_TIMEOUT}ms, Strike Limit: ${MAX_PING_FAILURES})...`,
  );

  // Initial cleanup of old games (Pass Model)
  if (GameSessionModel) {
    cleanupOldGames(GameSessionModel).catch(err => console.error("Initial cleanup failed:", err));
  }

  // Stop existing interval if any
  if (pingInterval) {
    clearInterval(pingInterval);
  }

  pingInterval = setInterval(() => {
    const now = Date.now();

    // 1. Clean up old games in DB (Pass Model)
    if (GameSessionModel) {
      cleanupOldGames(GameSessionModel).catch((e) => console.error('Heartbeat DB cleanup error:', e));
    }

    // 2. Clean up dead sockets
    clients.forEach((playerData, _id) => {
      // Skip AI players
      if (playerData.isAI) return;

      const ws = playerData.ws as ExtendedWebSocket;

      // Skip if socket is not open
      if (ws.readyState !== WebSocket.OPEN) {
        // Clean up dead connections
        if (
          ws.readyState === WebSocket.CLOSED ||
          ws.readyState === WebSocket.CLOSING
        ) {
          cleanupConnectionTimeouts(_id);
        }
        return;
      }

      // Check if we're already waiting for THIS specific ping
      if (ws.awaitingPong) {
        return;
      }

      try {
        ws.awaitingPong = true;
        ws.lastPingSent = now;

        ws.send(JSON.stringify({ type: 'PING' }));

        const timeoutId = setTimeout(() => {
          if (!ws.awaitingPong) return;

          ws.awaitingPong = false;
          ws.pongTimeout = undefined;

          ws.pingFailures = (ws.pingFailures || 0) + 1;

          const timeSinceLastPing = now - (ws.lastPingSent || now);

          if (ws.pingFailures >= MAX_PING_FAILURES) {
            console.log(
              `⏰ Max ping failures (${ws.pingFailures}) for user ${_id} after ${timeSinceLastPing}ms - forcing disconnect`,
            );

            cleanupConnectionTimeouts(_id);

            try {
              handleDisconnect(ws);
            } catch (error) {
              console.error(
                `Error during disconnect handling for ${_id}:`,
                error,
              );
            }
          } else {
            console.log(
              `⚠️ Ping missed for user ${_id} (Strike ${ws.pingFailures}/${MAX_PING_FAILURES}) - Session maintained`,
            );
          }
        }, PONG_TIMEOUT);

        ws.pongTimeout = timeoutId;
        activeTimeouts.set(_id, timeoutId);
      } catch (error) {
        console.error(`❌ Error sending ping to ${_id}:`, error);
        cleanupConnectionTimeouts(_id);
        handleDisconnect(ws);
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
  const now = Date.now();

  const rtt = ws.lastPingSent ? now - ws.lastPingSent : 0;
  if (rtt > 1000) {
    console.log(`⚠️ High latency detected for ${_id}: ${rtt}ms`);
  }

  ws.awaitingPong = false;

  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  clearTrackedTimeout(_id);

  ws.pingFailures = 0;
  ws.isAlive = true;
  ws.lastPongReceived = now;
};

export const handleReconnection = (_id: string, gameId: string): void => {
  console.log(`🔄 Reconnection attempt: ${_id} to game ${gameId}`);

  const gameState = gameStates.get(gameId);
  const playerData = clients.get(_id);

  if (!gameState) {
    console.error(`❌ Cannot reconnect ${_id} - game ${gameId} not found`);
    return;
  }

  if (!gameState.players[_id]) {
    console.error(
      `❌ Cannot reconnect ${_id} - not a player in game ${gameId}`,
    );
    return;
  }

  if (gameState.gameOverState) {
    console.error(
      `❌ Cannot reconnect ${_id} - game ${gameId} is already over`,
    );
    return;
  }

  if (!playerData) {
    console.error(`❌ Cannot reconnect ${_id} - no client data found`);
    return;
  }

  const player = gameState.players[_id];

  if (player.disconnectedAt) {
    const disconnectDuration = Date.now() - player.disconnectedAt;
    if (disconnectDuration > RECONNECT_GRACE_PERIOD) {
      console.error(
        `❌ Cannot reconnect ${_id} - grace period expired (${disconnectDuration}ms)`,
      );
      return;
    }
  }

  try {
    player.status = 'PLAYING';
    player.disconnectedAt = undefined;

    const allPlayersConnected = Object.values(gameState.players).every(
      (p) => p.status === 'PLAYING',
    );

    if (allPlayersConnected) {
      gameState.status = 'PLAYING';
    }

    cleanupConnectionTimeouts(_id);

    if (gameState.disconnectTimeout) {
      // ✅ FIX: Use global clearTimeout instead of clearGameTimeout
      clearTimeout(gameState.disconnectTimeout);
      gameState.disconnectTimeout = undefined;
    }

    if (gameState.status === 'PLAYING') {
      startTimeout(gameId);
    }

    const { waitTimeout, disconnectTimeout, ...cleanGameState } = gameState;

    console.log(
      `✅ Player reconnected: ${_id} to game ${gameId} (Disconnected for ${
        player.disconnectedAt ? Date.now() - player.disconnectedAt : 0
      }ms)`,
    );

    broadcastToGame({
      gameId,
      message: {
        type: 'PLAYER_RECONNECTED',
        data: {
          gameState: cleanGameState,
          reconnectedPlayer: _id,
        },
      },
    });

    broadcastOnlineUsers();
  } catch (error) {
    console.error(`❌ Error during reconnection for ${_id}:`, error);
  }
};

export const stopHeartbeatCleanup = (): void => {
  if (pingInterval) {
    clearInterval(pingInterval);
    pingInterval = null;
  }
  activeTimeouts.forEach((timeout) => clearTimeout(timeout));
  activeTimeouts.clear();
  console.log('🛑 Heartbeat system stopped');
};

export { cleanupConnectionTimeouts };