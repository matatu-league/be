// Configuration flag to control AI participation in tournaments
const allowAIUsers = false; // Set to false to exclude AI from tournaments

import { sendGameRequestNotification } from '../../../firebase/notifications';
import User, { UserType } from '../../../models/User';
import Tournament from '../../../models/Tournament';
import { WebSocketMessageType } from '../../../types/messageTypes';
import {
  clients,
  gameStates,
  missedGameResults,
  pendingRequests,
  playerGameMap,
} from '../../state';
import { GameStake, WsRequestProps } from '../../types';
import { generateId } from '../../wsUtil';
import { handleAIGameRequest } from '../../aiPlayer';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// Add this interface to track broadcast requests
interface BroadcastRequest {
  requesterId: string;
  tournamentId: string;
  sentRequestIds: string[];
  isCompleted: boolean;
  timeout: NodeJS.Timeout;
}

// Add this to your state management (alongside pendingRequests, etc.)
export const broadcastRequests = new Map<string, BroadcastRequest>();

interface TournamentOpponent {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  currentLevel: number;
}

interface UserWithTournamentData {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  _id: string;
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
  playersProgress: Array<{
    playerId: string;
    currentLevel: number;
    opponentsPlayed: string[];
    status: string;
    lastUpdated: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Get tournament by ID with validation
 */
async function getTournamentById(
  tournamentId: string,
): Promise<TournamentData | null> {
  try {
    const tournament = await Tournament.findById(tournamentId).lean();
    if (!tournament) {
      console.log('=====', tournamentId);
      console.error(`Tournament not found: ${tournamentId}`);
      return null;
    }

    // Check if tournament is active
    // if (tournament.status !== 'active') {
    //   console.error(`Tournament is not active: ${tournamentId}`);
    //   return null;
    // }

    return {
      _id: tournament._id.toString(),
      name: tournament.name,
      type: tournament.type,
      userId: tournament.userId?.toString(),
      allowedUsers: tournament.allowedUsers?.map((id) => id.toString()),
      levels: tournament.levels || 7,
      levelNames: tournament.levelNames || [],
      matchFormat: tournament.matchFormat || 3,
      stake: tournament.stake,
      grandPrize: tournament.grandPrize,
      status: tournament.status,
      invitationCode: tournament.invitationCode,
      playersProgress:
        tournament.playersProgress?.map((pp) => ({
          playerId: pp.playerId.toString(),
          currentLevel: pp.currentLevel || 1,
          opponentsPlayed: pp.opponentsPlayed?.map((id) => id.toString()) || [],
          status: pp.status,
          lastUpdated: pp.lastUpdated,
        })) || [],
      createdAt: tournament.createdAt,
      updatedAt: tournament.updatedAt,
    };
  } catch (error) {
    console.error('Error fetching tournament:', error);
    return null;
  }
}

/**
 * Get user data with tournament progress - SINGLE DB QUERY
 */
async function getUserWithTournamentData(
  userId: string,
): Promise<UserWithTournamentData | null> {
  try {
    const userDoc = await User.findOne({ _id: userId })
      .select('_id username avatar balance _id tournamentProgress')
      .lean();

    if (!userDoc) {
      return null;
    }

    return {
      _id: userDoc._id,
      username: userDoc.username,
      avatar: userDoc.avatar,
      balance: userDoc.balance || 0,
      _id: userDoc._id.toString(),
      tournamentProgress:
        userDoc.tournamentProgress?.map((tp) => ({
          tournamentId: tp.tournamentId.toString(),
          currentLevel: tp.currentLevel || 1,
          status: tp.status,
          opponentsPlayed: tp.opponentsPlayed?.map((id) => id.toString()) || [],
        })) || [],
    };
  } catch (error) {
    console.error('Error fetching user data:', error);
    return null;
  }
}

/**
 * Helper function to check if user is an AI bot
 */
function isAiBot(_id: string): boolean {
  return _id.includes('ai_bot_zenith_003') || _id.startsWith('ai_bot_');
}

/**
 * Validate user eligibility for tournament
 */
function validateUserEligibility(
  user: UserWithTournamentData,
  tournament: TournamentData,
): {
  eligible: boolean;
  reason?: string;
  userBalance: number;
} {
  // Check if AI users are allowed and if this is an AI user
  if (!allowAIUsers && isAiBot(user._id)) {
    return {
      eligible: false,
      reason: 'AI users are not allowed to participate in tournaments',
      userBalance: user.balance,
    };
  }

  // Check balance
  if (user.balance < tournament.stake.amount + tournament.stake.charge) {
    return {
      eligible: false,
      reason: `Insufficient balance. You need but you have ${user.balance} coins`,
      userBalance: user.balance,
    };
  }

  // Check if already in active tournament game
  if (playerGameMap.has(user._id)) {
    return {
      eligible: false,
      reason: 'You are already in a game',
      userBalance: user.balance,
    };
  }

  // For private tournaments, check if user is allowed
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
 * Find eligible opponents for tournament - OPTIMIZED QUERY
 */
async function findTournamentOpponents(
  requestingUser: UserWithTournamentData,
  tournamentId: string,
  currentLevel: number,
  tournament: TournamentData,
): Promise<TournamentOpponent[]> {
  try {
    const requiredCredits = tournament.stake.amount + tournament.stake.charge;

    // Get opponents played by requesting user
    const requestingUserTournamentProgress =
      requestingUser.tournamentProgress?.find(
        (tp) => tp.tournamentId === tournamentId,
      );
    const opponentsPlayed =
      requestingUserTournamentProgress?.opponentsPlayed || [];

    // Get online users who are not in any game
    const onlineUserIds = Array.from(clients.keys());
    console.log('=====onlineUserIds', onlineUserIds);

    let usersNotInGame = onlineUserIds.filter(
      (_id) => !playerGameMap.has(_id) && _id !== requestingUser._id,
    );

    // Filter out AI users if not allowed
    if (!allowAIUsers) {
      usersNotInGame = usersNotInGame.filter((_id) => !isAiBot(_id));
      console.log(
        '=====AI users filtered out, remaining users:',
        usersNotInGame.length,
      );
    }

    console.log('=====usersNotInGame===', usersNotInGame);

    if (usersNotInGame.length === 0) {
      return [];
    }

    // Build query conditions
    const queryConditions: any = {
      _id: { $in: usersNotInGame },
    };

    // Credit requirements: For levels 1 and 2, allow AI bots regardless of credits (if AI allowed)
    if (currentLevel <= 2 && allowAIUsers) {
      queryConditions.$or = [
        {
          // Regular users with sufficient credits
          balance: { $gte: requiredCredits },
          isAI: { $ne: true },
        },
        {
          // AI bots can bypass credits
          _id: { $in: usersNotInGame.filter(isAiBot) },
        },
      ];
    } else {
      // Level 3+: All players (including AI bots if allowed) need sufficient credits
      queryConditions.balance = { $gte: requiredCredits };
    }

    // For private tournaments, check allowed users
    if (tournament.type === 'private' && tournament.allowedUsers) {
      queryConditions._id = { $in: tournament.allowedUsers.map((id) => id) };
    }

    // Exclude opponents already played
    if (opponentsPlayed.length > 0) {
      queryConditions._id = {
        $nin: opponentsPlayed,
        ...(queryConditions._id && { $in: queryConditions._id.$in }),
      };
    }

    // Level-based filtering
    const levelConditions: any[] = [];

    if (currentLevel === 1) {
      // Level 1: Any player can play regardless of tournament history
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
      // Higher levels: Only players who have passed this level before
      levelConditions.push({
        tournamentProgress: {
          $elemMatch: {
            tournamentId: tournamentId,
            currentLevel: { $gte: currentLevel },
          },
        },
      });
    }

    const eligibleOpponents = await User.find(queryConditions)
      .select('_id username avatar balance tournamentProgress')
      .limit(10) // Reasonable limit
      .lean();

    console.log('=======eligible opponents found:', eligibleOpponents);

    return eligibleOpponents.map((opponent) => {
      const tournamentData = opponent.tournamentProgress?.find(
        (tp) => tp.tournamentId.toString() === tournamentId,
      );

      return {
        _id: opponent._id,
        username: opponent.username,
        avatar: opponent.avatar,
        balance: opponent.balance,
        currentLevel: tournamentData?.currentLevel || 0,
      };
    });
  } catch (error) {
    console.error('Error finding tournament opponents:', error);
    return [];
  }
}

/**
 * Send tournament game requests to ALL eligible opponents and wait for first response
 */
async function sendTournamentRequestsToAll(
  user: UserWithTournamentData,
  eligibleOpponents: TournamentOpponent[],
  tournament: TournamentData,
): Promise<{ broadcastId: string; sentRequestIds: string[] }> {
  const broadcastId = generateId();
  const sentRequestIds: string[] = [];
  const requiredCredits = tournament.stake.amount + tournament.stake.charge;

  // Send requests to all eligible opponents
  for (const opponent of eligibleOpponents) {
    try {
      const requestId = generateId();
      const expiresAt = Date.now() + 10000;

      // 🟢 Special case: AI player (only if AI is allowed)
      if (allowAIUsers && opponent._id.startsWith('ai_bot')) {
        const requesterClient = clients.get(user._id);
        if (!requesterClient) {
          console.error(`No WebSocket found for requester ${user._id}`);
          continue;
        }

        await handleAIGameRequest({
          ws: requesterClient.ws,
          data: {
            requestId,
            user: {
              _id: user._id,
              username: user.username,
              avatar: user.avatar,
            },
            opponent: {
              _id: opponent._id,
              username: opponent.username,
              avatar: opponent.avatar,
            },
            stake: tournament.stake,
            expiresAt,
            tournamentId: tournament._id,
            gameType: GAME_TYPES.TOURNAMENT,
          },
        });

        console.log(
          `AI tournament request handled directly for ${opponent.username} (ID: ${requestId})`,
        );

        sentRequestIds.push(requestId);
        continue; // Skip normal human request flow
      }

      // 🟡 Normal flow: Human opponent
      const expiryTimeout = setTimeout(() => {
        pendingRequests.delete(requestId);
      }, 10000); // 10 seconds

      pendingRequests.set(requestId, {
        user,
        opponent,
        stake: tournament.stake,
        tournamentId: tournament._id,
        gameType: GAME_TYPES.TOURNAMENT,
        timestamp: Date.now(),
        timeout: expiryTimeout,
        broadcastId,
      });

      const opponentClient = clients.get(opponent._id);
      //TODO: Remove it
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
              user: {
                _id: user._id,
                username: user.username,
                avatar: user.avatar,
              },
              opponent: {
                _id: opponent._id,
                username: opponent.username,
                avatar: opponent.avatar,
              },
              stake: tournament.stake,
              gameType: GAME_TYPES.TOURNAMENT,
              expiresAt,
            },
          }),
        );

        sentRequestIds.push(requestId);
      }

