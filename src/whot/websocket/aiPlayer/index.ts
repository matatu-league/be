// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import {
  gameStates,
  playerGameMap,
  missedGameResults,
  pendingRequests,
  clients,
} from '../state';
import { PlayerInfo, GameStake, WsRequestProps, GameRequest } from '../types';
import { initializeDeck } from '@matatu/utils/cardUtils';
import { encryptJSON, getTournamentStakeRequirement } from '@matatu//utils';
import User from '@common/models/User';
import { handleAIMove } from './player';
import { handleMove } from '../handlers/moves';
import { createGameSession } from '@common/models/GameSession';
import { generateId } from '../wsUtil';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// Game expiration constants
const GAME_EXPIRATION_TIME = 30 * 60 * 1000; // 30 minutes
const INACTIVE_GAME_TIME = 5 * 60 * 1000; // 5 minutes of inactivity
const GC_INTERVAL = 2 * 60 * 1000; // Run garbage collection every 2 minutes

// Cleanup helper function
const cleanupGame = (gameId: string, reason: string = 'cleanup') => {
  const game = gameStates.get(gameId);
  if (!game) return;

  console.log(`Cleaning up game ${gameId}: ${reason}`);

  // Clear any pending timeouts
  if (game.waitTimeout) {
    clearTimeout(game.waitTimeout);
  }

  // Remove players from playerGameMap
  Object.keys(game.players).forEach((playerId) => {
    playerGameMap.delete(playerId);
  });

  // Remove game state
  gameStates.delete(gameId);
};

// Check if game is expired or inactive
const isGameExpired = (game: any): { expired: boolean; reason?: string } => {
  if (!game) return { expired: true, reason: 'game not found' };

  const now = Date.now();
  const gameAge = now - new Date(game.createdAt).getTime();

  // Check if game is marked as over
  if (game.gameOverState) {
    return { expired: true, reason: 'game over' };
  }

  // Check if game status indicates it's ended
  if (['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'].includes(game.status)) {
    return { expired: true, reason: `status: ${game.status}` };
  }

  // Check if game is too old
  if (gameAge > GAME_EXPIRATION_TIME) {
    return { expired: true, reason: 'exceeded max age' };
  }

  // Check for inactivity
  if (game.lastActionAt) {
    const inactiveTime = now - game.lastActionAt;
    // CRITICAL FIX: Do not expire 'PLAYING' games based on short inactivity
    if (inactiveTime > INACTIVE_GAME_TIME && game.status !== 'PLAYING') {
      return { expired: true, reason: 'inactive' };
    }
  }

  return { expired: false };
};

// Garbage collection function
export const runGameGarbageCollection = () => {
  const now = Date.now();
  let cleanedCount = 0;

  console.log(
    `Running game garbage collection at ${new Date(now).toISOString()}`,
  );

  for (const [gameId, game] of gameStates.entries()) {
    const { expired, reason } = isGameExpired(game);

    if (expired) {
      cleanupGame(gameId, reason);
      cleanedCount++;
    }
  }

  if (cleanedCount > 0) {
    console.log(`Garbage collection: cleaned up ${cleanedCount} games`);
  }

  console.log(
    `Active games: ${gameStates.size}, Active players: ${playerGameMap.size}`,
  );
};

// Start periodic garbage collection
let gcInterval: NodeJS.Timeout | null = null;

export const startGarbageCollection = () => {
  if (gcInterval) {
    clearInterval(gcInterval);
  }
  gcInterval = setInterval(runGameGarbageCollection, GC_INTERVAL);
  console.log('Game garbage collection started');
};

export const stopGarbageCollection = () => {
  if (gcInterval) {
    clearInterval(gcInterval);
    gcInterval = null;
    console.log('Game garbage collection stopped');
  }
};

export const manageAIMove = async ({ data }) => {
  const gameState = gameStates.get(data.gameId);
  if (!gameState) return;

  const currentPlayer = gameState.players[gameState.currentTurn];

  if (currentPlayer?.isAI && gameState?.status !== 'GAME_OVER') {
    // Add random delay between 300 and 3000 ms
    const delay = 300 + Math.floor(Math.random() * (4000 - 300));
    await new Promise((resolve) => setTimeout(resolve, delay));

    const moveData = await handleAIMove(gameState);

    await handleMove({ data: moveData });
  }
};

