import { WebSocket } from 'ws';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from './state';
import { ClientsMap, ExtendedWebSocket, GameState, PlayerData } from './types';
import { endGame } from './handlers/endGame';
import Prize from '../models/Prize';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { ObjectId } from 'mongodb';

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
    moveTimeout?: NodeJS.Timeout;
    waitTimeout?: NodeJS.Timeout;
    disconnectionTimeout?: NodeJS.Timeout;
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

export const handleDisconnect = async (ws: ExtendedWebSocket) => {
  if (ws?.uid) {
    clients.delete(ws.uid);
    console.log(`Player ${ws.uid} disconnected`);
    broadcastOnlineUsers();
  }
};

export const clearGameStateTimeouts = (
  gameId: string,
  types: Array<'moveTimeout' | 'waitTimeout'> = ['moveTimeout', 'waitTimeout'],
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

/**
 * Set a disconnection timeout for a game
 */
export const setDisconnectionTimeout = (
  gameId: string,
  uid: string,
  duration: number,
  onTimeout: () => Promise<void>,
): NodeJS.Timeout => {
  // Clear existing game state timeouts
  clearGameStateTimeouts(gameId);

  const disconnectionTimeout = setTimeout(onTimeout, duration);
  const gameState = gameStates.get(gameId);

  startTimeout(gameId);

  // Also store in game state for backwards compatibility

  if (gameState) {
    gameState.moveTimeout = disconnectionTimeout;
    gameState.waitTimeout = null;
    gameState.turnExpiresAt = Date.now() + duration;
    gameState.status = 'SUSPENDED';
    gameStates.set(gameId, gameState);
  }

  console.log(
    `🕐 Disconnection timeout set for ${uid} in game ${gameId} - ${
      duration / 1000
    }s`,
  );
  return disconnectionTimeout;
};

export const startTimeout = (gameId: string) => {
  const gameState = gameStates.get(gameId);
  console.log('====GAMESATES', gameStates);

  if (!gameState) return;

  const { currentTurn, players } = gameState;

  // Clear any existing moveTimeout
  if (gameState.moveTimeout) {
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

  // Only start timeout if game is active
  if (gameState.status === 'GAME_OVER') return;

  // Set turn expiry timestamp
  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;

  // Start new moveTimeout
  const moveTimeout = setTimeout(() => {
    // Prevent duplicate endGame execution
    if (gameState.status === 'GAME_OVER') return;

    const opponentId = Object.keys(players).find((id) => id !== currentTurn);
    if (!opponentId) {
      console.error('No opponent found on timeout');
      return;
    }

    console.log('=====currentTurn==', players, currentTurn);

    const { uid, stake } = players[currentTurn];

    // Notify player about lost timeout
    sendGameLostTimeoutNotification({
      uid,
      stake: stake,
    });

    // End the game
    console.log('======LOST FROM moveTimeout');
    endGame({
      gameId,
      winner: opponentId,
      loser: { stake, uid },
      reason: 'TIMEOUT',
    });

    // Mark the game as over
    gameState.status = 'GAME_OVER';
    gameState.moveTimeout = null;
    gameStates.set(gameId, gameState);
  }, PLAY_TIMEOUT_DURATION);

  // Store timeout in gameState
  gameState.moveTimeout = moveTimeout;
  gameStates.set(gameId, gameState);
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
  const { moveTimeout, waitTimeout, pausedMoveTimeRemaining, ...rest } =
    gameState;
  return rest;
};