      await sendGameRequestNotification({
        _id: user._id,
        requestId,
        stake: tournament.stake,
        tournamentId: tournament._id,
        gameType: GAME_TYPES.TOURNAMENT,
        bestOf: tournament.matchFormat,
      });

      console.log(
        `Tournament request sent to ${opponent.username} (ID: ${requestId})`,
      );
    } catch (error) {
      console.error(
        `Error sending request to opponent ${opponent._id}:`,
        error,
      );
    }
  }

  // ⏳ Broadcast timeout logic
  const broadcastTimeout = setTimeout(() => {
    const broadcast = broadcastRequests.get(broadcastId);
    if (broadcast && !broadcast.isCompleted) {
      broadcast.sentRequestIds.forEach((reqId) => {
        const req = pendingRequests.get(reqId);
        if (req?.timeout) clearTimeout(req.timeout);
        pendingRequests.delete(reqId);
      });

      broadcast.isCompleted = true;
      broadcastRequests.delete(broadcastId);

      const requesterClient = clients.get(user._id);
      if (requesterClient) {
        requesterClient.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.TOURNAMENT_NO_OPPONENTS_FOUND,
            data: {
              message: 'No opponents accepted your tournament request',
              tournamentId: tournament._id,
              tournamentName: tournament.name,
            },
          }),
        );
      }
    }
  }, 12000); // 12 seconds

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
 * Handle tournament game request - MAIN FUNCTION
 * Modified to broadcast to all eligible opponents
 */
