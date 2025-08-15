import { clients, gameStates, playerGameMap } from '../state';
import { WebSocketMessageType } from '../../types/messageTypes';
import { ExtendedWebSocket, GameState } from '../types';
import { forfeitGame } from '../forfeitGame';
import { sendToClient } from '../wsUtil';
import { sendGameLostTimeoutNotification } from '../../firebase/notifications';
import { endGame } from './endGame';

// Constants
const DISCONNECT_TIMEOUT = 30000; // 30 seconds

// Store active disconnect timeouts to prevent multiple timeouts for same player
const activeDisconnectTimeouts = new Map<string, NodeJS.Timeout>();

// Helper function to pause move timeout
const pauseMoveTimeout = (game: GameState, disconnectedUid: string): void => {
  // Check if it's the disconnected player's turn
  if (game.currentTurn === disconnectedUid && game.moveTimeout) {
    console.log(
      `⏸️  Pausing move timeout for disconnected player ${disconnectedUid}`,
    );

    // Clear the existing timeout
    clearTimeout(game.moveTimeout);

    // Calculate remaining time
    const now = Date.now();
    const remainingTime = Math.max(0, (game.turnExpiresAt || 0) - now);

    // Store the remaining time for when player reconnects
    game.pausedMoveTimeRemaining = remainingTime;
    game.moveTimeout = undefined;

    console.log(`⏸️  Paused with ${remainingTime}ms remaining`);
  }
};

// Helper function to clean game state for client
const cleanGameStateForClient = (gameState: GameState) => {
  const { moveTimeout, waitTimeout, pausedMoveTimeRemaining, ...cleanState } =
    gameState;
  return cleanState;
};

const notifyOpponentOfDisconnection = (
  game: GameState,
  disconnectedUid: string,
): void => {
  const opponentId = Object.keys(game.players).find(
    (id) => id !== disconnectedUid,
  );

  if (!opponentId) {
    console.warn(
      `⚠️  No opponent found for disconnected player ${disconnectedUid}`,
    );
    return;
  }

  const opponent = clients.get(opponentId);

  if (!opponent) {
    console.warn(`⚠️  Opponent ${opponentId} not found in clients`);
    return;
  }

  if (opponent.ws.readyState === opponent.ws.OPEN) {
    const cleanGameState = cleanGameStateForClient(game);
    console.log(
      `📱 Notifying opponent ${opponentId} of disconnection for player ${disconnectedUid}`,
      cleanGameState.players,
    );

    sendToClient({
      ws: opponent.ws,
      message: {
        type: WebSocketMessageType.PLAYER_DISCONNECTED,
        data: {
          gameState: cleanGameState,
          disconnectedPlayerId: disconnectedUid,
        },
      },
    });
  } else {
    console.warn(`⚠️  Opponent ${opponentId} WebSocket is not open`);
  }
};

// Helper function to handle disconnect timeout
const handleDisconnectTimeout = (gameId: string, uid: string): void => {
  const timeout = setTimeout(async () => {
    try {
      // Remove the timeout from active timeouts
      activeDisconnectTimeouts.delete(uid);

      const currentGame = gameStates.get(gameId);
      const player = currentGame?.players[uid];

      // Additional validation: check if game still exists and player is still disconnected
      if (!currentGame) {
        console.log(
          `⏰ Game ${gameId} no longer exists, skipping timeout for player ${uid}`,
        );
        return;
      }

      if (!player) {
        console.log(
          `⏰ Player ${uid} no longer in game ${gameId}, skipping timeout`,
        );
        return;
      }

      if (
        player.status === 'DISCONNECTED' &&
        player.reconnectionGraceEndsIn &&
        Date.now() >= player.reconnectionGraceEndsIn
      ) {
        console.log(
          `⏰ Player ${uid} disconnect timeout reached, forfeiting game ${gameId}`,
        );
        // forfeitGame(gameId, uid);
        // Find the opponent ID from the game's players
        const opponentId = Object.keys(currentGame.players).find(
          (id) => id !== uid,
        );

        if (!opponentId) {
          console.warn(
            `⚠️  No opponent found for disconnected player ${uid} in game ${gameId}`,
          );
          return;
        }

        await sendGameLostTimeoutNotification({
          uid,
          stake: currentGame.stake.amount,
        });

        // End the game with the opponent as winner
        await endGame({
          gameId,
          winner: opponentId,
          loser: { stake: currentGame.stake, uid },
          reason: 'TIMEOUT',
        });
      } else {
        console.log(
          `⏰ Player ${uid} timeout reached but conditions not met - status: ${
            player.status
          }, grace period valid: ${
            player.reconnectionGraceEndsIn &&
            Date.now() >= player.reconnectionGraceEndsIn
          }`,
        );
      }
    } catch (error) {
      console.error(`❌ Error handling disconnect timeout for ${uid}:`, error);
    }
  }, DISCONNECT_TIMEOUT);

  // Store the timeout so we can clear it if player reconnects
  activeDisconnectTimeouts.set(uid, timeout);
};

// Function to clear disconnect timeout (useful for reconnection)
export const clearDisconnectTimeout = (uid: string): void => {
  const timeout = activeDisconnectTimeouts.get(uid);
  if (timeout) {
    clearTimeout(timeout);
    activeDisconnectTimeouts.delete(uid);
    console.log(`⏰ Cleared disconnect timeout for player ${uid}`);
  }
};

export function handlePlayerDisconnect(ws: ExtendedWebSocket): void {
  if (!ws?.uid) {
    console.warn(
      '⚠️  Attempted to handle disconnect for WebSocket without uid',
    );
    return;
  }

  const uid = ws.uid;
  console.log(`🔌 Player ${uid} disconnected`);

  try {
    // Remove client from active clients
    clients.delete(uid);

    // Clear any existing disconnect timeout for this player
    clearDisconnectTimeout(uid);

    // Get game information
    const gameId = playerGameMap.get(uid);
    if (!gameId) {
      console.log(`📝 Player ${uid} was not in any game`);
      return;
    }

    const game = gameStates.get(gameId);
    if (!game) {
      console.warn(
        `⚠️  Game ${gameId} not found for disconnected player ${uid}`,
      );
      playerGameMap.delete(uid); // Clean up stale mapping
      return;
    }

    const player = game.players[uid];
    if (!player) {
      console.warn(`⚠️  Player ${uid} not found in game ${gameId}`);
      return;
    }

    // Update player status with grace period end time
    player.status = 'DISCONNECTED';
    player.reconnectionGraceEndsIn = Date.now() + DISCONNECT_TIMEOUT;

    // Pause move timeout if it's the disconnected player's turn
    pauseMoveTimeout(game, uid);

    console.log(
      `📱 Updated player ${uid} status to DISCONNECTED in game ${gameId}, grace period ends at ${player.reconnectionGraceEndsIn}`,
    );

    // Notify opponent with updated game state
    notifyOpponentOfDisconnection(game, uid);

    // Start disconnect timeout
    handleDisconnectTimeout(gameId, uid);
  } catch (error) {
    console.error(`❌ Error handling player disconnect for ${uid}:`, error);

    // Attempt cleanup on error
    try {
      clients.delete(uid);
      clearDisconnectTimeout(uid);
    } catch (cleanupError) {
      console.error(
        `❌ Error during disconnect cleanup for ${uid}:`,
        cleanupError,
      );
    }
  }
}
