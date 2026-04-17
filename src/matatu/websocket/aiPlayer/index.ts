// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import {
  gameStates,
  playerGameMap,
  missedGameResults,
  pendingRequests,
  clients
} from '../state';
import { PlayerInfo, GameStake, WsRequestProps, GameRequest } from '../types';
import { initializeDeck } from '../../utils/cardUtils';
import { encryptJSON } from '../../utils';
import { handleAIMove } from './player';
import { handleMove } from '../handlers/moves';
import { generateId } from '../wsUtil';
import { broadcastOnlineUsers } from '../handlers/broadcastOnlineUsers';


// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// Game expiration constants
const GAME_EXPIRATION_TIME = 30 * 60 * 1000; 
const INACTIVE_GAME_TIME = 5 * 60 * 1000; 
const GC_INTERVAL = 2 * 60 * 1000; 

// ----------------------------------------------------------------------
// 1. CLEANUP & GARBAGE COLLECTION
// ----------------------------------------------------------------------

const cleanupGame = (gameId: string, reason: string = 'cleanup') => {
  const game = gameStates.get(gameId);
  if (!game) return;

  if (game.waitTimeout) clearTimeout(game.waitTimeout);

  Object.keys(game.players).forEach((playerId) => {
    if (playerGameMap.get(playerId) === gameId) {
      playerGameMap.delete(playerId);
    }
    
    // ✅ NEW: If we clean up a game, mark players as free
    const client = clients.get(playerId);
    if (client && !client.isAI) {
        client.inGameWith = undefined;
    }
  });

  gameStates.delete(gameId);

  // ✅ NEW: Update list when games are force-cleaned
  broadcastOnlineUsers(); 
};

const isGameExpired = (game: any): { expired: boolean; reason?: string } => {
  if (!game) return { expired: true, reason: 'game not found' };

  const now = Date.now();
  const gameAge = now - new Date(game.createdAt).getTime();

  if (game.gameOverState) return { expired: true, reason: 'game over' };

  if (['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'].includes(game.status)) {
    return { expired: true, reason: `status: ${game.status}` };
  }

  if (gameAge > GAME_EXPIRATION_TIME) return { expired: true, reason: 'exceeded max age' };

  if (game.lastActionAt) {
    const inactiveTime = now - game.lastActionAt;
    if (inactiveTime > INACTIVE_GAME_TIME && game.status !== 'PLAYING') {
      return { expired: true, reason: 'inactive' };
    }
  }

  return { expired: false };
};

export const runGameGarbageCollection = () => {
  for (const [gameId, game] of gameStates.entries()) {
    const { expired, reason } = isGameExpired(game);
    if (expired) cleanupGame(gameId, reason);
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
    if (!gameState) return;

    const currentPlayer = gameState.players[gameState.currentTurn];

    if (currentPlayer?.isAI && gameState?.status !== 'GAME_OVER') {
      const delay = 500 + Math.floor(Math.random() * 2000);
      await new Promise((resolve) => setTimeout(resolve, delay));

      const moveData = await handleAIMove(gameState);
      await handleMove({ data: moveData });
    }
  } catch (error) {
    console.error(`[manageAIMove] ❌ Error executing AI move:`, error);
  }
};

// ----------------------------------------------------------------------
// 3. MAIN HANDLER: AI GAME REQUEST (WITH DEBUGGING)
// ----------------------------------------------------------------------

export const handleAIGameRequest = async ({
  ws,
  data,
}: WsRequestProps): Promise<void> => {
  
  // 1. VALIDATE DB CONTEXT
  if (!ws.db) {
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Internal Server Error: DB Context missing' }));
  }
  const { User, Tournament, Theme } = ws.db;

  const humanPlayerId = String(ws._id || data.user._id);
  const { gameType, tournamentId } = data;

  if (!humanPlayerId) {
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Player ID required' }));
  }

  // 2. CHECK IF USER IS BUSY
  const existingGameId = playerGameMap.get(humanPlayerId);

  if (existingGameId) {
    const existingGame = gameStates.get(existingGameId);

    if (existingGame) {
      const { expired, reason } = isGameExpired(existingGame);

      if (expired) {
        cleanupGame(existingGameId, reason);
      } else {
        // QUEUE LOGIC
        if (gameType === 'TOURNAMENT') {
          const requestId = generateId();

          const gameRequest: GameRequest = {
            user: { ...data.user, _id: humanPlayerId, isAI: false },
            opponent: { ...data.opponent, isAI: true },
            stake: data.stake,
            tournamentId,
            gameType,
            rules: data.rules,
            timestamp: Date.now(),
            timeout: null,
          };

          pendingRequests.set(requestId, gameRequest);

          return ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
              message: 'Game queued. Will start after current match.',
              data: {
                requestId,
                tournamentId,
                rules: data.rules,
                currentGameId: existingGameId,
                pending: true,
              },
            }),
          );
        }

        return ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Already in an active game',
            data: { gameId: existingGameId },
          }),
        );
      }
    } else {
      playerGameMap.delete(humanPlayerId);
    }
  }

  // Clean up missed results flags
  missedGameResults.delete(humanPlayerId);

  // 3. VALIDATE STAKE
  const stake: GameStake = data.stake;
  if (!stake) {
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Stake is required' }));
  }

  try {
    // 4. FETCH DATA
    const dbUser = await User.findById(humanPlayerId).lean();
    if (!dbUser) {
        return ws.send(JSON.stringify({ type: 'ERROR', message: 'User not found' }));
    }

    const requiredAmount = (stake.amount || 0) + (stake.charge || 0);

    if (dbUser.balance < requiredAmount) {
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'Insufficient balance' }));
    }

    if (!data.opponent || !data.opponent._id) {
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'AI ID missing' }));
    }

    const dbAIUser = await User.findOne({ _id: data.opponent._id, isAI: true }).lean();
    
    if (!dbAIUser) {
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'AI Opponent not found' }));
    }

    if (
      dbAIUser.username === 'Cipher' && 
      ((dbUser.gamesPlayed || 0) > 1 || dbUser.balance < 500 || dbUser.balance > 500)
    ) {
      return ws.send(JSON.stringify({ 
        type: 'ERROR', 
        message: 'Cipher is currently unavailable for matches.' 
      }));
    }

    // 5. INITIALIZE GAME
    const gameInitData = {
      user: dbUser,
      opponent: { ...dbAIUser, ...data.opponent },
      stake: { ...stake, amount: stake.amount },
      gameType,
      tournamentId,
      rules: data.rules,
      models: { User, Tournament, Theme }
    };

    const { gameState } = await initializeDeck(gameInitData);
    gameState.lastActionAt = Date.now();

    // 6. LOCK STATE
    playerGameMap.set(String(dbUser._id), gameState.gameId);
    playerGameMap.set(String(dbAIUser._id), gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // ==========================================
    // ✅ UPDATE HUMAN STATUS & BROADCAST
    // ==========================================
    const humanClient = clients.get(String(dbUser._id));
    if (humanClient) {
        humanClient.inGameWith = String(dbAIUser._id);
    }

    // We do NOT mark the AI as inGameWith so they remain available for other concurrent matches
    
    broadcastOnlineUsers();
    // ==========================================

    // 7. RESPOND TO CLIENT
    const { waitTimeout, ...cleanGameState } = gameState;

    // ✅ UPDATE: Random delay between 2000ms and 4000ms
    const randomDelay = 500 + Math.floor(Math.random() * 500); 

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
    }, randomDelay);

  } catch (error) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Failed to create AI game',
      }),
    );
  }
};