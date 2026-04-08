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
import { Model } from 'mongoose'; 
import { cleanupOldGames } from '@common/models/GameSession';

interface GameRequest {
  from: string;
  to: string;
  stake: number;
  timestamp: number;
  timeout: NodeJS.Timeout;
}

type PendingRequestsMap = Map<string, GameRequest>;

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
  for (const pid of Object.keys(gameState.players)) {
    const client = clients.get(pid);
    if (client?.ws?.db) return client.ws.db;
  }
  return null;
};

/**
 * Verify if a player is actually connected by checking WebSocket state
 */
const isPlayerActuallyConnected = (_id: string): boolean => {
  const client = clients.get(_id);

  if (!client || !client.ws) return false;

  const ws = client.ws as ExtendedWebSocket;

  // ✅ CRITICAL FIX: Removed `!ws.awaitingPong`. 
  // Being in transit for a ping response does NOT mean the player is disconnected.
  return (
    ws.readyState === WebSocket.OPEN &&
    (ws.pingFailures || 0) < 3 && 
    ws.isAlive !== false 
  );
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
      if (gameState.players[_id]) {
        gameState.players[_id].status = 'DISCONNECTED';

        if (!gameState.players[_id].disconnectedAt) {
          gameState.players[_id].disconnectedAt = Date.now();
        }
      }

      startTimeout(gameId, ws.db);

      broadcastToGame({
        gameId,
        message: {
          type: 'PLAYER_DISCONNECTED',
          disconnectedPlayer: _id,
          gracePeriod: Date.now() + PLAY_TIMEOUT_DURATION,
        },
      });
    } else {
      playerGameMap.delete(_id);
    }
    clients.delete(_id);
  } else {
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

export const startTimeout = (gameId: string, dbContext?: any) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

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
    if (!latestGameState || latestGameState.currentTimeoutId !== timeoutId) return;
    if (latestGameState.status === 'GAME_OVER') return;

    const players = latestGameState.players;
    const playerIds = Object.keys(players);

    const connectionStatus = playerIds.map(pid => {
      const player = players[pid];
      const isActuallyConnected = player.isAI || isPlayerActuallyConnected(pid);

      return {
        _id: pid,
        statusClaim: player.status,
        actuallyConnected: isActuallyConnected,
        disconnectedAt: player.disconnectedAt,
        isAI: player.isAI
      };
    });

    const actuallyDisconnected = connectionStatus.filter(p => !p.actuallyConnected && !p.isAI);

    let winnerId: string;
    let loserId: string;
    let reason: string;

    if (actuallyDisconnected.length === 2) {
      const sortedByDisconnect = actuallyDisconnected.sort((a, b) => {
        const timeA = a.disconnectedAt || Date.now();
        const timeB = b.disconnectedAt || Date.now();
        return timeA - timeB;
      });

      loserId = sortedByDisconnect[0]._id; 
      winnerId = sortedByDisconnect[1]._id; 
      // ✅ CRITICAL FIX: Map to 'TIMEOUT' so endGame.ts properly applies tournament grand prizes
      reason = 'TIMEOUT'; 
    } else if (actuallyDisconnected.length === 1) {
      loserId = actuallyDisconnected[0]._id;
      winnerId = playerIds.find((pid) => pid !== loserId)!;
      reason = 'OPPONENT_DISCONNECTED';
    } else {
      loserId = latestGameState.currentTurn;
      winnerId = playerIds.find((pid) => pid !== loserId)!;
      reason = 'TIMEOUT';
    }

    // ✅ CRITICAL FIX: Guard against null properties crashing the timeout execution
    if (!loserId || !winnerId || !players[loserId]) {
      console.error(`[Timeout Error] Missing player IDs. Loser: ${loserId}, Winner: ${winnerId}. Broadcasting fallback error.`);
      // ✅ FIX: Must broadcast BEFORE deleting the game state, otherwise broadcastToGame finds no players to send to!
      broadcastToGame({
        gameId,
        message: {
          type: 'GAME_OVER',
          data: { gameState: { status: 'GAME_OVER', gameOverState: { reason: 'SERVER_ERROR' } } }
        }
      });
      gameStates.delete(gameId);
      return;
    }

    const loserPlayer = players[loserId];
    const stake = loserPlayer.stake;
    const isAI = loserPlayer.isAI;

    if (db) {
      const { User } = db;
      sendGameLostTimeoutNotification({ _id: loserId, isAI }, stake, User);
    }

    endGame({
      gameId,
      winner: winnerId,
      loser: { stake, _id: loserId },
      reason: reason,
      models: db 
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
  // ✅ FIX: Read directly from gameState, since activeGameTimeouts map was never updated
  const gameState = gameStates.get(gameId);
  return !!gameState && (!!gameState.waitTimeout || !!gameState.currentTimeoutId);
};

export const getActiveTimeoutTypes = (gameId: string): string[] => {
  // ✅ FIX: Read directly from gameState
  const gameState = gameStates.get(gameId);
  const types: string[] = [];
  if (gameState?.waitTimeout) types.push('waitTimeout');
  if (gameState?.currentTimeoutId) types.push('currentTimeoutId');
  return types;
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
  if (userStake > 1000) {
    userStake = 1000;
  }
  
  if (gameStake > 1000) {
    gameStake = 1000;
  }

  const levels = [
    { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' },
  ];

  const client = clients.get(userId);
  let currentClientStake = client?.stake;

  if (currentClientStake && currentClientStake.amount > 1000) {
    currentClientStake = null; 
  }

  const userLevel = levels.find((level) => level.amount === userStake);

  let chosenStake = null;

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

  if (!keepClientStake) {
    if (userLevel && balance >= userLevel.amount + userLevel.charge) {
      chosenStake = userLevel;
    } else {
      chosenStake = findHighestAffordableStake(levels, balance);
    }
  }

  if (
    currentClientStake &&
    chosenStake &&
    currentClientStake.amount === chosenStake.amount
  ) {
    return chosenStake;
  }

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

export const findHighestAffordableStake = (levels: any[], balance: number) => {
  const affordableLevels = levels.filter(
    (level) => balance >= level.amount + level.charge,
  );

  if (affordableLevels.length === 0) {
    // ✅ CRITICAL FIX: Don't force players into debt! 
    // If they can't afford the lowest tier, return a free game placeholder 
    // rather than forcing them into the lowest paid tier anyway.
    return { amount: 0, charge: 0, points: 0, name: 'FREE_PLAY' };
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