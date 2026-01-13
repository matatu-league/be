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
import { initializeDeck } from '../../utils/cardUtils';
import { encryptJSON } from '../../utils';
import { handleAIMove } from './player';
import { handleMove } from '../handlers/moves';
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
  if (!game) {
    console.warn(`[cleanupGame] ⚠️ Game ${gameId} not found in state map.`);
    return;
  }

  console.log(`[cleanupGame] 🧹 Cleaning up game ${gameId}. Reason: ${reason}`);

  if (game.waitTimeout) {
    clearTimeout(game.waitTimeout);
  }

  Object.keys(game.players).forEach((playerId) => {
    playerGameMap.delete(playerId);
  });

  gameStates.delete(gameId);
};

// Check if game is expired or inactive
const isGameExpired = (game: any): { expired: boolean; reason?: string } => {
  if (!game) return { expired: true, reason: 'game not found' };

  const now = Date.now();
  const gameAge = now - new Date(game.createdAt).getTime();

  if (game.gameOverState) {
    return { expired: true, reason: 'game over' };
  }

  if (['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'].includes(game.status)) {
    return { expired: true, reason: `status: ${game.status}` };
  }

  if (gameAge > GAME_EXPIRATION_TIME) {
    return { expired: true, reason: 'exceeded max age' };
  }

  if (game.lastActionAt) {
    const inactiveTime = now - game.lastActionAt;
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

  for (const [gameId, game] of gameStates.entries()) {
    const { expired, reason } = isGameExpired(game);

    if (expired) {
      cleanupGame(gameId, reason);
      cleanedCount++;
    }
  }

  if (cleanedCount > 0) {
    console.log(`[GarbageCollection] 🗑️ Cleaned up ${cleanedCount} games`);
  }
};

let gcInterval: NodeJS.Timeout | null = null;

export const startGarbageCollection = () => {
  if (gcInterval) {
    clearInterval(gcInterval);
  }
  gcInterval = setInterval(runGameGarbageCollection, GC_INTERVAL);
  console.log('[GarbageCollection] ✅ Started');
};

export const stopGarbageCollection = () => {
  if (gcInterval) {
    clearInterval(gcInterval);
    gcInterval = null;
    console.log('[GarbageCollection] 🛑 Stopped');
  }
};

export const manageAIMove = async ({ data }) => {
  try {
    const gameState = gameStates.get(data.gameId);
    if (!gameState) {
      console.warn(`[manageAIMove] ⚠️ Warning: Game state missing for GameID: ${data.gameId}`);
      return;
    }

    const currentPlayer = gameState.players[gameState.currentTurn];

    if (currentPlayer?.isAI && gameState?.status !== 'GAME_OVER') {
      const delay = 300 + Math.floor(Math.random() * (4000 - 300));
      await new Promise((resolve) => setTimeout(resolve, delay));

      const moveData = await handleAIMove(gameState);
      await handleMove({ data: moveData });
    }
  } catch (error) {
    console.error(`[manageAIMove] ❌ Error executing AI move for GameID: ${data?.gameId}`, error);
  }
};

export const handleAIGameRequest = async ({
  ws,
  data,
}: WsRequestProps): Promise<void> => {
  // ✅ EXTRACT MODELS FROM WEBSOCKET CONTEXT
  if (!ws.db) {
    console.error("❌ Critical: ws.db is undefined in handleAIGameRequest.");
    ws.send(JSON.stringify({
      type: 'ERROR',
      message: 'Internal Server Error: DB Context missing'
    }));
    return;
  }
   
  // ✅ Destructure ALL required models (User, GameSession, AND Tournament)
  const { User, GameSession, Tournament } = ws.db;

  // ✅ DB CONNECTION CHECK
  if (User.db.readyState !== 1) {
    console.error(`❌ DB Not Ready in handleAIGameRequest. State: ${User.db.readyState}`);
    ws.send(JSON.stringify({
      type: 'ERROR',
      message: 'Server Database Unavailable. Please try again.'
    }));
    return;
  }

  const humanPlayerId = String(data.user._id);
  const { gameType, tournamentId } = data;

  if (!humanPlayerId) {
    console.error('[handleAIGameRequest] ❌ Failure: Missing Player ID in request data');
    ws.send(JSON.stringify({ type: 'ERROR', message: 'Player ID required' }));
    return;
  }

  // Check if player is already in a game
  const existingGameId = playerGameMap.get(humanPlayerId);

  if (existingGameId) {
    const existingGame = gameStates.get(existingGameId);

    if (existingGame) {
      const { expired, reason } = isGameExpired(existingGame);

      if (expired) {
        console.log(`[handleAIGameRequest] 🧹 Cleaning up expired game ${existingGameId} for player ${humanPlayerId}: ${reason}`);
        cleanupGame(existingGameId, reason);
      } else {
        if (gameType === 'TOURNAMENT') {
          const requestId = generateId();

          const gameRequest: GameRequest = {
            user: {
              _id: humanPlayerId,
              username: data.user.username,
              avatar: data.user.avatar,
              balance: data.user.balance,
              isAI: false,
              stake: data.user.stake || data.stake,
            },
            opponent: {
              _id: String(data.opponent._id),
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
          console.log(`[handleAIGameRequest] 📝 Tournament Request Queued. RequestID: ${requestId}, User: ${humanPlayerId}`);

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
          return;
        }

        console.warn(`[handleAIGameRequest] ⚠️ User ${humanPlayerId} attempted to start new game while active in GameID: ${existingGameId}`);
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Already in an active game',
            data: { gameId: existingGameId, gameStatus: existingGame.status },
          }),
        );
        return;
      }
    } else {
      // Stale mapping found
      console.warn(`[handleAIGameRequest] ⚠️ Removed stale playerGameMap entry for user ${humanPlayerId}`);
      playerGameMap.delete(humanPlayerId);
    }
  }

  const missed = missedGameResults.get(humanPlayerId);
  if (missed) {
    missedGameResults.delete(humanPlayerId);
  }

  if (gameType === 'TOURNAMENT') {
    if (!tournamentId || !data.stake || data.stake.amount < 0) {
      console.error(`[handleAIGameRequest] ❌ Invalid Tournament Data. TournID: ${tournamentId}, Stake: ${JSON.stringify(data.stake)}`);
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid tournament data' }));
      return;
    }
  }

  const stake: GameStake = data.stake;
  if (!stake) {
    console.error(`[handleAIGameRequest] ❌ Missing Stake Data for user ${humanPlayerId}`);
    ws.send(JSON.stringify({ type: 'ERROR', message: 'Stake is required' }));
    return;
  }

  let requiredAmount = stake.amount;

  try {
    // ✅ Safe User Fetch (using injected model)
    const dbUser = await User.findOne({ _id: humanPlayerId }).lean();

    if (!dbUser) {
      console.error(`[handleAIGameRequest] ❌ User not found in DB. ID: ${humanPlayerId}`);
      ws.send(JSON.stringify({ type: 'ERROR', message: 'User not found in database' }));
      return;
    }

    if (stake.amount > 0) {
      const { charge = 0 } = stake;
      const totalCost = requiredAmount + charge;
      if (dbUser.balance < totalCost) {
        console.warn(`[handleAIGameRequest] 💰 Insufficient Balance. User: ${humanPlayerId}, Bal: ${dbUser.balance}, Req: ${totalCost}`);
        ws.send(JSON.stringify({
          type: 'ERROR',
          message: `You have insufficient balance to join this ${gameType}`,
        }));
        return;
      }
    }

    if (!data.opponent._id) {
      console.error(`[handleAIGameRequest] ❌ AI Opponent ID missing in request.`);
      ws.send(JSON.stringify({ type: 'ERROR', message: 'AI user ID is required' }));
      return;
    }

    const opponentId = String(data.opponent._id);
    
    // ✅ Safe User Fetch (using injected model)
    const dbAIUser = await User.findOne({ _id: opponentId, isAI: true }).lean();

    if (!dbAIUser) {
      console.error(`[handleAIGameRequest] ❌ AI User not found in DB. ID: ${opponentId}`);
      ws.send(JSON.stringify({
        type: 'ERROR',
        message: 'Specified AI user not found in database',
      }));
      return;
    }

    const aiPlayer: PlayerInfo = convertAIUserToPlayerInfo(
      dbAIUser,
      data,
      data.opponent.stake || stake,
    );

    const humanPlayerInfo: PlayerInfo = {
      _id: String(dbUser._id),
      username: dbUser.username,
      avatar: dbUser.avatar || 1,
      balance: dbUser.balance,
      isAI: false,
      stake: data.user.stake || stake,
    };

    const gameInitData = {
      user: dbUser,
      opponent: { ...dbAIUser, ...data.opponent },
      stake: { ...stake, amount: requiredAmount },
      gameType,
      tournamentId,
      // ✅ CRITICAL FIX: Pass models object here so initializeDeck doesn't crash
      models: { User, Tournament }
    };

    // Initialize Game State
    const { gameState } = await initializeDeck(gameInitData);
    gameState.lastActionAt = Date.now();

    playerGameMap.set(humanPlayerInfo._id, gameState.gameId);
    playerGameMap.set(aiPlayer._id, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // Tournament specific Cleanup of Pending Requests
    if (gameType === 'TOURNAMENT' && tournamentId) {
      for (const [key, val] of pendingRequests.entries()) {
        if (
          val.gameType === 'TOURNAMENT' &&
          val.tournamentId === tournamentId &&
          String(val.user._id) === humanPlayerInfo._id
        ) {
          const opponentClient = clients.get(String(val.opponent._id));
          if (opponentClient) {
            console.log(`[handleAIGameRequest] ℹ️ Revoking previous tournament request ${key} for user ${humanPlayerInfo._id}`);
            opponentClient.ws.send(
              JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                message: 'Tournament request revoked: Game accepted by another player',
                requestId: key,
              }),
            );
          }
          if (val.timeout) clearTimeout(val.timeout);
          pendingRequests.delete(key);
        }
      }
    }

    const { waitTimeout, ...cleanGameState } = gameState;

    console.log(`[handleAIGameRequest] ✅ Game Created. ID: ${gameState.gameId}, Type: ${gameType}, User: ${humanPlayerInfo._id}`);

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
    }, 1000);

  } catch (error) {
    console.error(`[handleAIGameRequest] ❌ CRITICAL: Error creating AI game for user ${humanPlayerId}:`, error);
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: `Failed to create ${gameType}`,
      }),
    );
  }
};

const convertAIUserToPlayerInfo = (
  dbAIUser: any,
  data: any,
  stake: GameStake,
): PlayerInfo => {
  return {
    _id: String(dbAIUser._id),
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
