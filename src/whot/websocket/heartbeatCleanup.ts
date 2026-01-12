// @ts-nocheck
import { WebSocket } from 'ws';
import { clients, gameStates } from './state';
import { ExtendedWebSocket } from './types';
import {
  handleDisconnect,
  broadcastToGame,
  startTimeout,
  clearTimeout as clearGameTimeout,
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

export const startHeartbeatCleanup = (): void => {
  console.log(
    `🚀 Starting heartbeat system (Interval: ${PING_INTERVAL}ms, Timeout: ${PONG_TIMEOUT}ms, Strike Limit: ${MAX_PING_FAILURES})...`,
  );

  // Initial cleanup of old games
  cleanupOldGames();

  // Stop existing interval if any
  if (pingInterval) {
    clearInterval(pingInterval);
  }

  pingInterval = setInterval(() => {
    const now = Date.now();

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

      // ⚡️ CRITICAL FIX: Check if we're already waiting for THIS specific ping
      // Use a flag instead of just checking timeout existence
      if (ws.awaitingPong) {
        // A ping is already in flight, don't send another
        return;
      }

      try {
        // Mark that we're waiting for a pong
        ws.awaitingPong = true;
        ws.lastPingSent = now;

        ws.send(JSON.stringify({ type: 'PING' }));

        // Set timeout to handle no pong response
        const timeoutId = setTimeout(() => {
          // Only process if still awaiting pong (prevents race condition)
          if (!ws.awaitingPong) return;

          ws.awaitingPong = false;
          ws.pongTimeout = undefined;

          // Increment failure counter
          ws.pingFailures = (ws.pingFailures || 0) + 1;

          const timeSinceLastPing = now - (ws.lastPingSent || now);

          if (ws.pingFailures >= MAX_PING_FAILURES) {
            console.log(
              `⏰ Max ping failures (${ws.pingFailures}) for user ${_id} after ${timeSinceLastPing}ms - forcing disconnect`,
            );

            // Clean up before disconnect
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

        // Store timeout reference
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

  // Calculate round-trip time for monitoring
  const rtt = ws.lastPingSent ? now - ws.lastPingSent : 0;
  if (rtt > 1000) {
    console.log(`⚠️ High latency detected for ${_id}: ${rtt}ms`);
  }

  // ⚡️ CRITICAL FIX: Clear flag BEFORE clearing timeout
  ws.awaitingPong = false;

  // Clear pending pong timeout
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  // Remove from tracked timeouts
  clearTrackedTimeout(_id);

  // ⚡️ RESET FAILURES ON SUCCESS
  ws.pingFailures = 0;
  ws.isAlive = true;
  ws.lastPongReceived = now;
};

export const handleReconnection = (_id: string, gameId: string): void => {
  console.log(`🔄 Reconnection attempt: ${_id} to game ${gameId}`);

  const gameState = gameStates.get(gameId);
  const playerData = clients.get(_id);

  // Validation checks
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

  // Check if reconnection is within grace period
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
    // Update player status in game state
    player.status = 'PLAYING';
    player.disconnectedAt = undefined;

    // Update game status only if all players are back
    const allPlayersConnected = Object.values(gameState.players).every(
      (p) => p.status === 'PLAYING',
    );

    if (allPlayersConnected) {
      gameState.status = 'PLAYING';
    }

    // Clean up any lingering connection timeouts
    cleanupConnectionTimeouts(_id);

    // Clear any disconnect grace period timeout
    if (gameState.disconnectTimeout) {
      clearGameTimeout(gameState.disconnectTimeout);
      gameState.disconnectTimeout = undefined;
    }

    // Restart turn timer if game was waiting
    if (gameState.status === 'PLAYING') {
      startTimeout(gameId);
    }

    // Prepare clean game state (remove internal properties)
    const { waitTimeout, disconnectTimeout, ...cleanGameState } = gameState;

    console.log(
      `✅ Player reconnected: ${_id} to game ${gameId} (Disconnected for ${
        player.disconnectedAt ? Date.now() - player.disconnectedAt : 0
      }ms)`,
    );

    // Notify all players in the game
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

    // Update online users list
    broadcastOnlineUsers();
  } catch (error) {
    console.error(`❌ Error during reconnection for ${_id}:`, error);
    // Don't disconnect on reconnection errors - let the heartbeat handle it
  }
};

/**
 * Stop heartbeat system and clean up all resources
 */
export const stopHeartbeatCleanup = (): void => {
  if (pingInterval) {
    clearInterval(pingInterval);
    pingInterval = null;
  }

  // Clear all tracked timeouts
  activeTimeouts.forEach((timeout) => clearTimeout(timeout));
  activeTimeouts.clear();

  console.log('🛑 Heartbeat system stopped');
};

// Export for external cleanup
export { cleanupConnectionTimeouts };
