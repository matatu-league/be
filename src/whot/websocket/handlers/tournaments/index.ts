// @ts-nocheck
import { Model } from 'mongoose';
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
import { sendGameRequestNotification } from '@common/firebase/notifications';

// Configuration
const allowAIUsers = true;

export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// --- INTERFACES ---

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
    updatedAt?: Date | string;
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

// --- STATE ---
export const broadcastRequests = new Map<string, BroadcastRequest>();

// --- HELPERS ---

async function getTournamentById(
  tournamentId: string,
  TournamentModel: Model<any>
): Promise<TournamentData | null> {
  try {
    const tournament = await TournamentModel.findById(tournamentId).lean();
    if (!tournament) {
      console.error(`[TournamentDebug] Tournament not found: ${tournamentId}`);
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
    console.error('[TournamentDebug] Error fetching tournament:', error);
    return null;
  }
}

async function getUserWithTournamentData(
  userId: string,
  UserModel: Model<any>
): Promise<UserWithTournamentData | null> {
  try {
    const userDoc = await UserModel.findOne({ _id: userId })
      .select('_id username avatar balance isAI tournamentProgress')
      .lean();

    if (!userDoc) {
      console.error(`[TournamentDebug] User data not found for ID: ${userId}`);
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
          updatedAt: tp.updatedAt
        })) || [],
    };
  } catch (error) {
    console.error('[TournamentDebug] Error fetching user data:', error);
    return null;
  }
}

function validateUserEligibility(
  user: UserWithTournamentData,
  tournament: TournamentData,
): { eligible: boolean; reason?: string; userBalance: number } {
  if (!allowAIUsers && user.isAI) return { eligible: false, reason: 'AI users restricted', userBalance: user.balance };

  const required = (tournament.stake.amount || 0) + (tournament.stake.charge || 0);
  if (user.balance < required) {
    return { eligible: false, reason: `Insufficient balance. Need ${required}, have ${user.balance}`, userBalance: user.balance };
  }

  if (playerGameMap.has(user._id)) return { eligible: false, reason: 'Already in a game', userBalance: user.balance };

  if (tournament.type === 'private' && tournament.allowedUsers) {
    if (!tournament.allowedUsers.includes(user._id)) {
      return { eligible: false, reason: 'Private tournament restriction', userBalance: user.balance };
    }
  }

  return { eligible: true, userBalance: user.balance };
}

function getUserTournamentLevel(
  user: UserWithTournamentData,
  tournamentId: string,
): number {
  const tournamentProgress = user.tournamentProgress?.find(
    (tp) => tp.tournamentId === tournamentId,
  );
  return tournamentProgress?.currentLevel || 1;
}

const sendError = (ws: any, message: string) => {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'ERROR', message }));
  }
};

/**
 * Find eligible opponents
 */
