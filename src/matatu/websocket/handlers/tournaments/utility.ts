// @ts-nocheck
import { Model } from 'mongoose';
import { sendGameRequestNotification } from '@common/services/notificationService'; // ✅ Corrected path
import { UserType } from '@common/models/User'; // Type is fine to import
import { WebSocketMessageType } from '@common/types/messageTypes';
// import { getTournamentStakeRequirement } from '../../../utils'; // ⚠️ Replaced with inline logic to use injected models
import {
  clients,
  gameStates,
  missedGameResults,
  pendingRequests,
  playerGameMap,
} from '../../state';
import { WsRequestProps } from '../../types';
import { generateId, sendToClient } from '../../wsUtil';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// Interface for Injected Models
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
}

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
    (tp: any) => tp.tournamentId.toString() === tournamentId,
  );
};

/**
 * Validate if user/opponent can afford tournament stake
 * ✅ UPDATED: Accepts TournamentModel to query DB
 */
const validateTournamentPayment = async (
  user: { balance: number },
  tournamentId: string,
  stakeAmount: number,
  TournamentModel: Model<any>
): Promise<PaymentValidation> => {
  try {
    const tournament = await TournamentModel.findById(tournamentId);
    if (!tournament) {
      return { canAfford: false, reason: 'Tournament not found' };
    }

    // Logic: If tournament has entry fee (stake), check balance
    const entryFee = tournament.stake?.amount || 0;
    const requiredAmount = entryFee; // Simplify or use specific logic if needed

    const hasInsufficientBalance = user.balance < requiredAmount;
    if (hasInsufficientBalance) {
      return {
        canAfford: false,
        reason: 'Insufficient coins',
      };
    }

    return {
      canAfford: true,
    };
  } catch (error) {
    console.error("Error validating payment:", error);
    return { canAfford: false, reason: 'Validation error' };
  }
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

  // Combine exclusion list with online list
  if (queryConditions._id && queryConditions._id.$nin) {
      const excluded = queryConditions._id.$nin;
      queryConditions._id = {
          $in: usersNotInGame,
          $nin: excluded,
          $ne: userId
      }
  } else {
      queryConditions._id = {
        $in: usersNotInGame,
        $ne: userId,
      };
  }

  return queryConditions;
};

/**
 * Find eligible opponents for tournament play
 * ✅ UPDATED: Accepts models
 */
export async function findTournamentOpponents(
  userId: string,
  tournamentId: string,
  currentLevel: number,
  stakeAmount: number,
  models: GameModels // ✅ Injected
): Promise<TournamentOpponent[]> {
  const { User, Tournament } = models;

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
        Tournament // ✅ Pass Tournament Model
      );

      if (paymentValidation.canAfford) {
        const tournamentData = getTournamentProgress(opponent, tournamentId);

        validOpponents.push({
          _id: opponent._id.toString(),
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
 * ✅ UPDATED: Accepts UserModel
 */
const sendTournamentRequest = (
  requestId: string,
  user: UserType,
  opponent: TournamentOpponent,
  tournamentId: string,
  stake: { amount: number; currency: string },
  UserModel: Model<any>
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
  // ✅ Pass UserModel to notification service
  sendGameRequestNotification({
    _id: user._id.toString(),
    requestId,
    stake: { amount: stake.amount } as any,
    tournamentId,
    gameType: GAME_TYPES.TOURNAMENT,
  }, UserModel);

  return requestId;
};

/**
 * Send tournament game requests to multiple opponents
 * ✅ UPDATED: Accepts UserModel
 */
export async function sendTournamentRequests(
  user: UserType,
  opponents: TournamentOpponent[],
  tournamentId: string,
  stake: { amount: number; currency: string },
  UserModel: Model<any>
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
        UserModel // ✅ Pass Model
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

    const requesterClient = clients.get(request.user._id.toString());
    if (requesterClient) {
      requesterClient.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED, // Using specific type if available, else generic declined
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
  // Note: Actual game init usually happens when the original requester confirms via 'GAME_REQUEST_ACCEPTED'
  // or if we want to auto-start here, we would call handleGameRequestAccepted logic.
  // For now, we notify the requester that opponent accepted.
  
  pendingRequests.delete(requestId);
  // cancelUserPendingRequests(request.user._id, requestId); // Helper needed if multiple pending

  // Send acceptance notification to the requesting player
  const requesterClient = clients.get(request.user._id.toString());
  if (requesterClient) {
    requesterClient.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_ACCEPTED, // Or TOURNAMENT_OPPONENT_ACCEPTED if custom type
        data: {
          requestId,
          opponent: request.opponent,
          tournamentId: request.tournamentId,
          message: `${request.opponent.username} accepted your tournament request!`,
          gameInitializing: true,
          // Re-send original request data so client can trigger 'handleGameRequestAccepted' flow if needed
          ...request 
        },
      }),
    );
  }
};

/**
 * 🚀 MAIN HANDLER: Called by wsHandler.ts
 */
export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  // ✅ EXTRACT MODELS
  if (!ws.db) {
    return sendError(ws, "Internal Error: Database context missing");
  }
  const { User, Tournament } = ws.db;

  const { tournamentId, stake, currentLevel } = data;
  const userId = ws._id;

  if (!userId || !tournamentId) {
    return sendError(ws, "Invalid request parameters");
  }

  try {
    const user = await User.findById(userId).lean();
    if (!user) return sendError(ws, "User not found");

    // 1. Find Opponents
    const opponents = await findTournamentOpponents(
      userId, 
      tournamentId, 
      currentLevel || 1, 
      stake?.amount || 0,
      { User, Tournament } // ✅ Pass models
    );

    if (opponents.length === 0) {
      return ws.send(JSON.stringify({
        type: "TOURNAMENT_OPPONENTS_FOUND",
        data: { opponents: [], message: "No eligible opponents found nearby." }
      }));
    }

    // 2. Send Requests (Limit to top 5 to avoid spam)
    const topOpponents = opponents.slice(0, 5);
    await sendTournamentRequests(
      user, 
      topOpponents, 
      tournamentId, 
      stake || { amount: 0, currency: 'UGX' },
      User // ✅ Pass User model
    );

    ws.send(JSON.stringify({
      type: "TOURNAMENT_OPPONENTS_FOUND",
      data: { 
        opponents: topOpponents, 
        message: `Request sent to ${topOpponents.length} players.` 
      }
    }));

  } catch (error) {
    console.error("Handle Tournament Request Error:", error);
    sendError(ws, "Failed to process tournament request");
  }
};

// Export the main functions
export {
  validateTournamentPayment,
  getTournamentProgress,
  sendError,
};