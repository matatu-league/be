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
 * Verify if a player is actually connected by checking WebSocket state
 */
const isPlayerActuallyConnected = (_id: string): boolean => {
  const client = clients.get(_id);
  
  if (!client || !client.ws) return false;
  
  const ws = client.ws as ExtendedWebSocket;
  
  // Check multiple connection indicators
  return (
    ws.readyState === WebSocket.OPEN &&
    !ws.awaitingPong && // Not waiting for pong response
    (ws.pingFailures || 0) < 3 && // Haven't failed multiple pings
    ws.isAlive !== false // Not marked as dead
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
      // Update status FIRST so startTimeout and broadcast see the correct state
      if (gameState.players[_id]) {
        gameState.players[_id].status = 'DISCONNECTED';
        
        // ✅ CRITICAL: Track disconnection timestamp if not already set
        // This ensures the FIRST disconnect time is preserved for dual disconnects
        if (!gameState.players[_id].disconnectedAt) {
          gameState.players[_id].disconnectedAt = Date.now();
          console.log(`[DISCONNECT] ${_id} marked as disconnected at ${gameState.players[_id].disconnectedAt}`);
        }
      }

      // Start the grace period timeout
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

// ✅ UPDATED: Accepts optional dbContext with comprehensive disconnect handling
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

    const players = latestGameState.players;
    const playerIds = Object.keys(players);

    // ✅ CRITICAL: Verify ACTUAL connection status by checking WebSocket state
    // Don't rely solely on player.status - verify against actual socket
    const connectionStatus = playerIds.map(pid => {
      const player = players[pid];
      
      // Check actual WebSocket connection state
      const isActuallyConnected = player.isAI || isPlayerActuallyConnected(pid);
      
      return {
        _id: pid,
        statusClaim: player.status,
        actuallyConnected: isActuallyConnected,
        disconnectedAt: player.disconnectedAt,
        isAI: player.isAI
      };
    });

    console.log(`[TIMEOUT] Connection verification for game ${gameId}:`, 
      connectionStatus.map(s => ({
        id: s._id.substring(0, 8),
        claim: s.statusClaim,
        actual: s.actuallyConnected,
        disconnectTime: s.disconnectedAt
      }))
    );

    // Find all actually disconnected players (excluding AI)
    const actuallyDisconnected = connectionStatus.filter(p => 
      !p.actuallyConnected && !p.isAI
    );

    let winnerId: string;
    let loserId: string;
    let reason: string;

    if (actuallyDisconnected.length === 2) {
      // ✅ CASE 1: BOTH PLAYERS DISCONNECTED
      // The first one to disconnect loses (earliest disconnectedAt timestamp)
      const sortedByDisconnect = actuallyDisconnected.sort((a, b) => {
        const timeA = a.disconnectedAt || Date.now();
        const timeB = b.disconnectedAt || Date.now();
        return timeA - timeB;
      });
      
      loserId = sortedByDisconnect[0]._id; // First to disconnect
      winnerId = sortedByDisconnect[1]._id; // Second to disconnect
      reason = 'DUAL_DISCONNECT_FIRST_LOST';
      
      console.log(`[TIMEOUT] ⚠️ Dual disconnect detected:`);
      console.log(`  - ${loserId.substring(0, 8)} disconnected at ${sortedByDisconnect[0].disconnectedAt} (LOSES)`);
      console.log(`  - ${winnerId.substring(0, 8)} disconnected at ${sortedByDisconnect[1].disconnectedAt} (WINS)`);
      
    } else if (actuallyDisconnected.length === 1) {
      // ✅ CASE 2: ONE PLAYER DISCONNECTED
      // The disconnected player loses
      loserId = actuallyDisconnected[0]._id;
      winnerId = playerIds.find((pid) => pid !== loserId)!;
      reason = 'OPPONENT_DISCONNECTED';
      
      console.log(`[TIMEOUT] 🔌 Single disconnect: ${loserId.substring(0, 8)} is offline, ${winnerId.substring(0, 8)} wins`);
      
    } else {
      // ✅ CASE 3: BOTH CONNECTED (or AI game)
      // Current turn player timed out on their move
      loserId = latestGameState.currentTurn;
      winnerId = playerIds.find((pid) => pid !== loserId)!;
      reason = 'TIMEOUT';
      
      console.log(`[TIMEOUT] ⏰ Turn timeout: ${loserId.substring(0, 8)} failed to play, ${winnerId.substring(0, 8)} wins`);
    }

    // Safety check
    if (!winnerId || !loserId) {
      console.error(`❌ Could not determine winner/loser for game ${gameId}`);
      return;
    }

    const loserPlayer = players[loserId];
    const stake = loserPlayer.stake;
    const isAI = loserPlayer.isAI;

    // ✅ Use resolved DB for notifications and updates
    if (db) {
        const { User } = db;
        // Pass User model to notification service
        sendGameLostTimeoutNotification({ _id: loserId, isAI }, stake, User);
    } else {
        console.error("⚠️ No DB context found in startTimeout - skipping DB-dependent tasks");
    }

    // Pass db models to endGame
    endGame({
      gameId,
      winner: winnerId,
      loser: { stake, _id: loserId },
      reason: reason,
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
  // ✅ ENFORCE STRICT MAX STAKE LIMIT OF 1000
  if (userStake > 1000) {
    userStake = 1000;
  }

  const levels = [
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