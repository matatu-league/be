import { sendGameRequestNotification } from '../../../firebase/notifications';
import User, { UserType } from '../../../models/User';
import { WebSocketMessageType } from '../../../types/messageTypes';
import { getTournamentStakeRequirement } from '../../../utils';
import { clients, gameStates, missedGameResults, pendingRequests, playerGameMap } from '../../state';
import { WsRequestProps } from '../../types';
import { generateId } from '../../wsUtil';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE'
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
  uid: string;
  username: string;
  avatar: number;
  balance: number;
  lives: number;
  currentLevel: number;
  hasUsedLife?: boolean;
}

interface PaymentValidation {
  canAfford: boolean;
  hasUsedLife: boolean;
  reason?: string;
}

/**
 * Utility function to send WebSocket error responses
 */
const sendError = (ws: any, message: string) => {
  ws.send(JSON.stringify({
    type: 'ERROR',
    message,
  }));
};

/**
 * Get tournament progress for a user
 */
const getTournamentProgress = (user: any, tournamentId: string) => {
  return user.tournamentProgress?.find(
    tp => tp.tournamentId.toString() === tournamentId
  );
};

/**
 * Validate if user/opponent can afford tournament stake
 */
const validateTournamentPayment = async (
  user: { balance: number; lives: number },
  tournamentId: string,
  stakeAmount: number
): Promise<PaymentValidation> => {
  const requiredAmount = await getTournamentStakeRequirement(tournamentId, stakeAmount);
  const isLifeValid = stakeAmount === 25;
  const hasInsufficientBalance = user.balance < requiredAmount;
  const canUseLife = isLifeValid && user.lives > 0;

  if (hasInsufficientBalance && !canUseLife) {
    return {
      canAfford: false,
      hasUsedLife: false,
      reason: "Insufficient coins or lives"
    };
  }

  return {
    canAfford: true,
    hasUsedLife: hasInsufficientBalance && canUseLife
  };
};

/**
 * Build query conditions for finding tournament opponents
 */
