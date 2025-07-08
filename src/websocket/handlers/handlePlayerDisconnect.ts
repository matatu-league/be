import { clients, gameStates, playerGameMap } from '../state';
import { WebSocketMessageType } from '../../types/messageTypes';
import { ExtendedWebSocket, GameState } from '../types';
import { forfeitGame } from '../forfeitGame';
import { sendToClient } from '../wsUtil';

// Constants
const DISCONNECT_TIMEOUT = 30000; // 30 seconds

// Helper function to pause move timeout
const pauseMoveTimeout = (game: GameState, disconnectedUid: string): void => {
  // Check if it's the disconnected player's turn
  if (game.currentTurn === disconnectedUid && game.moveTimeout) {
    console.log(`⏸️  Pausing move timeout for disconnected player ${disconnectedUid}`);
    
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
  const { moveTimeout, waitTimeout, pausedMoveTimeRemaining, ...cleanState } = gameState;
  return cleanState;
};

const notifyOpponentOfDisconnection = (game: GameState, disconnectedUid: string): void => {
  const opponentId = Object.keys(game.players).find(id => id !== disconnectedUid);
  
  if (!opponentId) {
    console.warn(`⚠️  No opponent found for disconnected player ${disconnectedUid}`);
    return;
  }

  const opponent = clients.get(opponentId);
  
  if (!opponent) {
    console.warn(`⚠️  Opponent ${opponentId} not found in clients`);
    return;
  }

  if (opponent.ws.readyState === opponent.ws.OPEN) {
    const cleanGameState = cleanGameStateForClient(game);
    console.log(`📱 Notifying opponent ${opponentId} of disconnection for player ${disconnectedUid}`, cleanGameState.players);
    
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
  setTimeout(() => {
    try {
      const currentGame = gameStates.get(gameId);
      const player = currentGame?.players[uid];
      
      if (
        player?.status === 'DISCONNECTED' &&
        player.reconnectionGraceEndsIn &&
        Date.now() >= player.reconnectionGraceEndsIn
      ) {
        console.log(`⏰ Player ${uid} disconnect timeout reached, forfeiting game ${gameId}`);
        forfeitGame(gameId, uid);
      }
    } catch (error) {
      console.error(`❌ Error handling disconnect timeout for ${uid}:`, error);
    }
  }, DISCONNECT_TIMEOUT);
};

export function handlePlayerDisconnect(ws: ExtendedWebSocket): void {

  if (!ws.uid) {
    console.warn('⚠️  Attempted to handle disconnect for WebSocket without uid');
    return;
  }

  const uid = ws.uid;
  console.log(`🔌 Player ${uid} disconnected`);

  try {
    // Remove client from active clients
    clients.delete(uid);

    // Get game information
    const gameId = playerGameMap.get(uid);
    if (!gameId) {
      console.log(`📝 Player ${uid} was not in any game`);
      return;
    }

    const game = gameStates.get(gameId);
    if (!game) {
      console.warn(`⚠️  Game ${gameId} not found for disconnected player ${uid}`);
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

    console.log(`📱 Updated player ${uid} status to DISCONNECTED in game ${gameId}, grace period ends at ${player.reconnectionGraceEndsIn}`);

    // Notify opponent with updated game state
    notifyOpponentOfDisconnection(game, uid);

    // Start disconnect timeout
    handleDisconnectTimeout(gameId, uid);

  } catch (error) {
    console.error(`❌ Error handling player disconnect for ${uid}:`, error);
    
    // Attempt cleanup on error
    try {
      clients.delete(uid);
    } catch (cleanupError) {
      console.error(`❌ Error during disconnect cleanup for ${uid}:`, cleanupError);
    }
  }
}