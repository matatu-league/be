// @ts-nocheck
import { Model } from 'mongoose';
// import { sendGameRequestNotification } from '@common/services/notificationService';
import { WebSocketMessageType } from '@common/types/messageTypes';
import {
  clients,
  gameStates,
  missedGameResults,
  pendingRequests,
  playerGameMap,
} from '../../state';
import { WsRequestProps, GameStake } from '../../types';
import { generateId } from '../../wsUtil';
// import { handleAIGameRequest } from '../aiPlayer'; // Import AI Handler
import { sendGameRequestNotification } from '@common/firebase/notifications';
import { handleAIGameRequest } from '@matatu/websocket/aiPlayer';

// Configuration
const allowAIUsers = false;

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// --- INTERFACES ---

// Interface for Injected Models
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  GameSession: Model<any>;
  Prize: Model<any>;
  AppVersion: Model<any>;
}

interface BroadcastRequest {
  requesterId: string;
  tournamentId: string;
  sentRequestIds: string[];
  isCompleted: boolean;
  timeout: NodeJS.Timeout;
}

interface TournamentOpponent {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  currentLevel: number;
  isAI?: boolean;
}

interface UserWithTournamentData {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  isAI?: boolean;
  tournamentProgress?: Array<{
    tournamentId: string;
    currentLevel: number;
    status: string;
    opponentsPlayed: string[];
  }>;
}

interface TournamentData {
  _id: string;
  name: string;
  type: string;
  userId?: string;
  allowedUsers?: string[];
  levels: number;
  levelNames: string[];
  matchFormat: number;
  stake: GameStake;
  grandPrize: {
    type: string;
    value: number;
  };
  status: string;
  invitationCode?: string;
}

interface PaymentValidation {
  canAfford: boolean;
  reason?: string;
}

// --- STATE ---
export const broadcastRequests = new Map<string, BroadcastRequest>();

// --- HELPERS (Data Fetching with DI) ---

/**
 * Get tournament by ID with validation
 */
async function getTournamentById(
  tournamentId: string,
  TournamentModel: Model<any>
): Promise<TournamentData | null> {
  try {
    const tournament = await TournamentModel.findById(tournamentId).lean();
    if (!tournament) {
      console.error(`Tournament not found: ${tournamentId}`);
      return null;
    }

    return {
      _id: tournament._id.toString(),
      name: tournament.name,
      type: tournament.type,
      userId: tournament.userId?.toString(),
      allowedUsers: tournament.allowedUsers?.map((id: any) => id.toString()),
      levels: tournament.levels || 7,
      levelNames: tournament.levelNames || [],
      matchFormat: tournament.matchFormat || 3,
      stake: tournament.stake,
      grandPrize: tournament.grandPrize,
      status: tournament.status,
      invitationCode: tournament.invitationCode,
    };
  } catch (error) {
    console.error('Error fetching tournament:', error);
    return null;
  }
}

/**
 * Get user data with tournament progress
 */
async function getUserWithTournamentData(
  userId: string,
  UserModel: Model<any>
): Promise<UserWithTournamentData | null> {
  try {
    const userDoc = await UserModel.findOne({ _id: userId })
      .select('_id username avatar balance isAI tournamentProgress')
      .lean();

    if (!userDoc) {
      return null;
    }

    return {
      _id: userDoc._id.toString(),
      username: userDoc.username,
      avatar: userDoc.avatar,
      balance: userDoc.balance || 0,
      isAI: userDoc.isAI,
      tournamentProgress:
        userDoc.tournamentProgress?.map((tp: any) => ({
          tournamentId: tp.tournamentId.toString(),
          currentLevel: tp.currentLevel || 1,
          status: tp.status,
          opponentsPlayed: tp.opponentsPlayed?.map((id: any) => id.toString()) || [],
        })) || [],
    };
  } catch (error) {
    console.error('Error fetching user data:', error);
    return null;
  }
}

/**
 * Validate user eligibility for tournament
 */
function validateUserEligibility(
  user: UserWithTournamentData,
  tournament: TournamentData,
): { eligible: boolean; reason?: string; userBalance: number } {
  // Check AI
  if (!allowAIUsers && user.isAI) {
    return {
      eligible: false,
      reason: 'AI users are not allowed to participate',
      userBalance: user.balance,
    };
  }

  // Check balance
  const required = (tournament.stake.amount || 0) + (tournament.stake.charge || 0);
  if (user.balance < required) {
    return {
      eligible: false,
      reason: `Insufficient balance. You need ${required} but have ${user.balance}`,
      userBalance: user.balance,
    };
  }

  // Check existing game
  if (playerGameMap.has(user._id)) {
    return {
      eligible: false,
      reason: 'You are already in a game',
      userBalance: user.balance,
    };
  }

  // Check private access
  if (tournament.type === 'private' && tournament.allowedUsers) {
    if (!tournament.allowedUsers.includes(user._id)) {
      return {
        eligible: false,
        reason: 'You are not allowed to join this private tournament',
        userBalance: user.balance,
      };
    }
  }

  return {
    eligible: true,
    userBalance: user.balance,
  };
}