async function findTournamentOpponents(
  requestingUser: UserWithTournamentData,
  tournamentId: string,
  currentLevel: number,
  tournament: TournamentData,
  UserModel: Model<any>,
  targetOpponentId?: string,
): Promise<TournamentOpponent[]> {
  try {
    const requiredCredits = (tournament.stake.amount || 0) + (tournament.stake.charge || 0);
    
    // --- STRATEGY: Try Humans First ---
    let candidates: string[] = [];
    
    // ✅ TARGETED PATH (Allows Offline)
    if (targetOpponentId) {
      if (playerGameMap.has(targetOpponentId)) {
        return [];
      }
      candidates = [targetOpponentId];
    } else {
      // ✅ POOL PATH (Online Humans)
      const onlineUserIds = Array.from(clients.keys());
      candidates = onlineUserIds.filter(
        (_id) => !playerGameMap.has(_id) && _id !== requestingUser._id,
      );
    }

    // Build Initial Query (Humans)
    let queryConditions: any = { 
        _id: { $in: candidates },
        balance: { $gte: requiredCredits },
        isAI: { $ne: true } // Prefer humans first
    };

    if (tournament.type === 'private' && tournament.allowedUsers) {
      const privateAllowed = tournament.allowedUsers;
      queryConditions._id = { $in: candidates.filter((id) => privateAllowed.includes(id)) };
    }

    const requestingUserTournamentProgress = requestingUser.tournamentProgress?.find(
      (tp) => tp.tournamentId === tournamentId,
    );
    const opponentsPlayed = requestingUserTournamentProgress?.opponentsPlayed || [];
    
    if (opponentsPlayed.length > 0 && tournament.levels > 1) {
        queryConditions._id['$nin'] = opponentsPlayed;
    }

    // LEVEL LOGIC
    const levelConditions: any[] = [];
    if (currentLevel > 1) {
      levelConditions.push({
        tournamentProgress: {
          $elemMatch: {
            tournamentId: tournamentId,
            currentLevel: { $gte: currentLevel },
          },
        },
      });
      if (levelConditions.length > 0) {
        queryConditions.$or = levelConditions;
      }
    }

    // 1. EXECUTE HUMAN SEARCH
    let eligibleOpponentsRaw = await UserModel.find(queryConditions)
      .select('_id username avatar balance isAI tournamentProgress')
      .limit(10) 
      .lean();

    // 2. ✅ FALLBACK TO AI (If no humans found AND not targeted)
    if (eligibleOpponentsRaw.length === 0 && !targetOpponentId && allowAIUsers) {
        
        // ==============================================================
        // ✅ OPTIMIZATION FOR LEVEL 1: INSTANT AI PICK
        // ==============================================================
        if (currentLevel === 1) {
             console.log(`[Tournament] Level 1 fallback: Picking random AI immediately.`);
             
             // Use aggregation for speed and randomness, just grab ONE
             const randomAI = await UserModel.aggregate([
                { $match: { isAI: true } },
                { $sample: { size: 1 } },
                { $project: { _id: 1, username: 1, avatar: 1, balance: 1, isAI: 1 } }
             ]);

             if (randomAI.length > 0) {
                 const ai = randomAI[0];
                 // Return single result immediately - no further search needed
                 return [{
                     _id: ai._id.toString(),
                     username: ai.username,
                     avatar: ai.avatar,
                     balance: ai.balance,
                     isAI: true,
                     currentLevel: 1 // Artificial level for compatibility
                 }];
             }
        }
        // ==============================================================

        console.log(`[Tournament] No humans found. Falling back to AI search for Level ${currentLevel}`);
        
        const aiQueryConditions: any = {
            isAI: true,
            balance: { $gte: requiredCredits }
        };

        if (opponentsPlayed.length > 0) {
            aiQueryConditions._id = { $nin: opponentsPlayed };
        }

        eligibleOpponentsRaw = await UserModel.find(aiQueryConditions)
            .select('_id username avatar balance isAI tournamentProgress')
            .limit(10)
            .lean();
            
        eligibleOpponentsRaw = eligibleOpponentsRaw.sort(() => 0.5 - Math.random());
    }

    const processedOpponents: any[] = [];
    const now = Date.now();

    for (const opponent of eligibleOpponentsRaw) {
        const tp = opponent.tournamentProgress?.find(
            (t: any) => t.tournamentId.toString() === tournamentId
        );
        
        let effectiveLevel = tp?.currentLevel || 0;
        
        if (tp && !opponent.isAI) {
            const updatedAt = tp.updatedAt ? new Date(tp.updatedAt).getTime() : 0;
            const timeDiff = now - updatedAt;
            const ONE_MINUTE = 60 * 1000;

            if (timeDiff > ONE_MINUTE) {
                if (effectiveLevel <= 1) {
                    UserModel.updateOne(
                        { _id: opponent._id },
                        { $pull: { tournamentProgress: { tournamentId: tournamentId } } }
                    ).exec().catch(err => console.error(`[TournamentDebug] Failed to clear stale progress: ${err.message}`));
                    effectiveLevel = 0; 
                }
            }
        } else if (opponent.isAI) {
            effectiveLevel = currentLevel; 
        }

        let isMatch = false;
        if (currentLevel === 1) {
            if (effectiveLevel <= 1) isMatch = true;
        } else {
            if (effectiveLevel >= currentLevel) isMatch = true;
        }

        if (isMatch) {
            processedOpponents.push({
                _id: opponent._id.toString(),
                username: opponent.username,
                avatar: opponent.avatar,
                balance: opponent.balance,
                isAI: opponent.isAI,
                currentLevel: effectiveLevel || 1, 
            });
        }
    }

    return processedOpponents.slice(0, 10);

  } catch (error) {
    console.error('[TournamentDebug] Error finding opponents:', error);
    return [];
  }
}

/**
 * Shared Internal Logic for Processing Tournament Acceptance
 */