export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  const { user, tournamentId, level = 1 } = data;

  try {
    // Clean up any existing game states
    const gameId = playerGameMap.get(user._id);
    const game = gameStates.get(gameId);

    if (game?.gameOverState) {
      gameStates.delete(gameId);
      playerGameMap.delete(user._id);
    }

    const missed = missedGameResults.get(user._id);
    if (missed) {
      missedGameResults.delete(user._id);
    }

    // Get user data with tournament progress (SINGLE DB QUERY)
    const userWithData = await getUserWithTournamentData(user._id);
    if (!userWithData) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'User not found',
        }),
      );
      return;
    }

    // Get tournament data
    const tournament = await getTournamentById(tournamentId);
    if (!tournament) {
      console.log('=====', tournamentId);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Tournament not found or not active',
        }),
      );
      return;
    }

    // Validate tournament eligibility
    const eligibilityCheck = validateUserEligibility(userWithData, tournament);

    if (!eligibilityCheck.eligible) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: eligibilityCheck.reason,
        }),
      );
      return;
    }

    // Get user's current tournament level
    const currentLevel =
      level || getUserTournamentLevel(userWithData, tournamentId);

    // Find eligible opponents
    const eligibleOpponents = await findTournamentOpponents(
      userWithData,
      tournamentId,
      currentLevel,
      tournament,
    );

    if (eligibleOpponents.length === 0) {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.TOURNAMENT_NO_OPPONENTS_FOUND,
          data: {
            message: 'No eligible opponents found for this tournament level',
            tournamentId: tournament._id,
            tournamentName: tournament.name,
            currentLevel,
          },
        }),
      );
      return;
    }

    // Send requests to ALL eligible opponents
    const { broadcastId, sentRequestIds } = await sendTournamentRequestsToAll(
      userWithData,
      eligibleOpponents,
      tournament,
    );

    if (sentRequestIds.length === 0) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Failed to send tournament requests to any opponents',
        }),
      );
      return;
    }

    console.log(
      `Tournament requests broadcasted: ${userWithData.username} → ${eligibleOpponents.length} opponents in tournament "${tournament.name}"`,
    );
    console.log(
      `Broadcast ID: ${broadcastId}, Request IDs: ${sentRequestIds.join(', ')}`,
    );

    // Optional: Send confirmation to requester
    ws.send(
      JSON.stringify({
        type: 'TOURNAMENT_REQUESTS_SENT',
        data: {
          message: `Tournament requests sent to ${sentRequestIds.length} eligible opponents`,
          tournamentId: tournament._id,
          tournamentName: tournament.name,
          opponentsCount: sentRequestIds.length,
          broadcastId: broadcastId,
        },
      }),
    );
  } catch (error) {
    console.error('Error handling tournament request:', error);
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Failed to process tournament request',
      }),
    );
  }
};

