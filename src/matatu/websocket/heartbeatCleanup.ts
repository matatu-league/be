// @ts-nocheck
import { WebSocket } from 'ws';
import { Model } from 'mongoose'; // ✅ Import Model
import { clients, gameStates } from './state';
import { ExtendedWebSocket } from './types';
import {
  handleDisconnect,
  broadcastToGame,
  startTimeout,
} from './wsUtil';
import { cleanupOldGames } from '@common/models/GameSession';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';

// ✅ OPTIMIZED CONSTANTS FOR MOBILE STABILITY
// We use a slightly longer interval and a much longer timeout to allow
// for mobile network jitter (packet loss/retries) without killing the connection too fast.
const PING_INTERVAL = 3000;           // Send PING every 3s (Up from 2s)
const PONG_TIMEOUT = 5000;            // Wait 5s for PONG (Up from 3s) - allows overlap
const MAX_PING_FAILURES = 3;          // Disconnect after 3 failures (~15s total silence)
const RECONNECT_GRACE_PERIOD = 30000; // 30s to reconnect

let pingInterval: NodeJS.Timeout | null = null;

// Track all active timeouts for cleanup
const activeTimeouts = new Map<string, NodeJS.Timeout>();

/**
 * Verify if a player is actually connected by checking WebSocket state
 */
const isPlayerActuallyConnected = (_id: string): boolean => {
  const client = clients.get(_id);
  
  if (!client || !client.ws) return false;
  
  const ws = client.ws as ExtendedWebSocket;
  
  // Check multiple connection indicators
  return (
    ws.readyState === WebSocket.OPEN &&
    !ws.awaitingPong && // Not waiting for pong response
    (ws.pingFailures || 0) < MAX_PING_FAILURES && // Haven't failed multiple pings
    ws.isAlive !== false // Not marked as dead
  );
};

/**
 * Get accurate game state with real-time connection status verification
 * This ensures opponents see the correct connection status
 */
const getAccurateGameState = (gameId: string): any => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return null;

  // Create a deep copy to avoid mutating the original
  const accurateGameState = JSON.parse(JSON.stringify(gameState));

  // Verify and update each player's actual connection status
  Object.keys(accurateGameState.players).forEach(playerId => {
    const player = accurateGameState.players[playerId];
    
    // Skip AI players
    if (player.isAI) return;

    // Check actual connection status
    const isConnected = isPlayerActuallyConnected(playerId);
    
    // Update status to reflect reality
    if (!isConnected && player.status === 'PLAYING') {
      // Player claims to be playing but isn't actually connected
      player.status = 'DISCONNECTED';
      if (!player.disconnectedAt) {
        player.disconnectedAt = Date.now();
      }
    } else if (isConnected && player.status === 'DISCONNECTED') {
      // Player is connected but marked as disconnected (race condition)
      player.status = 'PLAYING';
      player.disconnectedAt = undefined;
    }
  });

  // Remove timeout references
  const { waitTimeout, disconnectTimeout, currentTimeoutId, ...cleanGameState } = accurateGameState;
  
  return cleanGameState;
};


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
      // This logic combined with PONG_TIMEOUT prevents overlapping pings
      if (ws.awaitingPong) {
        return;
      }

      try {
        ws.awaitingPong = true;
        ws.lastPingSent = now;

        ws.send(JSON.stringify({ type: 'PING' }));

        const timeoutId = setTimeout(() => {
          // If we are here, PONG was not received in time
          if (!ws.awaitingPong) return;

          ws.awaitingPong = false;
          ws.pongTimeout = undefined;

          ws.pingFailures = (ws.pingFailures || 0) + 1;

          if (ws.pingFailures >= MAX_PING_FAILURES) {
            console.log(`[HEARTBEAT] 💔 Disconnecting ${_id} after ${ws.pingFailures} failed pings.`);
            cleanupConnectionTimeouts(_id);

            try {
              handleDisconnect(ws);
            } catch (error) {
              console.error(
                `Error during disconnect handling for ${_id}:`,
                error,
              );
            }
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
    // ✅ CRITICAL: Only update status if player was actually disconnected
    const wasDisconnected = player.status === 'DISCONNECTED';
    
    player.status = 'PLAYING';
    // ✅ CRITICAL: Clear disconnectedAt on successful reconnection
    // This ensures proper dual disconnect handling (first disconnect timestamp wins)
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

    // ✅ FIX: Get accurate game state with verified opponent connection status
    const accurateGameState = getAccurateGameState(gameId);

    console.log(`[RECONNECT] ✅ ${_id} successfully reconnected to game ${gameId} (was disconnected: ${wasDisconnected})`);

    // ✅ FIX: Only broadcast reconnection if player was actually disconnected
    // This prevents false "reconnected" messages when a player was never offline
    if (wasDisconnected) {
      broadcastToGame({
        gameId,
        message: {
          type: 'PLAYER_RECONNECTED',
          data: {
            gameState: accurateGameState, // Send verified game state
            reconnectedPlayer: _id,
          },
        },
      });
    } else {
      // Player wasn't disconnected, just sync game state
      const playerClient = clients.get(_id);
      if (playerClient && playerClient.ws) {
        playerClient.ws.send(JSON.stringify({
          type: 'GAME_STATE_SYNC',
          data: {
            gameState: accurateGameState, // Send verified game state
          },
        }));
      }
    }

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
};