/**
 * Get user's current tournament level
 */
function getUserTournamentLevel(
  user: UserWithTournamentData,
  tournamentId: string,
): number {
  const tournamentProgress = user.tournamentProgress?.find(
    (tp) => tp.tournamentId === tournamentId,
  );
  return tournamentProgress?.currentLevel || 1;
}

/**
 * Utility function to send WebSocket error responses
 */
const sendError = (ws: any, message: string) => {
  ws.send(JSON.stringify({ type: 'ERROR', message }));
};

/**
 * Find eligible opponents for tournament - OPTIMIZED
 */
async function findTournamentOpponents(
  requestingUser: UserWithTournamentData,
  tournamentId: string,
  currentLevel: number,
  tournament: TournamentData,
  UserModel: Model<any>, // ✅ Injected
  targetOpponentId?: string,
): Promise<TournamentOpponent[]> {
  try {
    const requiredCredits = (tournament.stake.amount || 0) + (tournament.stake.charge || 0);

    // Get opponents played by requesting user
    const requestingUserTournamentProgress =
      requestingUser.tournamentProgress?.find(
        (tp) => tp.tournamentId === tournamentId,
      );
    const opponentsPlayed =
      requestingUserTournamentProgress?.opponentsPlayed || [];

    // Get online users who are not in any game
    const onlineUserIds = Array.from(clients.keys());

    let usersNotInGame = onlineUserIds.filter(
      (_id) => !playerGameMap.has(_id) && _id !== requestingUser._id,
    );

    // If targeted, strictly restrict to this ID
    if (targetOpponentId) {
      if (!usersNotInGame.includes(targetOpponentId)) {
        // Target is either offline or in a game
        return []; 
      }
      usersNotInGame = [targetOpponentId];
    }

    if (usersNotInGame.length === 0) {
      return [];
    }

    // Build Query
    const queryConditions: any = {
      _id: { $in: usersNotInGame },
    };

    if (!allowAIUsers) {
      queryConditions.isAI = { $ne: true };
    }

    // Credit logic
    if (currentLevel <= 2 && allowAIUsers) {
      queryConditions.$or = [
        { balance: { $gte: requiredCredits }, isAI: { $ne: true } },
        { isAI: true },
      ];
    } else {
      queryConditions.balance = { $gte: requiredCredits };
    }

    // Private logic
    if (tournament.type === 'private' && tournament.allowedUsers) {
      const privateAllowed = tournament.allowedUsers;
      queryConditions._id = {
        $in: usersNotInGame.filter((id) => privateAllowed.includes(id)),
      };
    }

    // Replay logic
    if (opponentsPlayed.length > 0 && tournament.levels > 1) {
      queryConditions._id = {
        $nin: opponentsPlayed,
        ...(queryConditions._id && { $in: queryConditions._id.$in }),
      };
    }

    // Level logic
    const levelConditions: any[] = [];
    if (currentLevel === 1) {
      levelConditions.push(
        { tournamentProgress: { $exists: false } },
        { tournamentProgress: { $size: 0 } },
        {
          tournamentProgress: {
            $elemMatch: {
              tournamentId: tournamentId,
              currentLevel: { $gte: 1 },
            },
          },
        },
      );
    } else {
      levelConditions.push({
        tournamentProgress: {
          $elemMatch: {
            tournamentId: tournamentId,
            currentLevel: { $gte: currentLevel },
          },
        },
      });
    }
    
    // Add level conditions to main query
    if (levelConditions.length > 0) {
        queryConditions.$or = (queryConditions.$or || []).concat(levelConditions);
    }

    const eligibleOpponents = await UserModel.find(queryConditions)
      .select('_id username avatar balance isAI tournamentProgress')
      .limit(10)
      .lean();

    return eligibleOpponents.map((opponent: any) => {
      const tournamentData = opponent.tournamentProgress?.find(
        (tp: any) => tp.tournamentId.toString() === tournamentId,
      );

      return {
        _id: opponent._id.toString(),
        username: opponent.username,
        avatar: opponent.avatar,
        balance: opponent.balance,
        isAI: opponent.isAI,
        currentLevel: tournamentData?.currentLevel || 0,
      };
    });
  } catch (error) {
    console.error('Error finding tournament opponents:', error);
    return [];
  }
}

