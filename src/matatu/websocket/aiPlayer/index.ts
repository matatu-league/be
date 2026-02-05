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
    // (Though usually handleGameOver does this, this is a safety net for forced cleanup)
    const client = clients.get(playerId);
    if (client && !client.isAI) {
        // Refactor: Reset string property instead of boolean
        client.inGameWith = undefined;
    }
  });

  gameStates.delete(gameId);
  console.log(`[cleanupGame] 🧹 Game ${gameId} cleaned up. Reason: ${reason}`);
  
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
  
  console.log(`[AI-DEBUG] 🚀 Received AI Game Request`, { 
      gameType: data.gameType, 
      tournamentId: data.tournamentId, 
      userId: ws._id || data.user?._id 
  });

  // 1. VALIDATE DB CONTEXT
  if (!ws.db) {
    console.error(`[AI-DEBUG] ❌ DB Context Missing on WS`);
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Internal Server Error: DB Context missing' }));
  }
  const { User, Tournament, Theme } = ws.db;

  const humanPlayerId = String(ws._id || data.user._id);
  const { gameType, tournamentId } = data;

  if (!humanPlayerId) {
    console.error(`[AI-DEBUG] ❌ Human Player ID missing in request`);
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Player ID required' }));
  }

  console.log(`[AI-DEBUG] 🔍 Checking if User ${humanPlayerId} is busy...`);

  // 2. CHECK IF USER IS BUSY
  const existingGameId = playerGameMap.get(humanPlayerId);

  if (existingGameId) {
    console.log(`[AI-DEBUG] ⚠️ User found in existing game map: ${existingGameId}`);
    const existingGame = gameStates.get(existingGameId);

    if (existingGame) {
      const { expired, reason } = isGameExpired(existingGame);

      if (expired) {
        console.log(`[AI-DEBUG] 🧹 Existing game ${existingGameId} expired (${reason}). Cleaning up.`);
        cleanupGame(existingGameId, reason);
      } else {
        // QUEUE LOGIC
        if (gameType === 'TOURNAMENT') {
          console.log(`[AI-DEBUG] ⏳ User busy. Queuing Tournament match vs AI.`);
          const requestId = generateId();

          const gameRequest: GameRequest = {
            user: { ...data.user, _id: humanPlayerId, isAI: false },
            opponent: { ...data.opponent, isAI: true },
            stake: data.stake,
            tournamentId,
            gameType,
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
                currentGameId: existingGameId,
                pending: true,
              },
            }),
          );
        }

        console.error(`[AI-DEBUG] ❌ User busy in non-expired game. Request Rejected.`);
        return ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Already in an active game',
            data: { gameId: existingGameId },
          }),
        );
      }
    } else {
      console.log(`[AI-DEBUG] 🛠 Found stale map entry for ${humanPlayerId}. Removing.`);
      playerGameMap.delete(humanPlayerId);
    }
  }

  // Clean up missed results flags
  missedGameResults.delete(humanPlayerId);

  // 3. VALIDATE STAKE
  const stake: GameStake = data.stake;
  if (!stake) {
    console.error(`[AI-DEBUG] ❌ Stake object missing`);
    return ws.send(JSON.stringify({ type: 'ERROR', message: 'Stake is required' }));
  }

  try {
    // 4. FETCH DATA
    console.log(`[AI-DEBUG] 📡 Fetching User & AI data from DB...`);
    const dbUser = await User.findById(humanPlayerId).lean();
    if (!dbUser) {
        console.error(`[AI-DEBUG] ❌ User ${humanPlayerId} not found in DB`);
        return ws.send(JSON.stringify({ type: 'ERROR', message: 'User not found' }));
    }

    const requiredAmount = (stake.amount || 0) + (stake.charge || 0);
    console.log(`[AI-DEBUG] 💰 Balance Check: Has ${dbUser.balance}, Needs ${requiredAmount}`);
    
    if (dbUser.balance < requiredAmount) {
      console.error(`[AI-DEBUG] ❌ Insufficient Balance`);
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'Insufficient balance' }));
    }

    if (!data.opponent || !data.opponent._id) {
      console.error(`[AI-DEBUG] ❌ Opponent ID missing in data`);
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'AI ID missing' }));
    }

    console.log(`[AI-DEBUG] 🤖 Fetching AI User: ${data.opponent._id}`);
    const dbAIUser = await User.findOne({ _id: data.opponent._id, isAI: true }).lean();
    
    if (!dbAIUser) {
      console.error(`[AI-DEBUG] ❌ AI User not found or isAI flag missing`);
      return ws.send(JSON.stringify({ type: 'ERROR', message: 'AI Opponent not found' }));
    }

    // 5. INITIALIZE GAME
    console.log(`[AI-DEBUG] 🎲 Initializing Deck...`);
    const gameInitData = {
      user: dbUser,
      opponent: { ...dbAIUser, ...data.opponent },
      stake: { ...stake, amount: stake.amount },
      gameType,
      tournamentId,
      models: { User, Tournament, Theme }
    };

    const { gameState } = await initializeDeck(gameInitData);
    gameState.lastActionAt = Date.now();
    console.log(`[AI-DEBUG] ✅ Deck Initialized. GameID: ${gameState.gameId}`);

    // 6. LOCK STATE
    playerGameMap.set(String(dbUser._id), gameState.gameId);
    playerGameMap.set(String(dbAIUser._id), gameState.gameId);
    gameStates.set(gameState.gameId, gameState);
    console.log(`[AI-DEBUG] 🔒 State Locked. Map set for User & AI.`);

    // ==========================================
    // ✅ NEW: UPDATE HUMAN STATUS & BROADCAST
    // ==========================================
    const humanClient = clients.get(String(dbUser._id));
    if (humanClient) {
        // Refactor: Set string instead of boolean
        humanClient.inGameWith = String(dbAIUser._id);
        console.log(`[AI-DEBUG] 👤 Marked Human User ${dbUser._id} as inGameWith ${dbAIUser._id}.`);
    }

    // NOTE: We do NOT mark the AI as inGameWith. 
    // They remain "Available" (rank 2) or however logic handles them, 
    // while the human moves to "In Game" (rank 3).
    
    broadcastOnlineUsers(); // Trigger list update
    // ==========================================

    // 7. RESPOND TO CLIENT
    const { waitTimeout, ...cleanGameState } = gameState;

    setTimeout(() => {
      console.log(`[AI-DEBUG] 📤 Sending GAME_REQUEST_ACCEPTED to Client`);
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
    }, 500);

  } catch (error) {
    console.error(`[AI-DEBUG] ❌ CRITICAL ERROR in handleAIGameRequest:`, error);
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Failed to create AI game',
      }),
    );
  }
};