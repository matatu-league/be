// @ts-nocheck
import { WebSocketMessageType } from '../../types/messageTypes';
import { gameStates, playerGameMap, missedGameResults, pendingRequests } from '../state';
import { PlayerInfo, GameStake, WsRequestProps } from '../types';
import { initializeDeck } from '../../utils/cardUtils';
import { encryptJSON, getTournamentStakeRequirement } from '../../utils';
import User from '../../models/User';
import { handleAIMove } from './player';
import { handleMove } from '../handlers/moves';
import { createGameSession } from '../../models/GameSession';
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
    if (inactiveTime > INACTIVE_GAME_TIME && game.status === 'PLAYING') {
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

export const manageAIMove = async ({ ws, data }) => {
  const gameState = gameStates.get(data.gameId);
  if (
    gameState?.currentTurn.match('ai_bot') &&
    gameState?.status !== 'GAME_OVER'
  ) {
    // Add random delay between 300 and 3000 ms
    const delay = 300 + Math.floor(Math.random() * (4000 - 300));
    await new Promise((resolve) => setTimeout(resolve, delay));

    const moveData = await handleAIMove(gameState);
    await handleMove({ ws, data: moveData });
  }
};

export const handleAIGameRequest = async ({
  ws,
  data,
}: WsRequestProps): Promise<void> => {
  const humanPlayerId = data.user.uid;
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

          console.log('=====TOURNAMENT REQUEST====', requestId);
          
          const gameRequest: GameRequest = {
            user: {
              uid: humanPlayerId,
              username: data.user.username,
              avatar: data.user.avatar,
              balance: data.user.balance,
              lives: data.user.lives,
              isAI: false,
              hasUsedLife: data.user.hasUsedLife || false,
              stake: data.user.stake || data.stake,
            },
            opponent: {
              uid: data.opponent.uid,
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
          existingGame.pendingRequestId = requestId;

          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
              message: 'Tournament game request registered. Will start after current game completes.',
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

  let userCanUseLife = false;
  let requiredAmount = stake.amount;

  try {
    const dbUser = await User.findOne({ uid: humanPlayerId }).lean();

    if (!dbUser) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'User not found in database',
        }),
      );
      return;
    }

    // Validate balance/lives for paid games
    if (stake.amount > 0) {
      const { charge = 0 } = stake;
      const totalCost = requiredAmount + charge;
      const isLifeValid = stake.amount === 25;
      userCanUseLife = isLifeValid && dbUser.lives > 0;
      const userHasBalance = dbUser.balance >= totalCost;

      if (!userHasBalance && !userCanUseLife) {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: `You have insufficient balance and no lives to join this ${gameType}`,
          }),
        );
        return;
      }

      if (!userHasBalance && userCanUseLife) {
        data.user.hasUsedLife = true;
      }
    }

    // Get specific AI opponent
    if (!data.opponent.uid) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'AI user ID is required',
        }),
      );
      return;
    }

    const dbAIUser = await User.findOne({
      uid: data.opponent.uid,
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
      uid: dbUser.uid,
      username: dbUser.username,
      avatar: dbUser.avatar || 1,
      balance: dbUser.balance,
      lives: dbUser.lives,
      isAI: false,
      hasUsedLife: data.user.hasUsedLife || false,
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
      userCanUseLife,
      gameType,
      tournamentId
    };

    const { gameState } = await initializeDeck(gameInitData);

    // Set initial lastActionAt timestamp
    gameState.lastActionAt = Date.now();

    // Store game state
    playerGameMap.set(humanPlayerInfo.uid, gameState.gameId);
    playerGameMap.set(aiPlayer.uid, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    const { waitTimeout, ...cleanGameState } = gameState;

    // Send response to human player
    setTimeout(() => {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
          data: { 
            gameState: encryptJSON(cleanGameState),
            gameType,
            tournamentId
          },
        }),
      );
      createGameSession(gameState).catch(err => {
        console.error('Failed to persist game state:', err);
      });
    
    }, 1000);

    console.log(
      `${gameType} game created: ${gameState.gameId} vs ${aiPlayer.username}`,
    );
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
    uid: dbAIUser.uid,
    username: data.opponent.username,
    avatar: data.opponent.avatar || 1,
    balance: dbAIUser.balance,
    lives: dbAIUser.lives,
    isAI: true,
    hasUsedLife: false,
    stake: stake,
  };
};

const getRandomThinkingDelay = (min: number, max: number): number => {
  return Math.floor(Math.random() * (max - min + 1)) + min;
};