/**
 * Send tournament game requests to ALL eligible opponents
 * Includes AI Fallback
 */
async function sendTournamentRequestsToAll(
  user: UserWithTournamentData,
  eligibleOpponents: TournamentOpponent[],
  tournament: TournamentData,
  models: GameModels, // ✅ Injected Models
  isTargeted: boolean = false, // ✅ Added flag to know if this is a specific challenge
): Promise<{ broadcastId: string; sentRequestIds: string[] }> {
  const { User: UserModel } = models;
  
  const broadcastId = generateId();
  const sentRequestIds: string[] = [];
  const requiredCredits = (tournament.stake.amount || 0) + (tournament.stake.charge || 0);

  for (const opponent of eligibleOpponents) {
    try {
      const requestId = generateId();
      const expiresAt = Date.now() + 10000;

      // 🟢 Special case: AI player
      if (allowAIUsers && opponent.isAI) {
        const requesterClient = clients.get(user._id);
        if (!requesterClient) {
          console.error(`No WebSocket found for requester ${user._id}`);
          continue;
        }

        // ✅ Inject ws.db implicitly by using the ws object which has it attached
        await handleAIGameRequest({
          ws: requesterClient.ws,
          data: {
            requestId,
            user: { _id: user._id, username: user.username, avatar: user.avatar },
            opponent: { _id: opponent._id, username: opponent.username, avatar: opponent.avatar },
            stake: tournament.stake,
            expiresAt,
            tournamentId: tournament._id,
            gameType: GAME_TYPES.TOURNAMENT,
          },
        });

        console.log(`AI request handled directly for ${opponent.username} (${requestId})`);
        sentRequestIds.push(requestId);
        continue;
      }

      // 🟡 Normal flow: Human opponent
      const expiryTimeout = setTimeout(() => {
        pendingRequests.delete(requestId);
      }, 10000);

      pendingRequests.set(requestId, {
        user: user as any,
        opponent,
        stake: tournament.stake,
        tournamentId: tournament._id,
        gameType: GAME_TYPES.TOURNAMENT,
        timestamp: Date.now(),
        timeout: expiryTimeout,
        broadcastId,
      });

      const opponentClient = clients.get(opponent._id);
      if (opponentClient) {
        opponentClient.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST,
            data: {
              requestId,
              tournamentId: tournament._id,
              tournamentName: tournament.name,
              matchFormat: tournament.matchFormat,
              requiredCredits,
              user: { _id: user._id, username: user.username, avatar: user.avatar },
              opponent: { _id: opponent._id, username: opponent.username, avatar: opponent.avatar },
              stake: tournament.stake,
              gameType: GAME_TYPES.TOURNAMENT,
              expiresAt,
            },
          }),
        );
        sentRequestIds.push(requestId);
      }

      // ✅ Pass UserModel to notification service
      sendGameRequestNotification({
        _id: user._id,
        requestId,
        stake: tournament.stake.amount,
        tournamentId: tournament._id,
        gameType: GAME_TYPES.TOURNAMENT,
        bestOf: tournament.matchFormat,
      }, UserModel);

    } catch (error) {
      console.error(`Error sending request to ${opponent._id}:`, error);
    }
  }

  // ⏳ Broadcast timeout
  const broadcastTimeout = setTimeout(async () => {
    const broadcast = broadcastRequests.get(broadcastId);

    if (broadcast && !broadcast.isCompleted) {
      console.log(`No human response for ${user.username} in 9s.`);

      broadcast.isCompleted = true;
      broadcastRequests.delete(broadcastId);

      // Cancel pending
      broadcast.sentRequestIds.forEach((reqId) => {
        const req = pendingRequests.get(reqId);
        if (req) {
          if (req.timeout) clearTimeout(req.timeout);
          pendingRequests.delete(reqId);
          
          const opponentClient = clients.get(req.opponent._id);
          if (opponentClient) {
            opponentClient.ws.send(JSON.stringify({
              type: 'GAME_REQUEST_CANCELLED',
              data: { requestId: reqId, reason: 'Request timed out' },
            }));
          }
        }
      });

      // 🛑 If this was a TARGETED challenge, DO NOT fall back to AI.
      // Just notify the requester that the opponent didn't respond.
      if (isTargeted) {
        const requesterClient = clients.get(user._id);
        if (requesterClient) {
          requesterClient.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED, // Or a specific TIMEOUT type
            data: { 
              message: 'Opponent did not respond in time.', 
              tournamentId: tournament._id 
            },
          }));
        }
        return; 
      }

      // 🤖 Fallback to AI (Only for general broadcasts/pool matching)
      try {
        // ✅ Use injected UserModel
        const aiUser = await UserModel.findOne({ isAI: true }).select('_id username avatar balance isAI').lean();

        if (aiUser) {
          const requesterClient = clients.get(user._id);
          if (requesterClient) {
            requesterClient.ws.send(JSON.stringify({
              type: 'TOURNAMENT_OPPONENT_NOT_FOUND_SWITCHING_TO_AI',
              data: { message: 'Matching with AI...' },
            }));

            const aiRequestId = generateId();
            await handleAIGameRequest({
              ws: requesterClient.ws,
              data: {
                requestId: aiRequestId,
                user: { _id: user._id, username: user.username, avatar: user.avatar },
                opponent: { _id: aiUser._id.toString(), username: aiUser.username, avatar: aiUser.avatar },
                stake: tournament.stake,
                expiresAt: Date.now() + 10000,
                tournamentId: tournament._id,
                gameType: GAME_TYPES.TOURNAMENT,
              },
            });
          }
        } else {
          const requesterClient = clients.get(user._id);
          if (requesterClient) {
            requesterClient.ws.send(JSON.stringify({
              type: WebSocketMessageType.TOURNAMENT_NO_OPPONENTS_FOUND,
              data: { message: 'No opponents accepted', tournamentId: tournament._id },
            }));
          }
        }
      } catch (err) {
        console.error('Error in AI fallback:', err);
      }
    }
  }, 9000);

  broadcastRequests.set(broadcastId, {
    requesterId: user._id,
    tournamentId: tournament._id,
    sentRequestIds,
    isCompleted: false,
    timeout: broadcastTimeout,
  });

  return { broadcastId, sentRequestIds };
}

