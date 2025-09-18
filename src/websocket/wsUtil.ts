import { WebSocket } from 'ws';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from './state';
import { ClientsMap, ExtendedWebSocket, GameState, PlayerData } from './types';
import { endGame } from './handlers/endGame';
import Prize from '../models/Prize';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';

interface GameRequest {
  from: string;
  to: string;
  stake: number;
  timestamp: number;
  timeout: NodeJS.Timeout;
}

type PendingRequestsMap = Map<string, GameRequest>;

// Centralized timeout tracking for all game-related timeouts
const activeGameTimeouts = new Map<string, {
  moveTimeout?: NodeJS.Timeout;
  waitTimeout?: NodeJS.Timeout;
  disconnectionTimeout?: NodeJS.Timeout;
}>();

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
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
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

  for (const uid of Object.keys(gameState.players)) {
    const client = clients.get(uid);
    if (client) {
      client.ws.send(JSON.stringify(message));
    }
  }
};

export const registerClient = (playerData: PlayerData): void => {
  clients.set(playerData.ws.uid, playerData);
  playerData.ws.uid = playerData.ws.uid;
};

interface SendToClientProps {
  ws: WebSocket;
  message: any;
}

export const sendToClient = ({ ws, message }: SendToClientProps): void => {
  ws.send(JSON.stringify(message));
};

interface HandleDisconnectProps {
  ws: WebSocket & { uid?: string };
  clients: ClientsMap;
}

export const handleDisconnect = async (
  ws: ExtendedWebSocket,
) => {
  if (ws?.uid) {
    clients.delete(ws.uid);
    console.log(`Player ${ws.uid} disconnected`);
    broadcastOnlineUsers();
  }
};

/**
 * Centralized timeout management functions
 */

/**
 * Store a timeout for a specific game and type
 */
export const storeGameTimeout = (
  gameId: string, 
  type: 'moveTimeout' | 'waitTimeout' | 'disconnectionTimeout', 
  timeout: NodeJS.Timeout
): void => {
  if (!activeGameTimeouts.has(gameId)) {
    activeGameTimeouts.set(gameId, {});
  }

  const timeouts = activeGameTimeouts.get(gameId)!;

  // Clear existing timeout of same type
  if (timeouts[type]) {
    clearTimeout(timeouts[type]);
  }

  timeouts[type] = timeout;
};

/**
 * Clear a specific timeout type for a game
 */
export const clearGameTimeout = (
  gameId: string, 
  type: 'moveTimeout' | 'waitTimeout' | 'disconnectionTimeout'
): void => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (timeouts && timeouts[type]) {
    clearTimeout(timeouts[type]);
    delete timeouts[type];
  }
};

/**
 * Clear all timeouts for a specific game
 */
export const clearAllGameTimeouts = (gameId: string): void => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (timeouts) {
    Object.values(timeouts).forEach(timeout => {
      if (timeout) {
        clearTimeout(timeout);
      }
    });
    activeGameTimeouts.delete(gameId);
  }

  console.log(`🧹 Cleared all timeouts for game ${gameId}`);
};

/**
 * Clear specific timeout types from game state and tracking
 */
export const clearGameStateTimeouts = (
  gameId: string, 
  types: Array<'moveTimeout' | 'waitTimeout'> = ['moveTimeout', 'waitTimeout']
): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  types.forEach(type => {
    if (gameState[type]) {
      clearTimeout(gameState[type]);
      gameState[type] = null;
    }
    clearGameTimeout(gameId, type);
  });

  gameStates.set(gameId, gameState);
};

/**
 * Set a disconnection timeout for a game
 */
export const setDisconnectionTimeout = (
  gameId: string, 
  uid: string, 
  duration: number,
  onTimeout: () => Promise<void>
): NodeJS.Timeout => {
  // Clear existing game state timeouts
  clearGameStateTimeouts(gameId);

  const disconnectionTimeout = setTimeout(onTimeout, duration);

  // Store in centralized tracking
  storeGameTimeout(gameId, 'disconnectionTimeout', disconnectionTimeout);

  // Also store in game state for backwards compatibility
  const gameState = gameStates.get(gameId);
  if (gameState) {
    gameState.moveTimeout = disconnectionTimeout;
    gameState.waitTimeout = null;
    gameState.turnExpiresAt = Date.now() + duration;
    gameState.moveTimeLimit = duration;
    gameState.status = 'SUSPENDED';
    gameStates.set(gameId, gameState);
  }

  console.log(`🕐 Disconnection timeout set for ${uid} in game ${gameId} - ${duration / 1000}s`);
  return disconnectionTimeout;
};

/**
 * Clear disconnection timeout and restore normal game flow
 */
export const clearDisconnectionTimeout = (gameId: string): void => {
  clearGameTimeout(gameId, 'disconnectionTimeout');
  
  const gameState = gameStates.get(gameId);
  if (gameState) {
    // Clear the timeout from game state
    if (gameState.moveTimeout) {
      clearTimeout(gameState.moveTimeout);
      gameState.moveTimeout = null;
    }
    
    // Reset game status
    gameState.status = 'PLAYING';
    gameStates.set(gameId, gameState);
  }
};

export const startTimeout = (gameId: string) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  const { currentTurn, players } = gameState;

  // Clear existing timeouts using centralized function
  clearGameStateTimeouts(gameId);

  // Set turn expiry time
  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;

  const moveTimeout = setTimeout(() => {
    const opponentId = Object.keys(players).find((id) => id !== currentTurn);
    if (!opponentId) {
      console.error('No opponent found on timeout');
      return;
    }

    const { uid, stake } = players[currentTurn];

    sendGameLostTimeoutNotification({
      uid,
      stake: stake.amount,
    });

    endGame({
      gameId,
      winner: opponentId,
      loser: { stake, uid },
      reason: 'TIMEOUT',
    });
  }, PLAY_TIMEOUT_DURATION);

  // Store in game state
  gameState.moveTimeout = moveTimeout;
  gameState.waitTimeout = null;
  gameStates.set(gameId, gameState);

  // Store in centralized tracking
  storeGameTimeout(gameId, 'moveTimeout', moveTimeout);
};

/**
 * Check if a game has any active timeouts
 */
export const hasActiveTimeouts = (gameId: string): boolean => {
  const timeouts = activeGameTimeouts.get(gameId);
  if (!timeouts) return false;
  
  return Object.values(timeouts).some(timeout => timeout !== undefined);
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
  hasUsedLife?: boolean;
}

export const validateNewStake = async ({
  balance,
  userStake,
  gameStake,
  hasUsedLife = false,
}: ValidateStakeParams) => {
  const prizeConfig = await Prize.findOne();
  if (!prizeConfig) return null;

  const levels = prizeConfig.levels;

  // If used life, reset to lowest stake level
  if (hasUsedLife) {
    return levels.reduce((lowest, level) =>
      level.amount + level.charge < lowest.amount + lowest.charge
        ? level
        : lowest,
    );
  }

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
  const { moveTimeout, waitTimeout, pausedMoveTimeRemaining, ...rest } = gameState;
  return rest;
};