import { sendGameRequestNotification } from '../../../firebase/notifications';
import User, { UserType } from '../../../models/User';
import { WebSocketMessageType } from '../../../types/messageTypes';
import { getTournamentStakeRequirement } from '../../../utils';
import {
  clients,
  gameStates,
  missedGameResults,
  pendingRequests,
  playerGameMap,
} from '../../state';
import { WsRequestProps } from '../../types';
import { generateId } from '../../wsUtil';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

interface TournamentRequestData {
  user: UserType;
  tournamentId: string;
  stake: {
    amount: number;
    currency: string;
  };
  currentLevel: number;
}

interface TournamentOpponent {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  currentLevel: number;
}

interface PaymentValidation {
  canAfford: boolean;
  reason?: string;
}

/**
 * Utility function to send WebSocket error responses
 */
const sendError = (ws: any, message: string) => {
  ws.send(
    JSON.stringify({
      type: 'ERROR',
      message,
    }),
  );
};

/**
 * Get tournament progress for a user
 */
const getTournamentProgress = (user: any, tournamentId: string) => {
  return user.tournamentProgress?.find(
    (tp) => tp.tournamentId.toString() === tournamentId,
  );
};

/**
 * Validate if user/opponent can afford tournament stake
 */
const validateTournamentPayment = async (
  user: { balance: number },
  tournamentId: string,
  stakeAmount: number,
): Promise<PaymentValidation> => {
  const requiredAmount = await getTournamentStakeRequirement(
    tournamentId,
    stakeAmount,
  );
  const hasInsufficientBalance = user.balance < requiredAmount;
  if (hasInsufficientBalance) {
    return {
      canAfford: false,
      reason: 'Insufficient coins ',
    };
  }

  return {
    canAfford: true,
  };
};

/**
 * Build query conditions for finding tournament opponents
 */
const buildOpponentQuery = (
  userId: string,
  tournamentId: string,
  currentLevel: number,
  opponentsPlayed: any[],
) => {
  const queryConditions: any = {
    _id: { $ne: userId },
    isAI: { $ne: true },
    $and: [
      {
        $or: [
          { 'tournamentProgress.tournamentId': { $ne: tournamentId } },
          { 'tournamentProgress.status': { $ne: 'active' } },
        ],
      },
    ],
  };

  // Exclude already played opponents
  if (opponentsPlayed.length > 0) {
    queryConditions._id = { $nin: opponentsPlayed };
  }

  // Level-based filtering
  if (currentLevel === 1) {
    queryConditions.$and.push({
      $or: [
        { tournamentProgress: { $exists: false } },
        { tournamentProgress: { $size: 0 } },
        {
          $and: [
            { 'tournamentProgress.tournamentId': tournamentId },
            { 'tournamentProgress.currentLevel': { $gte: 1 } },
          ],
        },
      ],
    });
  } else {
    queryConditions.$and.push({
      tournamentProgress: {
        $elemMatch: {
          tournamentId: tournamentId,
          currentLevel: { $gte: currentLevel },
        },
      },
    });
  }

  // Only online users not in game
  const onlineUserIds = Array.from(clients.keys());
  const usersNotInGame = onlineUserIds.filter((_id) => !playerGameMap.has(_id));

  queryConditions._id = {
    $in: usersNotInGame,
    $ne: userId,
  };

  return queryConditions;
};

/**
 * Find eligible opponents for tournament play
 */
async function findTournamentOpponents(
  userId: string,
  tournamentId: string,
  currentLevel: number,
  stakeAmount: number,
): Promise<TournamentOpponent[]> {
  try {
    const userDoc = await User.findOne({ _id: userId });
    if (!userDoc) return [];

    const tournamentProgress = getTournamentProgress(userDoc, tournamentId);
    const opponentsPlayed = tournamentProgress?.opponentsPlayed || [];

    const queryConditions = buildOpponentQuery(
      userId,
      tournamentId,
      currentLevel,
      opponentsPlayed,
    );

    const eligibleOpponents = await User.find(queryConditions)
      .select('_id username avatar balance tournamentProgress')
      .limit(20)
      .lean();

    // Filter by payment ability and map to TournamentOpponent format
    const validOpponents: TournamentOpponent[] = [];

    for (const opponent of eligibleOpponents) {
      const paymentValidation = await validateTournamentPayment(
        opponent,
        tournamentId,
        stakeAmount,
      );

      if (paymentValidation.canAfford) {
        const tournamentData = getTournamentProgress(opponent, tournamentId);

        validOpponents.push({
          _id: opponent._id,
          username: opponent.username,
          avatar: opponent.avatar,
          balance: opponent.balance,
          currentLevel: tournamentData?.currentLevel || 0,
        });
      }
    }

    return validOpponents;
  } catch (error) {
    console.error('Error finding tournament opponents:', error);
    return [];
  }
}

/**
 * Create and store a tournament request
 */
