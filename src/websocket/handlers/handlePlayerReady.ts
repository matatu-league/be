// @ts-nocheck
import { WebSocketMessageType } from '../../types/messageTypes';
import { encryptJSON } from '../../utils';
import { manageAIMove } from '../aiPlayer';
import {
  clients,
  gameStates,
  PLAY_TIMEOUT_DURATION,
  playerGameMap,
} from '../state';
import { WsProps } from '../types';
import { broadcastToGame, startTimeout } from '../wsUtil';
import { handleIdentify } from './handleIdentify';

interface HandleNoShowProps {
  gameId: string;
  readyPlayerId: string;
  noShowPlayerId: string;
  reason: 'OPPONENT_NO_SHOW' | 'PLAYER_NO_SHOW';
}

// Handle when a player never shows up/joins the game
// ⚡️ CRITICAL: This function intentionally DOES NOT deduct points/coins.
// It is strictly for initialization failures (network glitches, crashes before start).
export const handleNoShow = async ({
  gameId,
  readyPlayerId,
  noShowPlayerId,
  reason,
}: HandleNoShowProps): Promise<void> => {
  const gameState = gameStates.get(gameId);

  if (!gameState) return;

  console.log(`🚫 HandleNoShow triggered for Game ${gameId}. No credits will be deducted.`);

  // Clean up player game mappings
  playerGameMap.delete(readyPlayerId);
  playerGameMap.delete(noShowPlayerId);

  // Clear any existing timeouts to prevent double firing
  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  // Notify the ready player that opponent didn't show up
  const readyPlayerClient = clients.get(readyPlayerId);
  if (readyPlayerClient) {
    readyPlayerClient.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.OPPONENT_NO_SHOW,
        data: {
          gameId,
          reason,
          message: 'Your opponent was unable to connect. No coins were deducted.',
          stake: gameState.stake,
          refunded: true // Explicit flag for UI to show "Refunded" or "Safe"
        },
      }),
    );
  }

  // Notify the no-show player (if they are actually online but stuck)
  const noShowPlayerClient = clients.get(noShowPlayerId);
  if (noShowPlayerClient) {
    noShowPlayerClient.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_CANCELLED,
        data: {
          gameId,
          reason: 'FAILED_TO_JOIN',
          message: 'Game cancelled due to connection failure. No coins were deducted.',
        },
      }),
    );
  }

  // Clean up game state after a short delay
  setTimeout(() => {
    gameStates.delete(gameId);
  }, 3000);
};

// Update the handlePlayerReady function to use this new function
export const handlePlayerReady = async ({
  ws,
  data,
}: WsProps): Promise<void> => {
  const { gameId, _id } = data;
  const turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  const gameState = gameStates.get(gameId);

  if (!gameState || !gameState.players[_id]) {
    ws.send(
      JSON.stringify({ type: 'ERROR', message: 'Invalid game or player' }),
    );
    return;
  }

  // Mark this player as ready
  gameState.players[_id].ready = true;
  console.log(`Player ${_id} is READY for game ${gameId}`);

  // Check if all players are ready
  const allPlayersReady = Object.values(gameState.players).every(
    (player) => player.ready,
  );

  // CASE 1: BOTH PLAYERS READY -> START GAME
  if (allPlayersReady && gameState?.status === 'ACTIVE') {
    console.log(`✅ All players ready for game ${gameId}. Starting...`);
    
    // Clear any pending retry/fail timeouts immediately
    if (gameState.waitTimeout) {
        clearTimeout(gameState.waitTimeout);
        gameState.waitTimeout = null;
    }

    gameState.status = 'STARTED';
    gameState.turnExpiresAt = turnExpiresAt;

    // Update player statuses
    Object.values(gameState.players).forEach((player) => {
      player.status = 'PLAYING';
    });

    // Start the actual game turn timer
    startTimeout(gameId);

    const { waitTimeout, ...newGameState } = gameState;

    const currentPlayer = gameState.players[gameState.currentTurn];
    
    if (currentPlayer?.isAI) {
      manageAIMove({ data });
    }

    // Notify both players the game is starting
    broadcastToGame({
      gameId,
      message: {
        type: WebSocketMessageType.START,
        data: {
          gameId,
          currentTurn: gameState.currentTurn,
          turnExpiresAt,
          gameState: encryptJSON(newGameState),
        },
      },
    });
    return;
  }

  // CASE 2: WAITING FOR OPPONENT (RETRY LOGIC)
  const readyPlayers = Object.values(gameState.players).filter(
    (player) => player.ready,
  );

  // If this is the first player to be ready, start the retry/timeout loop
  if (readyPlayers.length === 1 && !gameState.waitTimeout) {
    console.log(`⏳ One player ready for ${gameId}. Starting connection retry loop...`);
    
    const MAX_RETRIES = 4;
    const RETRY_INTERVAL = 10000; // 10 seconds
    let attempts = 0;

    const checkOpponentStatus = async () => {
        attempts++;
        const currentGameState = gameStates.get(gameId);
        
        // Safety check: Game might have been cancelled or started already
        if (!currentGameState || currentGameState.status === 'STARTED') return;

        // Check again if everyone is ready (race condition safety)
        if (Object.values(currentGameState.players).every(p => p.ready)) {
            return; // Loop stops, handled by the other player's ready event
        }

        if (attempts >= MAX_RETRIES) {
            console.log(`❌ Game ${gameId} timed out waiting for players. Cancelling.`);
            // Final Failure - Trigger No Show
            const allPlayerIds = Object.keys(currentGameState.players);
            const rPlayerId = _id;
            const nsPlayerId = allPlayerIds.find((id) => id !== rPlayerId)!;

            handleNoShow({
                gameId,
                readyPlayerId: rPlayerId,
                noShowPlayerId: nsPlayerId,
                reason: 'OPPONENT_NO_SHOW',
            });
        } else {
            console.log(`🔄 Retry attempt ${attempts}/${MAX_RETRIES} for game ${gameId}`);
            
            // Identify unready players
            const unreadyPlayerIds = Object.values(currentGameState.players)
                .filter(p => !p.ready)
                .map(p => p._id);
            
            // Send a "Nudge" to unready players by re-identifying them
            // This refreshes the frontend state which might be desynced
            for (const playerId of unreadyPlayerIds) {
                const client = clients.get(String(playerId));
                if (client) {
                     await handleIdentify({
                        ws: client.ws,
                        data: {
                            _id: client._id,
                            username: client.username,
                            avatar: client.avatar,
                            balance: client.balance,
                            country: client.country,
                            stake: client.stake,
                            isAI: client.isAI
                        }
                     });
                }
            }

            // Schedule next check
            currentGameState.waitTimeout = setTimeout(checkOpponentStatus, RETRY_INTERVAL);
        }
    };

    // Start the loop
    gameState.waitTimeout = setTimeout(checkOpponentStatus, RETRY_INTERVAL);
  }

  // Optionally broadcast ready state update to both players so UI updates "Waiting..." status
  broadcastToGame({
    gameId,
    message: {
      type: WebSocketMessageType.PLAYER_READY,
      data: {
        gameId,
        playerId: _id,
        readyCount: readyPlayers.length,
        totalPlayers: Object.keys(gameState.players).length,
      },
    },
  });
};