const buildOpponentQuery = (
  userId: string,
  tournamentId: string,
  currentLevel: number,
  opponentsPlayed: any[]
) => {
  const queryConditions: any = {
    uid: { $ne: userId },
    isAI: { $ne: true },
    $and: [
      {
        $or: [
          { 'tournamentProgress.tournamentId': { $ne: tournamentId } },
          { 'tournamentProgress.status': { $ne: 'active' } }
        ]
      }
    ]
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
            { 'tournamentProgress.currentLevel': { $gte: 1 } }
          ]
        }
      ]
    });
  } else {
    queryConditions.$and.push({
      tournamentProgress: {
        $elemMatch: {
          tournamentId: tournamentId,
          currentLevel: { $gte: currentLevel }
        }
      }
    });
  }

  // Only online users not in game
  const onlineUserIds = Array.from(clients.keys());
  const usersNotInGame = onlineUserIds.filter(uid => !playerGameMap.has(uid));

  queryConditions.uid = { 
    $in: usersNotInGame,
    $ne: userId 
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
  stakeAmount: number
): Promise<TournamentOpponent[]> {
  try {
    const userDoc = await User.findOne({ uid: userId });
    if (!userDoc) return [];

    const tournamentProgress = getTournamentProgress(userDoc, tournamentId);
    const opponentsPlayed = tournamentProgress?.opponentsPlayed || [];

    const queryConditions = buildOpponentQuery(userId, tournamentId, currentLevel, opponentsPlayed);

    const eligibleOpponents = await User.find(queryConditions)
      .select('uid username avatar balance lives tournamentProgress')
      .limit(20)
      .lean();

    // Filter by payment ability and map to TournamentOpponent format
    const validOpponents: TournamentOpponent[] = [];
    
    for (const opponent of eligibleOpponents) {
      const paymentValidation = await validateTournamentPayment(opponent, tournamentId, stakeAmount);
      
      if (paymentValidation.canAfford) {
        const tournamentData = getTournamentProgress(opponent, tournamentId);
        
        validOpponents.push({
          uid: opponent.uid,
          username: opponent.username,
          avatar: opponent.avatar,
          balance: opponent.balance,
          lives: opponent.lives,
          currentLevel: tournamentData?.currentLevel || 0,
          hasUsedLife: paymentValidation.hasUsedLife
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
  stake: { amount: number; currency: string }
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
  stake: { amount: number; currency: string }
) => {
  // Send WebSocket message if opponent is online
  const toPlayer = clients.get(opponent.uid);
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
      })
    );
  }

  // Send push notification
  sendGameRequestNotification({
    uid: user.uid,
    requestId,
    stake: stake.amount,
    tournamentId,
    gameType: GAME_TYPES.TOURNAMENT,
  });

  console.log(`Tournament request sent to ${opponent.username} (ID: ${requestId})`);
  return requestId;
};

/**
 * Send tournament game requests to multiple opponents
 */
async function sendTournamentRequests(
  user: UserType,
  opponents: TournamentOpponent[],
  tournamentId: string,
  stake: { amount: number; currency: string }
): Promise<string[]> {
  const sentRequestIds: string[] = [];

  for (const opponent of opponents) {
    try {
      const requestId = createTournamentRequest(user, opponent, tournamentId, stake);
      const sentId = sendTournamentRequest(requestId, user, opponent, tournamentId, stake);
      sentRequestIds.push(sentId);
    } catch (error) {
      console.error(`Error sending request to opponent ${opponent.uid}:`, error);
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
 * Handle tournament game request - main function
 */
export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  const { user, tournamentId, stake } = data as TournamentRequestData;

  try {
    // Validate user is not already in a game
    if (validateAndCleanupUserGameState(user.uid)) {
      return sendError(ws, 'You are already in a game');
    }

    // Get user document and tournament progress
    const userDoc = await User.findOne({ uid: user.uid });
    if (!userDoc) {
      return sendError(ws, 'User not found');
    }

    const tournamentProgress = getTournamentProgress(userDoc, tournamentId);
    const currentLevel = tournamentProgress?.currentLevel || 1;

    // Validate user can afford the stake
    const paymentValidation = await validateTournamentPayment(user, tournamentId, stake.amount);
    if (!paymentValidation.canAfford) {
      return sendError(ws, "You don't have enough coins or lives to join this tournament");
    }

    if (paymentValidation.hasUsedLife) {
      user.hasUsedLife = true;
    }

    // Find eligible opponents
    const eligibleOpponents = await findTournamentOpponents(
      user.uid,
      tournamentId,
      currentLevel,
      stake.amount
    );

    if (eligibleOpponents.length === 0) {
      return sendError(ws, 'No eligible opponents found for this tournament level');
    }

    // Send requests to all eligible opponents
    const sentRequestIds = await sendTournamentRequests(
      user,
      eligibleOpponents,
      tournamentId,
      stake
    );

    if (sentRequestIds.length === 0) {
      return sendError(ws, 'Failed to send tournament requests');
    }

    // Notify the requesting user
    ws.send(JSON.stringify({
      type: WebSocketMessageType.TOURNAMENT_REQUESTS_SENT,
      data: {
        message: `Tournament requests sent to ${sentRequestIds.length} opponents`,
        requestIds: sentRequestIds,
        opponentsCount: sentRequestIds.length,
        tournamentId,
        currentLevel,
      },
    }));

    console.log(`Tournament requests sent: ${sentRequestIds.length} requests for user ${user.username}`);

  } catch (error) {
    console.error('Error handling tournament request:', error);
    sendError(ws, 'Failed to process tournament request');
  }
};

/**
 * Cancel all pending requests for a user
 */
const cancelUserPendingRequests = (userId: string, excludeRequestId?: string) => {
  const userPendingRequests = Array.from(pendingRequests.entries())
    .filter(([id, req]) => req.user.uid === userId && id !== excludeRequestId);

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
export const handleTournamentAcceptance = async ({ ws, data }: WsRequestProps) => {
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
    
    const requesterClient = clients.get(request.user.uid);
    if (requesterClient) {
      requesterClient.ws.send(JSON.stringify({
        type: WebSocketMessageType.TOURNAMENT_REQUEST_DECLINED,
        data: {
          requestId,
          opponent: request.opponent,
          message: `${request.opponent.username} declined your tournament request`,
        },
      }));
    }
    return;
  }

  // Opponent accepted - clean up and initialize game
  pendingRequests.delete(requestId);
  cancelUserPendingRequests(request.user.uid, requestId);

  // Send acceptance notification to the requesting player
  const requesterClient = clients.get(request.user.uid);
  if (requesterClient) {
    requesterClient.ws.send(JSON.stringify({
      type: WebSocketMessageType.TOURNAMENT_OPPONENT_ACCEPTED,
      data: {
        requestId,
        opponent: request.opponent,
        tournamentId: request.tournamentId,
        message: `${request.opponent.username} accepted your tournament request!`,
        gameInitializing: true,
      },
    }));
  }

  console.log(`Tournament request accepted: ${request.opponent.username} vs ${request.user.username}`);
};

// Export the main functions
export {
  findTournamentOpponents,
  sendTournamentRequests,
  handleTournamentRequest,
  handleTournamentAcceptance,
  // Export utility functions for potential reuse
  validateTournamentPayment,
  getTournamentProgress,
  sendError
};