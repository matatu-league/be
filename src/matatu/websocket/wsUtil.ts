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
 * Helper to retrieve DB context from active clients in a game.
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
 * Verify if a player is actually connected by checking WebSocket state.
 */
const isPlayerActuallyConnected = (_id: string): boolean => {
  const client = clients.get(_id);
  if (!client || !client.ws) return false;

  const ws = client.ws as ExtendedWebSocket;

  // Being in transit for a ping response does NOT mean the player is disconnected.
  // Only treat as disconnected after 3+ consecutive ping failures or explicit isAlive=false.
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

  // If this socket is no longer the active session for this user, ignore it.
  // This prevents a stale socket disconnect from evicting a freshly reconnected session.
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

        // Only stamp disconnectedAt once — first disconnect time is the authoritative one
        if (!gameState.players[_id].disconnectedAt) {
          gameState.players[_id].disconnectedAt = Date.now();
        }
      }

      // Start the grace period timeout — if the player doesn't reconnect in time,
      // the opponent wins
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

  const db = dbContext || getDbFromGame(gameId);

  // Clear any existing timeout before starting a fresh one to prevent duplicates
  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  if (gameState.status === 'GAME_OVER') return;

  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;

  // Stamp a unique ID so that if startTimeout is called again before this fires,
  // the stale callback can detect it is outdated and bail out immediately
  const timeoutId = generateId();
  gameState.currentTimeoutId = timeoutId;

  const waitTimeout = setTimeout(() => {
    const latestGameState = gameStates.get(gameId);

    // Bail if the game was superseded or already finished
    if (!latestGameState || latestGameState.currentTimeoutId !== timeoutId) return;
    if (latestGameState.status === 'GAME_OVER') return;

    const players = latestGameState.players;
    const playerIds = Object.keys(players);

    // Build a connection snapshot so we make one consistent decision
    const connectionStatus = playerIds.map((pid) => {
      const player = players[pid];
      const isActuallyConnected = player.isAI || isPlayerActuallyConnected(pid);

      return {
        _id: pid,
        actuallyConnected: isActuallyConnected,
        disconnectedAt: player.disconnectedAt,
        isAI: player.isAI,
      };
    });

    const actuallyDisconnected = connectionStatus.filter((p) => !p.actuallyConnected && !p.isAI);

    let winnerId: string;
    let loserId: string;
    let reason: string;

    if (actuallyDisconnected.length === 2) {
      // Both disconnected — the one who disconnected first loses.
      // The one who stayed longer is awarded the win.
      const sortedByDisconnect = [...actuallyDisconnected].sort((a, b) => {
        const timeA = a.disconnectedAt || Date.now();
        const timeB = b.disconnectedAt || Date.now();
        return timeA - timeB;
      });

      loserId = sortedByDisconnect[0]._id;
      winnerId = sortedByDisconnect[1]._id;
      // Use TIMEOUT so endGame properly applies tournament grand prizes
      reason = 'TIMEOUT';
    } else if (actuallyDisconnected.length === 1) {
      // One disconnected, one still online — online player wins
      loserId = actuallyDisconnected[0]._id;
      winnerId = playerIds.find((pid) => pid !== loserId)!;
      reason = 'OPPONENT_DISCONNECTED';
    } else {
      // Both still connected but timer expired — current turn player loses
      loserId = latestGameState.currentTurn;
      winnerId = playerIds.find((pid) => pid !== loserId)!;
      reason = 'TIMEOUT';
    }

    // Guard: if IDs could not be resolved safely, broadcast a fallback error
    // and clean up rather than crashing the timeout callback
    if (!loserId || !winnerId || !players[loserId]) {
      console.error(
        `[Timeout Error] Could not resolve player IDs. Loser: ${loserId}, Winner: ${winnerId}.`,
      );
      // Must broadcast BEFORE deleting game state — broadcastToGame reads from gameStates
      broadcastToGame({
        gameId,
        message: {
          type: 'GAME_OVER',
          data: { gameState: { status: 'GAME_OVER', gameOverState: { reason: 'SERVER_ERROR' } } },
        },
      });
      gameStates.delete(gameId);
      return;
    }

    const loserPlayer = players[loserId];
    const stake = loserPlayer.stake;
    const isAI = loserPlayer.isAI;

    // Fire-and-forget push notification to the loser (non-fatal if it fails)
    if (db) {
      const { User } = db;
      sendGameLostTimeoutNotification({ _id: loserId, isAI }, stake, User);
    }

    // Trigger the full reward + cleanup + broadcast sequence
    endGame({
      gameId,
      winner: winnerId,
      loser: { stake, _id: loserId },
      reason,
      models: db,
    });

    // Mark the game as over in local state so any lingering references see it correctly
    latestGameState.status = 'GAME_OVER';
    latestGameState.waitTimeout = null;
    latestGameState.currentTimeoutId = null;
    gameStates.set(gameId, latestGameState);
  }, PLAY_TIMEOUT_DURATION);

  gameState.waitTimeout = waitTimeout;
  gameStates.set(gameId, gameState);
};