const createTournamentRequest = (
  user: UserType,
  opponent: TournamentOpponent,
  tournamentId: string,
  stake: { amount: number; currency: string },
) => {
  const requestId = generateId();

  const expiryTimeout = setTimeout(() => {
    pendingRequests.delete(requestId);
  }, 10000);

  pendingRequests.set(requestId, {
    user,
    opponent,
    stake,
    tournamentId,
    gameType: GAME_TYPES.TOURNAMENT,
    timestamp: Date.now(),
    timeout: expiryTimeout,
  });

  return requestId;
};

/**
 * Send tournament game request to a single opponent
 */
const sendTournamentRequest = (
  requestId: string,
  user: UserType,
  opponent: TournamentOpponent,
  tournamentId: string,
  stake: { amount: number; currency: string },
) => {
  // Send WebSocket message if opponent is online
  const toPlayer = clients.get(opponent._id);
  if (toPlayer) {
    toPlayer.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST,
        data: {
          requestId,
          tournamentId,
          user,
          opponent,
          stake,
          gameType: GAME_TYPES.TOURNAMENT,
          expiresAt: Date.now() + 10000,
        },
      }),
    );
  }

  // Send push notification
  sendGameRequestNotification({
    _id: user._id,
    requestId,
    stake: stake.amount,
    tournamentId,
    gameType: GAME_TYPES.TOURNAMENT,
  });

  console.log(
    `Tournament request sent to ${opponent.username} (ID: ${requestId})`,
  );
  return requestId;
};

/**
 * Send tournament game requests to multiple opponents
 */
async function sendTournamentRequests(
  user: UserType,
  opponents: TournamentOpponent[],
  tournamentId: string,
  stake: { amount: number; currency: string },
): Promise<string[]> {
  const sentRequestIds: string[] = [];

  for (const opponent of opponents) {
    try {
      const requestId = createTournamentRequest(
        user,
        opponent,
        tournamentId,
        stake,
      );
      const sentId = sendTournamentRequest(
        requestId,
        user,
        opponent,
        tournamentId,
        stake,
      );
      sentRequestIds.push(sentId);
    } catch (error) {
      console.error(
        `Error sending request to opponent ${opponent._id}:`,
        error,
      );
    }
  }

  return sentRequestIds;
}

/**
 * Validate user game state and clean up if needed
 */
const validateAndCleanupUserGameState = (userId: string) => {
  const gameId = playerGameMap.get(userId);
  const game = gameStates.get(gameId);

  if (game?.gameOverState) {
    gameStates.delete(gameId);
  }

  const missed = missedGameResults.get(userId);
  if (missed) {
    missedGameResults.delete(userId);
  }

  return playerGameMap.has(userId);
};

/**
 * Cancel all pending requests for a user
 */
const cancelUserPendingRequests = (
  userId: string,
  excludeRequestId?: string,
) => {
  const userPendingRequests = Array.from(pendingRequests.entries()).filter(
    ([id, req]) => req.user._id === userId && id !== excludeRequestId,
  );

  userPendingRequests.forEach(([id, req]) => {
    if (req.timeout) {
      clearTimeout(req.timeout);
    }
    pendingRequests.delete(id);
  });
};

/**
 * Handle tournament opponent acceptance
 */
export const handleTournamentAcceptance = async ({
  ws,
  data,
}: WsRequestProps) => {
  const { requestId, accepted } = data;
  const request = pendingRequests.get(requestId);

  if (!request) {
    return sendError(ws, 'Tournament request not found or expired');
  }

  // Clear the timeout
  if (request.timeout) {
    clearTimeout(request.timeout);
  }

  if (!accepted) {
    // Opponent declined
    pendingRequests.delete(requestId);

    const requesterClient = clients.get(request.user._id);
    if (requesterClient) {
      requesterClient.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.TOURNAMENT_REQUEST_DECLINED,
          data: {
            requestId,
            opponent: request.opponent,
            message: `${request.opponent.username} declined your tournament request`,
          },
        }),
      );
    }
    return;
  }

  // Opponent accepted - clean up and initialize game
  pendingRequests.delete(requestId);
  cancelUserPendingRequests(request.user._id, requestId);

  // Send acceptance notification to the requesting player
  const requesterClient = clients.get(request.user._id);
  if (requesterClient) {
    requesterClient.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.TOURNAMENT_OPPONENT_ACCEPTED,
        data: {
          requestId,
          opponent: request.opponent,
          tournamentId: request.tournamentId,
          message: `${request.opponent.username} accepted your tournament request!`,
          gameInitializing: true,
        },
      }),
    );
  }

  console.log(
    `Tournament request accepted: ${request.opponent.username} vs ${request.user.username}`,
  );
};

// Export the main functions
export {
  findTournamentOpponents,
  sendTournamentRequests,
  // Export utility functions for potential reuse
  validateTournamentPayment,
  getTournamentProgress,
  sendError,
};