const processTournamentAcceptanceInternal = async (
    requestId: string,
    accepted: boolean,
    models: GameModels
) => {
    const { User, Tournament } = models;
    const request = pendingRequests.get(requestId);

    if (!request) return; 
    if (request.timeout) clearTimeout(request.timeout);

    try {
        if (!accepted) {
            pendingRequests.delete(requestId);
            const requesterClient = clients.get(request.user._id);
            if (requesterClient) {
                requesterClient.ws.send(JSON.stringify({
                    type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                    data: { requestId, opponent: request.opponent, message: `${request.opponent.username} declined` },
                }));
            }
            return;
        }

        pendingRequests.delete(requestId);

        const broadcast = request.broadcastId ? broadcastRequests.get(request.broadcastId) : null;
        if (broadcast && broadcast.isCompleted) return; 

        if (broadcast) {
            broadcast.isCompleted = true;
            clearTimeout(broadcast.timeout);
            broadcast.sentRequestIds.forEach((reqId) => {
                if (reqId !== requestId) {
                    const otherReq = pendingRequests.get(reqId);
                    if (otherReq) {
                        if (otherReq.timeout) clearTimeout(otherReq.timeout);
                        pendingRequests.delete(reqId);
                        
                        if (!otherReq.opponent.isAI) {
                            const otherClient = clients.get(otherReq.opponent._id);
                            if (otherClient) {
                                otherClient.ws.send(JSON.stringify({
                                    type: 'GAME_REQUEST_CANCELLED',
                                    data: { requestId: reqId, reason: 'Matched with another player' },
                                }));
                            }
                        }
                    }
                }
            });
            broadcastRequests.delete(request.broadcastId);
        }

        const requesterData = await getUserWithTournamentData(request.user._id, User);
        const opponentData = await getUserWithTournamentData(request.opponent._id, User);

        if (!requesterData || !opponentData) return;

        const tournament = await getTournamentById(request.tournamentId, Tournament);
        if (!tournament) return;

        if (!validateUserEligibility(requesterData, tournament).eligible || 
            !validateUserEligibility(opponentData, tournament).eligible) {
             return;
        }

        const requesterClient = clients.get(request.user._id);
        
        if (requesterClient) {
            requesterClient.ws.send(JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
                data: { requestId, opponent: request.opponent, tournamentId: request.tournamentId, stake: request.stake, gameType: GAME_TYPES.TOURNAMENT },
            }));
        }

        if (!request.opponent.isAI) {
             const opponentClient = clients.get(request.opponent._id);
             if (opponentClient) {
                opponentClient.ws.send(JSON.stringify({
                    type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
                    data: { requestId, opponent: request.user, tournamentId: request.tournamentId, stake: tournament.stake, gameType: GAME_TYPES.TOURNAMENT },
                }));
             }
        }

    } catch (error) {
        console.error('Error handling tournament acceptance internal:', error);
    }
}


/**
 * Send tournament game requests
 */
async function sendTournamentRequestsToAll(
  user: UserWithTournamentData,
  eligibleOpponents: TournamentOpponent[],
  tournament: TournamentData,
  models: GameModels,
  isTargeted: boolean = false,
): Promise<{ broadcastId: string; sentRequestIds: string[] }> {
  const { User: UserModel } = models;
  const broadcastId = generateId();
  const sentRequestIds: string[] = [];
  
  const REQUEST_TIMEOUT = 20000;

  for (const opponent of eligibleOpponents) {
    try {
      const requestId = generateId();
      
      const expiryTimeout = setTimeout(() => {
        pendingRequests.delete(requestId);
      }, REQUEST_TIMEOUT);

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
      
      sentRequestIds.push(requestId);

      if (opponent.isAI) {
          // ✅ AI LOGIC: Auto-accept
          // If Level 1, we make it faster (almost instant)
          const isFastTrack = opponent.currentLevel === 1;
          const reactionDelay = isFastTrack 
                ? 500 // 0.5s for fast track
                : Math.floor(Math.random() * 3000) + 2000; 

          console.log(`[Tournament] AI ${opponent.username} invited (FastTrack: ${isFastTrack}). Will respond in ${reactionDelay}ms`);
          
          setTimeout(async () => {
             if (pendingRequests.has(requestId)) {
                 await processTournamentAcceptanceInternal(requestId, true, models);
             }
          }, reactionDelay);

      } else {
          // ✅ HUMAN LOGIC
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
                  requiredCredits: (tournament.stake.amount || 0) + (tournament.stake.charge || 0),
                  user: { _id: user._id, username: user.username, avatar: user.avatar },
                  opponent: { _id: opponent._id, username: opponent.username, avatar: opponent.avatar },
                  stake: tournament.stake,
                  gameType: GAME_TYPES.TOURNAMENT,
                  expiresAt: Date.now() + REQUEST_TIMEOUT,
                },
              }),
            );
          } else {
            console.log(`[TournamentDebug] Opponent ${opponent.username} is OFFLINE. Sending Push.`);
          }

          await sendGameRequestNotification({
            _id: opponent._id, 
            requestId,
            stake: tournament.stake,
            tournamentId: tournament._id,
            gameType: GAME_TYPES.TOURNAMENT,
            bestOf: tournament.matchFormat,
            hostName: user.username, 
            isBattle: true 
          }, UserModel);
      }

    } catch (error) {
      console.error(`Error sending request to ${opponent._id}:`, error);
    }
  }

  const broadcastTimeout = setTimeout(async () => {
    const broadcast = broadcastRequests.get(broadcastId);
    if (broadcast && !broadcast.isCompleted) {
      broadcast.isCompleted = true;
      broadcastRequests.delete(broadcastId);

      broadcast.sentRequestIds.forEach((reqId) => {
        const req = pendingRequests.get(reqId);
        if (req) {
          if (req.timeout) clearTimeout(req.timeout);
          pendingRequests.delete(reqId);
          
          if (!req.opponent.isAI) {
              const opponentClient = clients.get(req.opponent._id);
              if (opponentClient) {
                opponentClient.ws.send(JSON.stringify({
                  type: 'GAME_REQUEST_CANCELLED',
                  data: { requestId: reqId, reason: 'Request timed out' },
                }));
              }
          }
        }
      });

      if (isTargeted) {
        const requesterClient = clients.get(user._id);
        if (requesterClient) {
          requesterClient.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            data: { message: 'Opponent did not respond in time.', tournamentId: tournament._id },
          }));
        }
      }
    }
  }, 19000); 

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
 * Handle Tournament Request
 */