/**
 * 🚀 MAIN HANDLER: Handle Tournament Request
 */
export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  // ✅ EXTRACT MODELS
  if (!ws.db) {
    return sendError(ws, "Internal Error: Database context missing");
  }
  const { User, Tournament, Prize, AppVersion, GameSession } = ws.db;
  const models = { User, Tournament, Prize, AppVersion, GameSession };

  const { tournamentId, level, opponent } = data;
  const userId = ws._id;

  if (!userId || !tournamentId) {
    return sendError(ws, "Invalid request parameters");
  }

  try {
    // Cleanup old state
    const gameId = playerGameMap.get(userId);
    const game = gameStates.get(gameId);
    if (game?.gameOverState) {
      gameStates.delete(gameId);
      playerGameMap.delete(userId);
    }
    
    if (missedGameResults.has(userId)) missedGameResults.delete(userId);

    // Get User & Tournament Data
    const userWithData = await getUserWithTournamentData(userId, User);
    if (!userWithData) return sendError(ws, 'User not found');

    const tournament = await getTournamentById(tournamentId, Tournament);
    if (!tournament) return sendError(ws, 'Tournament not found or inactive');

    // Validate
    const eligibilityCheck = validateUserEligibility(userWithData, tournament);
    if (!eligibilityCheck.eligible) {
      return sendError(ws, eligibilityCheck.reason || 'Not eligible');
    }

    const currentLevel = level || getUserTournamentLevel(userWithData, tournamentId);
    
    // Check if this is a targeted request
    const targetOpponentId = opponent?._id;
    const isTargeted = !!targetOpponentId;

    // Find Opponents
    const eligibleOpponents = await findTournamentOpponents(
      userWithData,
      tournamentId,
      currentLevel,
      tournament,
      User, // ✅ Pass User Model
      targetOpponentId
    );

    if (eligibleOpponents.length === 0) {
      const msg = targetOpponentId
        ? 'Selected opponent unavailable.'
        : 'No eligible opponents found.';
      
      return ws.send(JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_DECLINED,
        data: {
          message: msg,
          tournamentId: tournament._id,
          tournamentName: tournament.name,
          currentLevel
        },
      }));
    }

    // Send Requests
    const { broadcastId, sentRequestIds } = await sendTournamentRequestsToAll(
      userWithData,
      eligibleOpponents,
      tournament,
      models, // ✅ Pass Models object
      isTargeted // ✅ Pass flag to prevent AI fallback for specific challenges
    );

    if (sentRequestIds.length === 0) {
      return sendError(ws, 'Failed to send requests');
    }

    ws.send(JSON.stringify({
      type: 'TOURNAMENT_REQUESTS_SENT',
      data: {
        message: `Requests sent to ${sentRequestIds.length} opponents`,
        tournamentId: tournament._id,
        tournamentName: tournament.name,
        opponentsCount: sentRequestIds.length,
        broadcastId
      },
    }));

  } catch (error) {
    console.error('Error handling tournament request:', error);
    sendError(ws, 'Failed to process tournament request');
  }
};

