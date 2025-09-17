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

  // Set turn expiry time
  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;

  gameState.moveTimeout = setTimeout(() => {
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

  gameStates.set(gameId, gameState);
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