export const hasActiveTimeouts = (gameId: string): boolean => {
  const gameState = gameStates.get(gameId);
  return !!gameState && (!!gameState.waitTimeout || !!gameState.currentTimeoutId);
};

export const getActiveTimeoutTypes = (gameId: string): string[] => {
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

// The canonical set of valid normal-game stake levels.
// These are the ONLY levels used after a game ends — never tournament values.
// Points and charge here are normal-game values, never tournament-era values.
const NORMAL_STAKE_LEVELS = [
  { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' },
  { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
  { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' },
];

export const validateNewStake = async ({
  balance,
  userStake,
  gameStake,
  userId,
}: ValidateStakeParams) => {
  // Cap inputs to the maximum normal-game stake
  if (userStake > 1000) userStake = 1000;
  if (gameStake > 1000) gameStake = 1000;

  const client = clients.get(userId);

  // ✅ FIX: After a tournament ends, the client's active stake still carries
  // tournament-specific charge and points values. We must NEVER reuse that raw
  // stake object — we only extract its `amount` to find the matching canonical
  // normal-game level. This guarantees charge and points are always reset.
  const currentClientStakeAmount = (() => {
    const raw = client?.stake;
    if (!raw || raw.amount == null || raw.amount > 1000) return null;
    return raw.amount;
  })();

  // Resolve the canonical normal-game level that matches the client's current amount (if any)
  const currentClientLevel = currentClientStakeAmount != null
    ? NORMAL_STAKE_LEVELS.find((l) => l.amount === currentClientStakeAmount)
    : null;

  // Resolve the canonical level the user is requesting
  const userLevel = NORMAL_STAKE_LEVELS.find((l) => l.amount === userStake);

  let chosenLevel = null;

  // Selection priority:
  // 1. Keep the client's existing level if it is affordable AND at least as high
  //    as what the user wants — avoids unnecessary stake downgrades
  // 2. Use the user's requested level if they can afford it
  // 3. Fall back to the highest level the player can currently afford
  if (currentClientLevel) {
    const isAffordable = balance >= currentClientLevel.amount + currentClientLevel.charge;
    const isAtLeastAsGood = !userLevel || currentClientLevel.amount >= userLevel.amount;

    if (isAffordable && isAtLeastAsGood) {
      chosenLevel = currentClientLevel;
    }
  }

  if (!chosenLevel) {
    if (userLevel && balance >= userLevel.amount + userLevel.charge) {
      chosenLevel = userLevel;
    } else {
      chosenLevel = findHighestAffordableStake(NORMAL_STAKE_LEVELS, balance);
    }
  }

  // ✅ FIX: The old code compared only `amount` and returned early if it matched,
  // meaning a client with stale tournament charge/points would never get corrected
  // because the amount alone appeared unchanged.
  //
  // Now we do a full three-field equality check (amount + charge + points).
  // If all three match the canonical level exactly, the client is already correct
  // and no update is needed. If any field differs (e.g. tournament charge still set),
  // we proceed to call handleUpdateStake which replaces the entire stake object.
  const clientIsAlreadyCorrect =
    currentClientLevel != null &&
    chosenLevel != null &&
    client?.stake?.amount === chosenLevel.amount &&
    client?.stake?.charge === chosenLevel.charge &&
    client?.stake?.points === chosenLevel.points;

  if (clientIsAlreadyCorrect) {
    return chosenLevel;
  }

  // Push the canonical normal-game stake to the client, replacing any stale tournament values
  if (chosenLevel) {
    await handleUpdateStake({
      ws: client?.ws,
      data: {
        _id: userId,
        stake: chosenLevel,
      },
    });
  }

  return chosenLevel;
};

export const findHighestAffordableStake = (levels: any[], balance: number) => {
  const affordableLevels = levels.filter(
    (level) => balance >= level.amount + level.charge,
  );

  if (affordableLevels.length === 0) {
    // Player cannot afford even the lowest tier — return a free-play placeholder
    // rather than forcing them into debt
    return { amount: 0, charge: 0, points: 0, name: 'FREE_PLAY' };
  }

  return affordableLevels.reduce((highest, level) =>
    level.amount + level.charge > highest.amount + highest.charge ? level : highest,
  );
};

export const sanitizeGameState = (gameState: GameState) => {
  const { waitTimeout, ...rest } = gameState;
  return rest;
};