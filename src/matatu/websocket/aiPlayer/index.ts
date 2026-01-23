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

// ----------------------------------------------------------------------
// 1. CLEANUP & GARBAGE COLLECTION
// ----------------------------------------------------------------------

const cleanupGame = (gameId: string, reason: string = 'cleanup') => {
  const game = gameStates.get(gameId);
  if (!game) {
    console.warn(`[cleanupGame] ⚠️ Game ${gameId} not found in state map.`);
    return;
  }

  if (game.waitTimeout) {
    clearTimeout(game.waitTimeout);
  }

  // Remove players from the map
  Object.keys(game.players).forEach((playerId) => {
    // Only remove if they are still mapped to THIS game
    if (playerGameMap.get(playerId) === gameId) {
      playerGameMap.delete(playerId);
    }
  });

  gameStates.delete(gameId);
  console.log(`[cleanupGame] 🧹 Game ${gameId} cleaned up. Reason: ${reason}`);
};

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

export const runGameGarbageCollection = () => {
  let cleanedCount = 0;
  for (const [gameId, game] of gameStates.entries()) {
    const { expired, reason } = isGameExpired(game);
    if (expired) {
      cleanupGame(gameId, reason);
      cleanedCount++;
    }
  }
};

let gcInterval: NodeJS.Timeout | null = null;

export const startGarbageCollection = () => {
  if (gcInterval) clearInterval(gcInterval);
  gcInterval = setInterval(runGameGarbageCollection, GC_INTERVAL);
};

export const stopGarbageCollection = () => {
  if (gcInterval) {
    clearInterval(gcInterval);
    gcInterval = null;
  }
};

// ----------------------------------------------------------------------
// 2. AI MOVEMENT LOGIC
// ----------------------------------------------------------------------

export const manageAIMove = async ({ data }) => {
  try {
    const gameState = gameStates.get(data.gameId);
    if (!gameState) {
      console.warn(`[manageAIMove] ⚠️ Warning: Game state missing for GameID: ${data.gameId}`);
      return;
    }

    const currentPlayer = gameState.players[gameState.currentTurn];

    // Only proceed if it is actually the AI's turn
    if (currentPlayer?.isAI && gameState?.status !== 'GAME_OVER') {
      // Human-like delay
      const delay = 300 + Math.floor(Math.random() * (4000 - 300));
      await new Promise((resolve) => setTimeout(resolve, delay));

      // Execute AI Logic
      const moveData = await handleAIMove(gameState);
      await handleMove({ data: moveData });
    }
  } catch (error) {
    console.error(`[manageAIMove] ❌ Error executing AI move for GameID: ${data?.gameId}`, error);
  }
};

// ----------------------------------------------------------------------
// 3. MAIN HANDLER: AI GAME REQUEST (AUTO-ACCEPT)
// ----------------------------------------------------------------------

export const handleAIGameRequest = async ({
  ws,
  data,
}: WsRequestProps): Promise<void> => {
  
  // 1. VALIDATE DATABASE CONTEXT
  if (!ws.db) {
    console.error("❌ Critical: ws.db is undefined in handleAIGameRequest.");
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Internal Server Error: DB Context missing' }));
  }
   
  const { User, GameSession, Tournament } = ws.db;

  if (User.db.readyState !== 1) {
    console.error(`❌ DB Not Ready. State: ${User.db.readyState}`);
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Server Database Unavailable.' }));
  }

  const humanPlayerId = String(data.user._id);
  const { gameType, tournamentId } = data;

  if (!humanPlayerId) {
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Player ID required' }));
  }

  // 2. CHECK EXISTING GAMES (Concurrency Safety)
  const existingGameId = playerGameMap.get(humanPlayerId);

  if (existingGameId) {
    const existingGame = gameStates.get(existingGameId);

    if (existingGame) {
      const { expired, reason } = isGameExpired(existingGame);

      if (expired) {
        // Clean up stale game and allow new one
        cleanupGame(existingGameId, reason);
      } else {
        // 🚨 QUEUE LOGIC: If user is busy, queue the AI request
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

          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
              message: 'Tournament game queued. Will start after current game.',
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

        console.warn(`[handleAIGameRequest] ⚠️ User ${humanPlayerId} is busy in GameID: ${existingGameId}`);
        return ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Already in an active game',
            data: { gameId: existingGameId, gameStatus: existingGame.status },
          }),
        );
      }
    } else {
      // Stale map entry found (no game state), remove it
      playerGameMap.delete(humanPlayerId);
    }
  }

  // Clean up missed results (User is starting new game, so clear "missed" flags)
  missedGameResults.delete(humanPlayerId);

  // 3. VALIDATE STAKES
  if (gameType === 'TOURNAMENT') {
    if (!tournamentId || !data.stake || data.stake.amount < 0) {
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid tournament data' }));
    }
  }

  const stake: GameStake = data.stake;
  if (!stake) {
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Stake is required' }));
  }

  let requiredAmount = stake.amount;

  try {
    // 4. FETCH USER & AI DATA
    const dbUser = await User.findOne({ _id: humanPlayerId }).lean();
    if (!dbUser) {
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'User not found in database' }));
    }

    // Balance Check
    if (stake.amount > 0) {
      const { charge = 0 } = stake;
      const totalCost = requiredAmount + charge;
      if (dbUser.balance < totalCost) {
        return ws.send(JSON.stringify({
          type: 'ERROR',
          message: `Insufficient balance for ${gameType}`,
        }));
      }
    }

    if (!data.opponent._id) {
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'AI user ID is required' }));
    }

    const opponentId = String(data.opponent._id);
    const dbAIUser = await User.findOne({ _id: opponentId, isAI: true }).lean();

    if (!dbAIUser) {
      return ws.send(JSON.stringify({
        type: 'ERROR',
        message: 'Specified AI user not found',
      }));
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
      models: { User, Tournament } // ✅ Pass models for internal use
    };

    // 5. AUTO ACCEPT: INITIALIZE GAME IMMEDIATELY
    // We do NOT create a pendingRequest. We go straight to Game State.
    const { gameState } = await initializeDeck(gameInitData);
    gameState.lastActionAt = Date.now();

    // 6. LOCK STATE
    playerGameMap.set(humanPlayerInfo._id, gameState.gameId);
    playerGameMap.set(aiPlayer._id, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // 7. CRITICAL: CLEANUP OTHER PENDING REQUESTS
    // Since the AI "Auto Accepted", we must revoke any other pending requests 
    // involving this user to prevent "Double Games".
    if (gameType === 'TOURNAMENT' && tournamentId) {
      for (const [reqId, req] of pendingRequests.entries()) {
        if (
          req.gameType === 'TOURNAMENT' &&
          req.tournamentId === tournamentId &&
          String(req.user._id) === humanPlayerInfo._id
        ) {
          // Notify the OTHER opponent (Human) that this user is now busy
          const otherOpponentClient = clients.get(String(req.opponent._id));
          if (otherOpponentClient) {
            otherOpponentClient.ws.send(
              JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                message: 'Request revoked: Player matched with AI',
                requestId: reqId,
                revoked: true
              }),
            );
          }
          if (req.timeout) clearTimeout(req.timeout);
          pendingRequests.delete(reqId);
          console.log(`[handleAIGameRequest] 🧹 Auto-cleaned pending request ${reqId} because AI game started.`);
        }
      }
    }

    // 8. SEND ACCEPTANCE TO CLIENT
    const { waitTimeout, ...cleanGameState } = gameState;

    // Small delay to simulate "Matching" feel, but state is already locked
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