/**
 * Handle tournament acceptance
 */
export const handleTournamentAcceptance = async ({ ws, data }: WsRequestProps) => {
  const { requestId, accepted } = data;
  const request = pendingRequests.get(requestId);

  if (!request) {
    return sendError(ws, 'Request expired or not found');
  }

  if (request.timeout) clearTimeout(request.timeout);

  try {
    if (!accepted) {
      pendingRequests.delete(requestId);
      const requesterClient = clients.get(request.user._id);
      if (requesterClient) {
        requesterClient.ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          data: {
            requestId,
            opponent: request.opponent,
            message: `${request.opponent.username} declined`,
          },
        }));
      }
      return;
    }

    // Check Broadcast (Race Condition)
    const broadcast = request.broadcastId ? broadcastRequests.get(request.broadcastId) : null;
    if (broadcast && broadcast.isCompleted) {
      return sendError(ws, 'Tournament request no longer available');
    }

    // Mark broadcast complete
    if (broadcast) {
      broadcast.isCompleted = true;
      clearTimeout(broadcast.timeout);

      // Cancel others
      broadcast.sentRequestIds.forEach((reqId) => {
        if (reqId !== requestId) {
          const otherReq = pendingRequests.get(reqId);
          if (otherReq) {
            if (otherReq.timeout) clearTimeout(otherReq.timeout);
            pendingRequests.delete(reqId);
            const otherClient = clients.get(otherReq.opponent._id);
            if (otherClient) {
              otherClient.ws.send(JSON.stringify({
                type: 'GAME_REQUEST_CANCELLED',
                data: { requestId: reqId, reason: 'Matched with another player' },
              }));
            }
          }
        }
      });
      broadcastRequests.delete(request.broadcastId);
    }

    // Final Validation
    if (!ws.db) return sendError(ws, "Internal Error");
    const { User, Tournament } = ws.db;

    const requesterData = await getUserWithTournamentData(request.user._id, User);
    const opponentData = await getUserWithTournamentData(request.opponent._id, User);

    if (!requesterData || !opponentData) {
      pendingRequests.delete(requestId);
      return sendError(ws, 'Player data not found');
    }

    const tournament = await getTournamentById(request.tournamentId, Tournament);
    if (!tournament) {
      pendingRequests.delete(requestId);
      return sendError(ws, 'Tournament unavailable');
    }

    if (!validateUserEligibility(requesterData, tournament).eligible || 
        !validateUserEligibility(opponentData, tournament).eligible) {
      pendingRequests.delete(requestId);
      return sendError(ws, 'Eligibility check failed');
    }

    // Success
    pendingRequests.delete(requestId);

    const requesterClient = clients.get(request.user._id);
    if (requesterClient) {
      requesterClient.ws.send(JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
        data: {
          requestId,
          opponent: request.opponent,
          tournamentId: request.tournamentId,
          stake: request.stake,
          gameType: GAME_TYPES.TOURNAMENT,
        },
      }));
    }

    ws.send(JSON.stringify({
      type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
      data: {
        requestId,
        opponent: request.user,
        tournamentId: request.tournamentId,
        stake: tournament.stake,
        gameType: GAME_TYPES.TOURNAMENT,
      },
    }));

  } catch (error) {
    console.error('Error handling tournament acceptance:', error);
    if (request?.timeout) clearTimeout(request.timeout);
    pendingRequests.delete(requestId);
    sendError(ws, 'Failed to process acceptance');
  }
};

/**
 * Utility to get active broadcasts for a user
 */
export const getUserActiveBroadcasts = (userId: string): BroadcastRequest[] => {
  const userBroadcasts: BroadcastRequest[] = [];
  broadcastRequests.forEach((broadcast) => {
    if (broadcast.requesterId === userId && !broadcast.isCompleted) {
      userBroadcasts.push(broadcast);
    }
  });
  return userBroadcasts;
};

// Export helper for external use if needed
export { validateTournamentPayment as validateTournamentPaymentHelper };