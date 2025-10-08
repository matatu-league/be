import { sendGameLostTimeoutNotification } from '../../firebase/notifications';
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
import { broadcastToGame } from '../wsUtil';
import { endGame } from './endGame';
import pino from 'pino';

const logger = pino({
  transport: {
    target: 'pino-pretty',
    options: {
      colorize: true,
      levelFirst: true,
      translateTime: 'SYS:standard',
      singleLine: false, // ensures multi-line output
      hideObject: false  // don’t hide nested objects
    }
  }
});

interface HandleNoShowProps {
  gameId: string;
  readyPlayerId: string;
  noShowPlayerId: string;
  reason: 'OPPONENT_NO_SHOW' | 'PLAYER_NO_SHOW';
}

// Handle when a player never shows up/joins the game
export const handleNoShow = async ({
  gameId,
  readyPlayerId,
  noShowPlayerId,
  reason,
}: HandleNoShowProps): Promise<void> => {
  const gameState = gameStates.get(gameId);
  console.log(`Handling no-show for game ${gameId}: ${reason}`);

  if (!gameState) return;

  // Clean up player game mappings
  playerGameMap.delete(readyPlayerId);
  playerGameMap.delete(noShowPlayerId);

  // Clear any existing timeouts
  if (gameState.moveTimeout) {
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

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
          message: 'Your opponent was unable to join the game.',
          stake: gameState.stake,
          // No penalties applied for no-show
          lifeUsed: gameState.players[readyPlayerId]?.hasUsedLife || false,
          lifeRefunded: gameState.players[readyPlayerId]?.hasUsedLife || false, // Life is effectively refunded
        },
      }),
    );
  }

  // Optionally notify the no-show player if they're still connected
  const noShowPlayerClient = clients.get(noShowPlayerId);
  if (noShowPlayerClient) {
    noShowPlayerClient.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_CANCELLED,
        data: {
          gameId,
          reason: 'FAILED_TO_JOIN',
          message: 'Game cancelled - failed to join in time.',
        },
      }),
    );
  }

  // Clean up game state after a short delay
  setTimeout(() => {
    gameStates.delete(gameId);
    console.log(`Game ${gameId} cleaned up after no-show`);
  }, 3000);
};

// Update the handlePlayerReady function to use this new function
export const handlePlayerReady = async ({
  ws,
  data,
}: WsProps): Promise<void> => {
  const { gameId, uid } = data;
  const turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  const gameState = gameStates.get(gameId);


  console.log('=======XXXXX==========');
  

  if (!gameState || !gameState.players[uid]) {
    ws.send(
      JSON.stringify({ type: 'ERROR', message: 'Invalid game or player' }),
    );
    return;
  }

  // Mark this player as ready
  gameState.players[uid].ready = true;

  // Check if all players are ready
  const allPlayersReady = Object.values(gameState.players).every(
    (player) => player.ready,
  );

  // console.log('=======XXXXX==========',JSON.stringify() JSON.stringify(gameState.players,2));

  // logger.info({ gameState }, '=======XXXXX========== Full game state');


  // If both players are ready and game hasn't started
  if (allPlayersReady && gameState?.status === 'ACTIVE') {
    gameState.status = 'STARTED';
    gameState.turnExpiresAt = turnExpiresAt;

    // Update player statuses
    Object.values(gameState.players).forEach((player) => {
      player.status = 'PLAYING';
    });

    // Clear waiting timeout
    if (gameState.waitTimeout) {
      clearTimeout(gameState.waitTimeout);
      gameState.waitTimeout = null;
    }

    // Set move timeout (for player not making a move)
    if (!gameState.moveTimeout) {
      gameState.moveTimeout = setTimeout(() => {
        const { currentTurn, players } = gameState;
        const otherPlayer = Object.keys(players).find(
          (id) => id !== currentTurn,
        )!;

        console.log(`Player ${currentTurn} timed out`);

        const { uid, stake } = players[currentTurn];

        sendGameLostTimeoutNotification({
          uid,
          stake: stake,
        });

        console.log('======LOST FROM Player not ready')

        endGame({
          gameId,
          winner: otherPlayer,
          loser: { uid, stake },
          reason: 'TIMEOUT',
        });
      }, PLAY_TIMEOUT_DURATION);
    }

    const { moveTimeout, waitTimeout, ...newGameState } = gameState;


    if(gameState.currentTurn.match('ai_bot')){
      manageAIMove({ ws, data });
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

  // Check how many players are ready
  const readyPlayers = Object.values(gameState.players).filter(
    (player) => player.ready,
  );

  // If only one player is ready, set a wait timeout (only once)
  if (readyPlayers.length === 1 && !gameState.waitTimeout) {
    gameState.waitTimeout = setTimeout(() => {
      const allPlayerIds = Object.keys(gameState.players);
      const readyPlayerId = uid; // The player who just became ready
      const noShowPlayerId = allPlayerIds.find((id) => id !== readyPlayerId)!;

      console.log(
        `Second player did not join in time for game ${gameId}`,
        gameState.players,
      );

      // Use the new no-show handler instead of endGame
      handleNoShow({
        gameId,
        readyPlayerId,
        noShowPlayerId,
        reason: 'OPPONENT_NO_SHOW',
      });
    }, PLAY_TIMEOUT_DURATION);
  }

  // Optionally broadcast ready state update to both players
  broadcastToGame({
    gameId,
    message: {
      type: WebSocketMessageType.PLAYER_READY,
      data: {
        gameId,
        playerId: uid,
        readyCount: readyPlayers.length,
        totalPlayers: Object.keys(gameState.players).length,
      },
    },
  });
};
