// @ts-nocheck
import { WebSocket } from 'ws';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import {
  clients,
  gameStates,
  PLAY_TIMEOUT_DURATION,
  playerGameMap,
} from './state';
import { ClientsMap, ExtendedWebSocket, GameState, PlayerData } from './types';
import { endGame } from './handlers/endGame';
import { ObjectId } from 'mongodb';
import { handleUpdateStake } from './handlers/handleUpdateStake';
import { sendGameLostTimeoutNotification } from '@common/firebase/notifications';

interface GameRequest {
  from: string;
  to: string;
  stake: number;
  timestamp: number;
  timeout: NodeJS.Timeout;
}

type PendingRequestsMap = Map<string, GameRequest>;

// Centralized timeout tracking for all game-related timeouts
const activeGameTimeouts = new Map<
  string,
  {
    waitTimeout?: NodeJS.Timeout;
  }
>();

// Utility Functions
interface NotifyExpiryProps {
  requestId: string;
  pendingRequests: PendingRequestsMap;
  clients: ClientsMap;
}

export const notifyExpiry = ({
  requestId,
  pendingRequests,
  clients,
}: NotifyExpiryProps): void => {
  const request = pendingRequests.get(requestId);
  if (!request) return;

  const sender = clients.get(request.from);
  if (sender) {
    sender.ws.send(
      JSON.stringify({
        type: 'GAME_REQUEST_EXPIRED',
        requestId,
      }),
    );
  }
};

export const generateId = (): string => {
  return new ObjectId().toHexString();
};

interface BroadcastToGameProps {
  gameId: string;
  message: any;
}

export const broadcastToGame = ({
  gameId,
  message,
}: BroadcastToGameProps): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  for (const _id of Object.keys(gameState.players)) {
    const client = clients.get(_id);
    if (client && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(message));
    }
  }
};

/**
 * Registers a client (User or AI) to the global clients map.
 */
export const registerClient = (playerData: PlayerData): void => {
  const rawId = playerData._id || playerData.ws?._id;
  const id = rawId ? String(rawId) : undefined;

  if (id) {
    playerData._id = id;
    clients.set(id, playerData);
    if (playerData.ws) {
      playerData.ws._id = id;
    }
  } else {
    console.warn('⚠️ registerClient called without a valid _id');
  }
};

interface SendToClientProps {
  ws: WebSocket;
  message: any;
}

export const sendToClient = ({ ws, message }: SendToClientProps): void => {
  if (ws && typeof ws.send === 'function' && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
};

/**
 * Helper to retrieve DB context from active clients in a game
 */
const getDbFromGame = (gameId: string) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return null;
  // Try to find an online player to get the DB connection from their socket
  for (const pid of Object.keys(gameState.players)) {
    const client = clients.get(pid);
    if (client?.ws?.db) return client.ws.db;
  }
  return null;
};

/**
 * Handles the disconnection of a user.
 */
export const handleDisconnect = async (ws: ExtendedWebSocket) => {
  const _id = ws._id ? String(ws._id) : undefined;
  if (!_id) return;

  const currentSession = clients.get(_id);
  if (currentSession && currentSession.ws !== ws) {
    return;
  }

  console.log(`🔴 Disconnection: ${_id}`);

  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  try {
    if (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CLOSING
    ) {
      ws.terminate();
    }
  } catch (err) {
    console.warn(`Error terminating socket ${_id}`, err);
  }

  const gameId = playerGameMap.get(_id);

  if (gameId) {
    const gameState = gameStates.get(gameId);
    if (gameState) {
      // ✅ NEW: Find the other player
      const otherPlayerId = Object.keys(gameState.players).find(
        (id) => id !== _id
      );

      if (otherPlayerId && gameState.status === 'PLAYING') {
        // ✅ NEW: Award win to the player who didn't disconnect
        console.log(
          `🏆 Player ${_id} disconnected - awarding win to ${otherPlayerId}`
        );
        
        const disconnectedPlayer = gameState.players[_id];
        
        await endGame({
          gameId,
          winner: otherPlayerId,  // The player who stayed connected wins
          loser: { 
            _id: _id,
            stake: disconnectedPlayer.stake 
          },
          reason: 'OPPONENT_DISCONNECTED',
          models: ws.db
        });
        
        clients.delete(_id);
        playerGameMap.delete(_id);
        return; // Exit early - don't start timeout
      }

      // ✅ OLD CODE: Only run if game is not in PLAYING status
      console.log(
        `⏳ User ${_id} disconnected from game ${gameId} - Starting grace period`,
      );
      startTimeout(gameId, ws.db);
      
      broadcastToGame({
        gameId,
        message: {
          type: 'PLAYER_DISCONNECTED',
          disconnectedPlayer: _id,
          gracePeriod: Date.now() + PLAY_TIMEOUT_DURATION,
        },
      });
      if (gameState.players[_id]) {
        gameState.players[_id].status = 'DISCONNECTED';
        gameState.players[_id].disconectedAt = Date.now();
      }
    } else {
      playerGameMap.delete(_id);
    }
    clients.delete(_id);
  } else {
    console.log(`🏠 Lobby user ${_id} disconnected - removing`);
    clients.delete(_id);
    playerGameMap.delete(_id);
    broadcastOnlineUsers();
  }
};


