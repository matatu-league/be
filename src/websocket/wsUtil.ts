// @ts-nocheck
import { WebSocket } from 'ws';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from './state';
import { ClientsMap, ExtendedWebSocket, GameState, PlayerData } from './types';
import { endGame } from './handlers/endGame';
import Prize from '../models/Prize';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { ObjectId } from 'mongodb';
import { updateGameSession } from '../models/GameSession';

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
    if (client) {
      client.ws.send(JSON.stringify(message));
    }
  }
};

/**
 * Registers a client (User or AI) to the global clients map.
 * ⚡️ UPDATED: Uses playerData._id as source of truth to support AI mocks.
 */
export const registerClient = (playerData: PlayerData): void => {
  // Prioritize the explicit _id from data, fallback to ws._id if necessary
  const id = playerData._id || playerData.ws?._id;

  if (id) {
    // 1. Add to Global Map
    clients.set(id, playerData);
    
    // 2. Ensure WS object has the ID attached (critical for message handling)
    if (playerData.ws) {
      playerData.ws._id = id;
    }
  } else {
    console.warn("⚠️ registerClient called without a valid _id");
  }
};

interface SendToClientProps {
  ws: WebSocket;
  message: any;
}

export const sendToClient = ({ ws, message }: SendToClientProps): void => {
  // Simple check to ensure we don't crash on closed sockets or mocks
  if (ws && typeof ws.send === 'function' && ws.readyState === 1) { // 1 = OPEN
    ws.send(JSON.stringify(message));
  }
};

interface HandleDisconnectProps {
  ws: WebSocket & { _id?: string };
  clients: ClientsMap;
}

export const handleDisconnect = async (ws: ExtendedWebSocket) => {
  if (ws?._id) {
    clients.delete(ws._id);
    console.log(`Player ${ws._id} disconnected`);
    // Broadcast update to remaining users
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

  console.log(`🧹 Cleared all timeouts for game ${gameId}`);
};

export const startTimeout = (gameId: string) => {
  const gameState = gameStates.get(gameId);

  if (!gameState) return;

  // Clear any existing waitTimeout
  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  // Only start timeout if game is active
  if (gameState.status === 'GAME_OVER') return;

  // Set turn expiry timestamp
  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;

  // Generate a unique timeout ID to track this specific timeout
  const timeoutId = generateId();
  gameState.currentTimeoutId = timeoutId;

  // Start new waitTimeout
  const waitTimeout = setTimeout(() => {
    // Re-fetch the latest game state to avoid stale closure issues
    const latestGameState = gameStates.get(gameId);

    // Check if this timeout is still the active one
    if (!latestGameState || latestGameState.currentTimeoutId !== timeoutId) {
      return;
    }

    // Prevent duplicate endGame execution
    if (latestGameState.status === 'GAME_OVER') {
      console.log(`Timeout ${timeoutId} cancelled - game already over`);
      return;
    }

    const opponentId = Object.keys(latestGameState.players).find(
      (id) => id !== latestGameState.currentTurn,
    );

    if (!opponentId) {
      console.error('No opponent found on timeout');
      return;
    }

    const { _id, stake, isAI } = latestGameState.players[latestGameState.currentTurn];

    // Notify player about lost timeout
    sendGameLostTimeoutNotification({_id, isAI}, stake);

    endGame({
      gameId,
      winner: opponentId,
      loser: { stake, _id },
      reason: 'TIMEOUT',
    });

    // Mark the game as over and clear timeout tracking
    latestGameState.status = 'GAME_OVER';
    latestGameState.waitTimeout = null;
    latestGameState.currentTimeoutId = null;
    gameStates.set(gameId, latestGameState);
    updateGameSession(gameState).catch((err) => {
      console.error('Failed to persist game state:', err);
    });
  }, PLAY_TIMEOUT_DURATION);

  // Store timeout in gameState
  gameState.waitTimeout = waitTimeout;
  gameStates.set(gameId, gameState);
  updateGameSession(gameState).catch((err) => {
    console.error('Failed to persist game state:', err);
  });
};
/**
 * Check if a game has any active timeouts
 */
export const hasActiveTimeouts = (gameId: string): boolean => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (!timeouts) return false;

  return Object.values(timeouts).some((timeout) => timeout !== undefined);
};

/**
 * Get active timeout types for a game
 */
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
}

export const validateNewStake = async ({
  balance,
  userStake,
  gameStake,
}: ValidateStakeParams) => {
  const prizeConfig = await Prize.findOne();
  if (!prizeConfig) return null;

  const levels = prizeConfig.levels;

  // Find game stake level
  const gameLevel = levels.find((level) => level.amount === gameStake);
  if (gameLevel && balance >= gameLevel.amount + gameLevel.charge) {
    return gameLevel; // Keep gameStake if valid and affordable
  }

  // Find user's current stake level
  const userLevel = levels.find((level) => level.amount === userStake);
  if (userLevel && balance >= userLevel.amount + userLevel.charge) {
    return userLevel; // Fallback to userStake if valid and affordable
  }

  // Neither gameStake nor userStake is affordable or valid, find highest affordable or default to smallest
  return findHighestAffordableStake(levels, balance);
};

// Helper function to find the highest stake level the player can afford
// If no level is affordable, return the smallest level
export const findHighestAffordableStake = (levels: any[], balance: number) => {
  const affordableLevels = levels.filter(
    (level) => balance >= level.amount + level.charge,
  );

  if (affordableLevels.length === 0) {
    // Return the smallest level if none are affordable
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