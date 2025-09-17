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

export const startTimeout = (gameId: string) => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  const { moveTimeout, waitTimeout, currentTurn, players } = gameState;

  // Clear existing timeouts
  if (moveTimeout) clearTimeout(moveTimeout);
  if (waitTimeout) clearTimeout(waitTimeout);

  gameState.waitTimeout = null;

  // Don't create timeout if in grace period
  if (gameState.gracePeriod?.isPaused) {
    console.log(`⏸️ Move timeout creation blocked - game in grace period`);
    return;
  }

  // Set turn expiry time
  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;

  gameState.moveTimeout = setTimeout(() => {
    const opponentId = Object.keys(players).find((id) => id !== currentTurn);
    if (!opponentId) {
      console.error('No opponent found on timeout');
      return;
    }

    // Don't timeout if in grace period
    if (gameState.gracePeriod?.isPaused) {
      console.log(`⏸️ Move timeout blocked - game in grace period`);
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

  gameStates.set(gameId, gameState);
};

// Grace Period Management Functions
export const startGracePeriod = (gameId: string, playerId: string, duration: number): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  console.log(`🕐 Starting grace period for ${playerId} in game ${gameId}`);

  // Clear existing move timeout
  if (gameState.moveTimeout) {
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

  // Calculate remaining time if it was the disconnected player's turn
  let originalTurnExpiresAt = gameState.turnExpiresAt;
  let pausedMoveTimeRemaining = gameState.pausedMoveTimeRemaining;

  if (gameState.currentTurn === playerId && gameState.turnExpiresAt) {
    const now = Date.now();
    const remainingTime = gameState.turnExpiresAt - now;
    pausedMoveTimeRemaining = Math.max(0, remainingTime);
    console.log(`⏸️ Pausing move timer with ${pausedMoveTimeRemaining}ms remaining`);
  }

  // Set grace period
  gameState.gracePeriod = {
    playerId,
    startTime: Date.now(),
    duration,
    originalTurnExpiresAt,
    isPaused: true
  };

  gameState.pausedMoveTimeRemaining = pausedMoveTimeRemaining;
  gameState.turnExpiresAt = undefined; // Clear turn expiry during grace period
  gameState.status = 'SUSPENDED';

  gameStates.set(gameId, gameState);
  
  // Broadcast game state update to remaining players
  broadcastToGame({
    gameId,
    message: {
      type: 'GRACE_PERIOD_STARTED',
      playerId,
      duration,
      message: `Player disconnected. Grace period: ${duration / 1000}s`
    }
  });
};

export const endGracePeriod = (gameId: string, reconnected: boolean): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState || !gameState.gracePeriod) return;

  const { playerId, originalTurnExpiresAt } = gameState.gracePeriod;
  
  console.log(`🕐 Ending grace period for ${playerId} - Reconnected: ${reconnected}`);

  if (reconnected) {
    // Player reconnected - resume the game
    gameState.status = 'PLAYING';
    
    // Restore move timeout if it was the disconnected player's turn
    if (gameState.currentTurn === playerId && gameState.pausedMoveTimeRemaining) {
      const newTurnExpiresAt = Date.now() + 35000;
      gameState.turnExpiresAt = newTurnExpiresAt;
      
      // Restart move timeout with remaining time
      gameState.moveTimeout = setTimeout(() => {
        const opponentId = Object.keys(gameState.players).find((id) => id !== gameState.currentTurn);
        if (!opponentId) {
          console.error('No opponent found on timeout');
          return;
        }

        const { uid, stake } = gameState.players[gameState.currentTurn];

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
      }, 35000);
      
      console.log(`▶️ Resumed move timer with ${3500}ms remaining`);
    }
    
    broadcastToGame({
      gameId,
      message: {
        type: 'GRACE_PERIOD_ENDED',
        playerId,
        reconnected: true,
        message: `Player reconnected. Game resumed.`
      }
    });
  } else {
    // Grace period expired - handle as disconnection
    console.log(`❌ Grace period expired for ${playerId}`);
    
    broadcastToGame({
      gameId,
      message: {
        type: 'GRACE_PERIOD_EXPIRED',
        playerId,
        message: `Player did not reconnect. Game ending.`
      }
    });
  }

  // Clear grace period data
  gameState.gracePeriod = undefined;
  gameState.pausedMoveTimeRemaining = undefined;
  
  gameStates.set(gameId, gameState);
};

// Helper function to check if game is in grace period
export const isGameInGracePeriod = (gameId: string): boolean => {
  const gameState = gameStates.get(gameId);
  return gameState?.gracePeriod?.isPaused || false;
};

// Helper function to get grace period info
export const getGracePeriodInfo = (gameId: string) => {
  const gameState = gameStates.get(gameId);
  return gameState?.gracePeriod || null;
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