export const clearGameStateTimeouts = (
  gameId: string,
  types: Array<'waitTimeout'> = ['waitTimeout'],
): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  types.forEach((type) => {
    if (gameState[type]) {
      clearTimeout(gameState[type]);
      gameState[type] = null;
    }
  });

  gameStates.set(gameId, gameState);
};

export const clearAllTimeoutsForGame = (gameId: string): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    delete gameState.waitTimeout;
  }

  if (gameState.currentTimeoutId) {
    clearTimeout(gameState.currentTimeoutId);
    delete gameState.currentTimeoutId;
  }

  gameStates.set(gameId, gameState);
};

// ✅ UPDATED: Accepts optional dbContext
export const startTimeout = (gameId: string, dbContext?: any) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  // Resolve DB models
  let db = dbContext || getDbFromGame(gameId);

  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  if (gameState.status === 'GAME_OVER') return;

  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  const timeoutId = generateId();
  gameState.currentTimeoutId = timeoutId;

  const waitTimeout = setTimeout(() => {
    const latestGameState = gameStates.get(gameId);
    if (!latestGameState || latestGameState.currentTimeoutId !== timeoutId)
      return;
    if (latestGameState.status === 'GAME_OVER') return;

    const opponentId = Object.keys(latestGameState.players).find(
      (id) => id !== latestGameState.currentTurn,
    );

    if (!opponentId) return;

    const player = latestGameState.players[latestGameState.currentTurn];
    const _id = String(player._id);
    const stake = player.stake;
    const isAI = player.isAI;

    // ✅ Use resolved DB for notifications and updates
    if (db) {
        const { User, GameSession } = db;
        // Pass User model to notification service
        sendGameLostTimeoutNotification({ _id, isAI }, stake, User);
    } else {
        console.error("⚠️ No DB context found in startTimeout - skipping DB-dependent tasks");
    }

    // Pass db models to endGame
    endGame({
      gameId,
      winner: opponentId,
      loser: { stake, _id },
      reason: 'TIMEOUT',
      models: db // Inject models
    });

    latestGameState.status = 'GAME_OVER';
    latestGameState.waitTimeout = null;
    latestGameState.currentTimeoutId = null;
    gameStates.set(gameId, latestGameState);
    
  }, PLAY_TIMEOUT_DURATION);

  gameState.waitTimeout = waitTimeout;
  gameStates.set(gameId, gameState);
  
};

export const hasActiveTimeouts = (gameId: string): boolean => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (!timeouts) return false;
  return Object.values(timeouts).some((timeout) => timeout !== undefined);
};

export const getActiveTimeoutTypes = (gameId: string): string[] => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (!timeouts) return [];
  return Object.entries(timeouts)
    .filter(([_, timeout]) => timeout !== undefined)
    .map(([type]) => type);
};

interface ValidateStakeParams {
  balance: number;
  userStake: number;
  gameStake: number;
  userId: string;
}

export const validateNewStake = async ({
  balance,
  userStake,
  gameStake,
  userId,
}: ValidateStakeParams) => {
  const levels = [
    { amount: 50, charge: 0, points: 3, name: 'LOSER_PAY' },
    { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' },
  ];

  const client = clients.get(userId);
  const currentClientStake = client?.stake;
  const userLevel = levels.find((level) => level.amount === userStake);

  let chosenStake = null;

  // 1. Check if we should keep the existing Client Stake
  let keepClientStake = false;
  if (currentClientStake) {
    const clientLevel = levels.find(
      (l) => l.amount === currentClientStake.amount,
    );
    if (clientLevel) {
      const isClientAffordable =
        balance >= clientLevel.amount + clientLevel.charge;
      if (isClientAffordable) {
        if (!userLevel || userStake < currentClientStake.amount) {
          keepClientStake = true;
          chosenStake = clientLevel;
        }
      }
    }
  }

  // 2. If not keeping client stake, determine new stake
  if (!keepClientStake) {
    if (userLevel && balance >= userLevel.amount + userLevel.charge) {
      chosenStake = userLevel;
    } else {
      chosenStake = findHighestAffordableStake(levels, balance);
    }
  }

  // 3. Optimization: Skip update if stake hasn't changed
  if (
    currentClientStake &&
    chosenStake &&
    currentClientStake.amount === chosenStake.amount
  ) {
    return chosenStake;
  }

  // 4. Perform Update (Memory + Broadcast)
  if (chosenStake) {
    await handleUpdateStake({
      ws: client?.ws,
      data: {
        _id: userId,
        stake: chosenStake,
      },
    });
  }

  return chosenStake;
};

// Helper function to find the highest stake level the player can afford
export const findHighestAffordableStake = (levels: any[], balance: number) => {
  const affordableLevels = levels.filter(
    (level) => balance >= level.amount + level.charge,
  );

  if (affordableLevels.length === 0) {
    return levels.reduce((lowest, level) =>
      level.amount + level.charge < lowest.amount + lowest.charge
        ? level
        : lowest,
    );
  }

  return affordableLevels.reduce((highest, level) =>
    level.amount + level.charge > highest.amount + highest.charge
      ? level
      : highest,
  );
};

export const sanitizeGameState = (gameState: GameState) => {
  const { waitTimeout, ...rest } = gameState;
  return rest;
};