/**
 * Handle tournament opponent acceptance
 * Modified to handle first-come-first-served
 */
export const handleTournamentAcceptance = async ({
  ws,
  data,
}: WsRequestProps) => {
  const { requestId, accepted } = data;
  const request = pendingRequests.get(requestId);

  if (!request) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Tournament request not found or expired',
      }),
    );
    return;
  }

  // Clear the individual request timeout
  if (request.timeout) {
    clearTimeout(request.timeout);
  }

  try {
    if (!accepted) {
      // Opponent declined - just remove this request, others may still accept
      pendingRequests.delete(requestId);
      console.log(
        `Tournament request declined by ${request.opponent.username}`,
      );

      // Optionally notify the requester about the decline
      const requesterClient = clients.get(request.user._id);
      if (requesterClient) {
        requesterClient.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            data: {
              requestId,
              opponent: request.opponent,
              message: `${request.opponent.username} declined your tournament request`,
              stillWaiting: true, // Indicate other requests are still pending
            },
          }),
        );
      }
      return;
    }

    // Check if this broadcast is still active (first-come-first-served)
    const broadcast = request.broadcastId
      ? broadcastRequests.get(request.broadcastId)
      : null;

    if (broadcast && broadcast.isCompleted) {
      // Someone else already accepted
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message:
            'Tournament request is no longer available - someone else accepted first',
        }),
      );
      return;
    }

    // Mark broadcast as completed to prevent other acceptances
    if (broadcast) {
      broadcast.isCompleted = true;
      clearTimeout(broadcast.timeout);

      // Cancel all other pending requests for this broadcast
      broadcast.sentRequestIds.forEach((reqId) => {
        if (reqId !== requestId) {
          const otherReq = pendingRequests.get(reqId);
          if (otherReq) {
            if (otherReq.timeout) {
              clearTimeout(otherReq.timeout);
            }
            pendingRequests.delete(reqId);

            // Notify other opponents that the request is no longer available
            const otherOpponentClient = clients.get(otherReq.opponent._id);
            if (otherOpponentClient) {
              otherOpponentClient.ws.send(
                JSON.stringify({
                  type: 'GAME_REQUEST_CANCELLED',
                  data: {
                    requestId: reqId,
                    message: 'Tournament request is no longer available',
                    reason: 'Another player accepted first',
                  },
                }),
              );
            }
          }
        }
      });

      broadcastRequests.delete(request.broadcastId);
    }

    // Opponent accepted - validate both players still eligible
    const requesterData = await getUserWithTournamentData(request.user._id);
    const opponentData = await getUserWithTournamentData(request.opponent._id);

    if (!requesterData || !opponentData) {
      pendingRequests.delete(requestId);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Player data not found',
        }),
      );
      return;
    }

    const tournament = await getTournamentById(request.tournamentId);
    if (!tournament) {
      pendingRequests.delete(requestId);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Tournament is no longer available',
        }),
      );
      return;
    }

    // Validate both players can still afford entry
    const requesterEligibility = validateUserEligibility(
      requesterData,
      tournament,
    );
    const opponentEligibility = validateUserEligibility(
      opponentData,
      tournament,
    );

    if (!requesterEligibility.eligible) {
      pendingRequests.delete(requestId);
      const requesterClient = clients.get(request.user._id);
      if (requesterClient) {
        requesterClient.ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: requesterEligibility.reason,
          }),
        );
      }
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Opponent is no longer eligible for this tournament',
        }),
      );
      return;
    }

    if (!opponentEligibility.eligible) {
      pendingRequests.delete(requestId);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: opponentEligibility.reason,
        }),
      );
      return;
    }

    // Remove the accepted request
    pendingRequests.delete(requestId);

    // Send acceptance notifications
    const requesterClient = clients.get(request.user._id);
    if (requesterClient) {
      requesterClient.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
          data: {
            requestId,
            opponent: request.opponent,
            tournamentId: request.tournamentId,
            stake: request.stake,
            gameType: GAME_TYPES.TOURNAMENT,
          },
        }),
      );
    }

    ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
        data: {
          requestId,
          opponent: request.user,
          tournamentId: request.tournamentId,
          stake: tournament.stake,
          gameType: GAME_TYPES.TOURNAMENT,
        },
      }),
    );

    console.log(
      `Tournament match accepted: ${request.opponent.username} vs ${request.user.username} in tournament "${tournament.name}"`,
    );
  } catch (error) {
    console.error('Error handling tournament acceptance:', error);

    if (request.timeout) {
      clearTimeout(request.timeout);
    }
    pendingRequests.delete(requestId);

    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Failed to process tournament acceptance',
      }),
    );
  }
};

/**
 * Utility function to clean up broadcast requests (can be called from other modules)
 */
export const cleanupBroadcastRequest = (broadcastId: string) => {
  const broadcast = broadcastRequests.get(broadcastId);
  if (broadcast) {
    broadcast.isCompleted = true;
    clearTimeout(broadcast.timeout);

    // Clean up all associated pending requests
    broadcast.sentRequestIds.forEach((reqId) => {
      const req = pendingRequests.get(reqId);
      if (req && req.timeout) {
        clearTimeout(req.timeout);
      }
      pendingRequests.delete(reqId);
    });

    broadcastRequests.delete(broadcastId);
  }
};

/**
 * Utility function to get active broadcast requests for a user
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