export const handleAIGameRequest = async ({
  ws,
  data,
}: WsRequestProps): Promise<void> => {
  // Convert ID to string immediately
  const humanPlayerId = String(data.user._id);
  const { gameType, tournamentId } = data;

  if (!humanPlayerId) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Player ID required',
      }),
    );
    return;
  }

  // Check if player is already in a game
  const existingGameId = playerGameMap.get(humanPlayerId);

  if (existingGameId) {
    const existingGame = gameStates.get(existingGameId);

    // Clean up expired/completed games
    if (existingGame) {
      const { expired, reason } = isGameExpired(existingGame);

      if (expired) {
        console.log(
          `Cleaning up expired game ${existingGameId} for player ${humanPlayerId}: ${reason}`,
        );
        cleanupGame(existingGameId, reason);
      } else {
        // For tournament games, allow registering as pending request
        if (gameType === 'TOURNAMENT') {
          const requestId = generateId();

          const gameRequest: GameRequest = {
            user: {
              _id: humanPlayerId, // Already string
              username: data.user.username,
              avatar: data.user.avatar,
              balance: data.user.balance,
              isAI: false,
              stake: data.user.stake || data.stake,
            },
            opponent: {
              _id: String(data.opponent._id), // Convert to string
              username: data.opponent.username,
              avatar: data.opponent.avatar,
              isAI: true,
              stake: data.opponent.stake || data.stake,
            },
            stake: data.stake,
            tournamentId,
            gameType,
            timestamp: Date.now(),
            timeout: null,
          };

          pendingRequests.set(requestId, gameRequest);

          // **ADDED: Attach pendingRequestId to the active game**
          // existingGame.pendingRequestId = requestId;

          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
              message:
                'Tournament game request registered. Will start after current game completes.',
              data: {
                requestId,
                tournamentId,
                currentGameId: existingGameId,
                pending: true,
              },
            }),
          );

          console.log(
            `Tournament request ${requestId} registered as pending for player ${humanPlayerId}. Attached to game ${existingGameId}`,
          );
          return;
        }

        // For non-tournament games, don't allow new game
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Already in an active game',
            data: {
              gameId: existingGameId,
              gameStatus: existingGame.status,
            },
          }),
        );
        return;
      }
    } else {
      // Game state not found but player is mapped - clean up orphaned mapping
      console.log(`Cleaning up orphaned player mapping for ${humanPlayerId}`);
      playerGameMap.delete(humanPlayerId);
    }
  }

  // Clean up any missed game results
  const missed = missedGameResults.get(humanPlayerId);
  if (missed) {
    missedGameResults.delete(humanPlayerId);
  }

  // Validate tournament data
  if (gameType === 'TOURNAMENT') {
    if (!tournamentId) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Tournament ID is required for tournament games',
        }),
      );
      return;
    }

    if (!data.stake) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Valid entry fee is required for tournament games',
        }),
      );
      return;
    }

    if (data.stake.amount < 0) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Entry fee must be a positive number',
        }),
      );
      return;
    }
  }

  const stake: GameStake = data.stake;

  if (!stake) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message:
          gameType === 'TOURNAMENT'
            ? 'Entry fee is required'
            : 'Stake is required',
      }),
    );
    return;
  }

  let requiredAmount = stake.amount;

  try {
    const dbUser = await User.findOne({ _id: humanPlayerId }).lean();

    if (!dbUser) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'User not found in database',
        }),
      );
      return;
    }

    // Validate balance for paid games
    if (stake.amount > 0) {
      const { charge = 0 } = stake;
      const totalCost = requiredAmount + charge;
      const userHasBalance = dbUser.balance >= totalCost;

      if (!userHasBalance) {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: `You have insufficient balance to join this ${gameType}`,
          }),
        );
        return;
      }
    }

    // Get specific AI opponent
    if (!data.opponent._id) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'AI user ID is required',
        }),
      );
      return;
    }

    // Convert to string for query
    const opponentId = String(data.opponent._id);

    const dbAIUser = await User.findOne({
      _id: opponentId,
      isAI: true,
    }).lean();

    if (!dbAIUser) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Specified AI user not found in database',
        }),
      );
      return;
    }

    const aiPlayer: PlayerInfo = convertAIUserToPlayerInfo(
      dbAIUser,
      data,
      data.opponent.stake || stake,
    );

    const humanPlayerInfo: PlayerInfo = {
      _id: String(dbUser._id), // Ensure string
      username: dbUser.username,
      avatar: dbUser.avatar || 1,
      balance: dbUser.balance,
      isAI: false,
      stake: data.user.stake || stake,
    };

    // Initialize game
    const gameInitData = {
      user: dbUser,
      opponent: { ...dbAIUser, ...data.opponent },
      stake: {
        ...stake,
        amount: requiredAmount,
      },
      gameType,
      tournamentId,
    };

    const { gameState } = await initializeDeck(gameInitData);

    // Set initial lastActionAt timestamp
    gameState.lastActionAt = Date.now();

    // Store game state
    playerGameMap.set(humanPlayerInfo._id, gameState.gameId);
    playerGameMap.set(aiPlayer._id, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // --- NEW LOGIC START: Revoke other pending requests for this tournament ---
    if (gameType === 'TOURNAMENT' && tournamentId) {
      for (const [key, val] of pendingRequests.entries()) {
        // Check if the request is for the same tournament and from the same user
        if (
          val.gameType === 'TOURNAMENT' &&
          val.tournamentId === tournamentId &&
          String(val.user._id) === humanPlayerInfo._id
        ) {
          // Notify the opponent that the request is cancelled
          // Note: val.opponent._id is usually the ID of the person invited
          const opponentClient = clients.get(String(val.opponent._id));
          if (opponentClient) {
            console.log(
              `Revoking========= pending request ${key} for opponent ${val.opponent._id}`,
            );
            opponentClient.ws.send(
              JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                message:
                  'Tournament request revoked: Game accepted by another player',
                requestId: key,
              }),
            );
          }

          // Clear timeout and remove request
          if (val.timeout) {
            clearTimeout(val.timeout);
          }
          pendingRequests.delete(key);
        }
      }
    }
    // --- NEW LOGIC END ---

    const { waitTimeout, ...cleanGameState } = gameState;

    // Send response to human player
    setTimeout(() => {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
          data: {
            gameState: encryptJSON(cleanGameState),
            gameType,
            tournamentId,
          },
        }),
      );
      createGameSession(gameState).catch((err) => {
        console.error('Failed to persist game state:', err);
      });
    }, 1000);
  } catch (error) {
    console.error(`Error creating AI game:`, error);
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: `Failed to create ${gameType}`,
      }),
    );
  }
};

// Helper functions
const convertAIUserToPlayerInfo = (
  dbAIUser: any,
  data: any,
  stake: GameStake,
): PlayerInfo => {
  return {
    _id: String(dbAIUser._id), // Ensure string
    username: dbAIUser.username,
    avatar: dbAIUser.avatar,
    balance: dbAIUser.balance,
    isAI: true,
    stake: stake,
  };
};

const getRandomThinkingDelay = (min: number, max: number): number => {
  return Math.floor(Math.random() * (max - min + 1)) + min;
};