export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  if (!ws.db) return sendError(ws, "Internal Error: Database context missing");
  const { User, Tournament, Prize, AppVersion, GameSession } = ws.db;
  const models = { User, Tournament, Prize, AppVersion, GameSession };

  const { tournamentId, level, opponent } = data;
  const userId = ws._id;

  if (!userId || !tournamentId) return sendError(ws, "Invalid request parameters");

  try {
    if (playerGameMap.has(userId)) {
        const gameId = playerGameMap.get(userId);
        const game = gameStates.get(gameId);
        if (game?.gameOverState) {
            gameStates.delete(gameId);
            playerGameMap.delete(userId);
        }
    }
    if (missedGameResults.has(userId)) missedGameResults.delete(userId);

    const userWithData = await getUserWithTournamentData(userId, User);
    if (!userWithData) return sendError(ws, 'User not found');

    const tournament = await getTournamentById(tournamentId, Tournament);
    if (!tournament) return sendError(ws, 'Tournament not found or inactive');

    const eligibilityCheck = validateUserEligibility(userWithData, tournament);
    if (!eligibilityCheck.eligible) return sendError(ws, eligibilityCheck.reason || 'Not eligible');

    const currentLevel = level || getUserTournamentLevel(userWithData, tournamentId);
    const targetOpponentId = opponent?._id;
    const isTargeted = !!targetOpponentId;

    if (isTargeted && targetOpponentId === userId) return sendError(ws, "Cannot challenge yourself");

    const eligibleOpponents = await findTournamentOpponents(
      userWithData,
      tournamentId,
      currentLevel,
      tournament,
      User,
      targetOpponentId
    );

    if (eligibleOpponents.length === 0) {
      const msg = targetOpponentId ? 'Selected opponent unavailable.' : 'No eligible opponents found.';
      return ws.send(JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_DECLINED,
        data: { message: msg, tournamentId: tournament._id, tournamentName: tournament.name, currentLevel },
      }));
    }

    const { broadcastId, sentRequestIds } = await sendTournamentRequestsToAll(
      userWithData,
      eligibleOpponents,
      tournament,
      models,
      isTargeted
    );

    if (sentRequestIds.length === 0) return sendError(ws, 'Failed to send requests');

    ws.send(JSON.stringify({
      type: 'GAME_REQUEST_SENT', 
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
 * Handle tournament acceptance (For Humans)
 * Wrapper around internal process logic
 */
export const handleTournamentAcceptance = async ({ ws, data }: WsRequestProps) => {
  const { requestId, accepted } = data;
  if (!ws.db) return sendError(ws, "Internal Error");
  
  await processTournamentAcceptanceInternal(requestId, accepted, ws.db);
};

export const getUserActiveBroadcasts = (userId: string): BroadcastRequest[] => {
  const userBroadcasts: BroadcastRequest[] = [];
  broadcastRequests.forEach((broadcast) => {
    if (broadcast.requesterId === userId && !broadcast.isCompleted) {
      userBroadcasts.push(broadcast);
    }
  });
  return userBroadcasts;
};

export { validateTournamentPayment as validateTournamentPaymentHelper };