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
import { handleAIGameRequest } from '@matatu/websocket/aiPlayer';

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

export interface BroadcastRequest {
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

/**
 * ✅ SAFE DELETE: Safely delete a pending request and clear its timeout
 * This should be the ONLY way to remove requests from pendingRequests
 */
const deletePendingRequest = (requestId: string): boolean => {
  const request = pendingRequests.get(requestId);
  if (!request) return false;
  
  // Clear timeout BEFORE deleting
  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null; // Prevent double-clear
  }
  
  // Now safe to delete
  pendingRequests.delete(requestId);
  return true;
};

// --- HELPERS ---

/**
 * Checks if a player is strictly in an active game.
 * Cleans up stale playerGameMap entries if the game no longer exists in state.
 */
const isPlayerBusy = (userId: string): boolean => {
  if (!userId) return false;
  
  const gameId = playerGameMap.get(userId);
  if (gameId) {
    // Verify game actually exists in memory
    const game = gameStates.get(gameId);
    if (game) {
      return true; // Truly busy
    } else {
      // Stale mapping found - cleanup
      console.log(`[State] Cleaning up stale game mapping for user ${userId}`);
      playerGameMap.delete(userId);
      return false;
    }
  }
  return false;
};

/**
 * Checks if a player is involved in any pending game requests.
 */
const hasPendingRequests = (userId: string): boolean => {
    for (const request of pendingRequests.values()) {
        const uId = request.user?._id?.toString() || request.requester?._id?.toString();
        const oId = request.opponent?._id?.toString();
        
        if (uId === userId || oId === userId) {
            return true;
        }
    }
    return false;
};

export const cancelBroadcast = (broadcastId: string, acceptedRequestId: string | null) => {
  const broadcast = broadcastRequests.get(broadcastId);
  if (!broadcast) return;

  broadcast.isCompleted = true;
  if (broadcast.timeout) clearTimeout(broadcast.timeout);

  broadcast.sentRequestIds.forEach((reqId) => {
    if (acceptedRequestId && reqId === acceptedRequestId) return;

    const otherReq = pendingRequests.get(reqId);
    if (otherReq) {
      // ✅ Use safe delete - will clear timeout automatically
      deletePendingRequest(reqId);
      
      // ✅ Only send declined if opponent is not in a game
      if (!otherReq.opponent.isAI) {
        const otherClient = clients.get(otherReq.opponent._id);
        if (otherClient && !otherClient.inGameWith) {
          otherClient.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
            data: { 
              requestId: reqId, 
              reason: 'Request cancelled',
              revoked: true 
            },
          }));
        } else if (otherClient && otherClient.inGameWith) {
          console.log(`[Tournament] 🔇 Not sending cancelled message to ${otherReq.opponent._id} - already in game`);
        }
      }
    }
  });

  broadcastRequests.delete(broadcastId);
};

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
      stake: tournament.stake || { amount: 0, charge: 0, points: 0 },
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

    if (!userDoc) return null;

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

  const stake = tournament.stake || { amount: 0, charge: 0 };
  const required = (stake.amount || 0) + (stake.charge || 0);
  
  if (user.balance < required) {
    return { eligible: false, reason: `Insufficient balance. Need ${required}, have ${user.balance}`, userBalance: user.balance };
  }

  // ✅ Use strict busy check
  if (isPlayerBusy(user._id)) {
      return { eligible: false, reason: 'Already in a game', userBalance: user.balance };
  }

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
    // ✅ Check if player is in game before sending error
    const client = Array.from(clients.values()).find(c => c.ws === ws);
    if (client && !client.inGameWith) {
      ws.send(JSON.stringify({ type: 'ERROR', message }));
    } else if (client && client.inGameWith) {
      console.log(`[Tournament] 🔇 Not sending error to player - already in game`);
    } else {
      // No client found, send anyway (fallback)
      ws.send(JSON.stringify({ type: 'ERROR', message }));
    }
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
  UserModel: Model<any>
): Promise<TournamentOpponent[]> {
  try {
    const stake = tournament.stake || { amount: 0, charge: 0 };
    const requiredCredits = (stake.amount || 0) + (stake.charge || 0);
    
    // Default search for online users
    // ✅ Filter using strict busy check to avoid stale states
    const onlineUserIds = Array.from(clients.keys());
    const candidates = onlineUserIds.filter(
      (_id) => !isPlayerBusy(_id) && _id !== requestingUser._id,
    );

    let queryConditions: any = { 
        _id: { $in: candidates },
        balance: { $gte: requiredCredits },
        isAI: { $ne: true }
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

    let eligibleOpponentsRaw = await UserModel.find(queryConditions)
      .select('_id username avatar balance isAI tournamentProgress')
      .limit(10) 
      .lean();

    // Fallback to AI logic if enabled and no humans found
    if (eligibleOpponentsRaw.length === 0 && allowAIUsers) {
        console.log(`[Tournament] No humans found. Falling back to AI search.`);
        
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

    for (const opponent of eligibleOpponentsRaw) {
        const tp = opponent.tournamentProgress?.find(
            (t: any) => t.tournamentId.toString() === tournamentId
        );
        let effectiveLevel = tp?.currentLevel || 0;
        
        if (opponent.isAI) {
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

async function sendTournamentRequestsToAll(
  user: UserWithTournamentData,
  eligibleOpponents: TournamentOpponent[],
  tournament: TournamentData,
  models: GameModels,
  isTargeted: boolean = false,
): Promise<{ broadcastId: string; sentRequestIds: string[] }> {
  const broadcastId = generateId();
  const sentRequestIds: string[] = [];

  // Create the broadcast tracker
  const broadcast: BroadcastRequest = {
    requesterId: user._id,
    tournamentId: tournament._id,
    sentRequestIds: [],
    isCompleted: false,
    timeout: setTimeout(() => {
      cancelBroadcast(broadcastId, null);
    }, 30000), // 30s timeout
  };
  broadcastRequests.set(broadcastId, broadcast);

  for (const opponent of eligibleOpponents) {
    if (opponent.isAI) continue; // AI handled separately if targeted, or ignored here for broadcasts

    const requestId = generateId();
    sentRequestIds.push(requestId);
    broadcast.sentRequestIds.push(requestId);

    const requestPayload = {
      requestId,
      sender: {
        _id: user._id,
        username: user.username,
        avatar: user.avatar,
      },
      tournament: {
        _id: tournament._id,
        name: tournament.name,
        stake: tournament.stake,
        matchFormat: tournament.matchFormat
      },
      gameType: GAME_TYPES.TOURNAMENT,
      timestamp: Date.now(),
      broadcastId
    };

    // Store in pending requests
    pendingRequests.set(requestId, {
      id: requestId,
      requester: { ...user, isAI: false },
      opponent: { ...opponent, isAI: false },
      gameType: GAME_TYPES.TOURNAMENT,
      tournamentId: tournament._id,
      betAmount: (tournament.stake?.amount || 0) + (tournament.stake?.charge || 0),
      timestamp: Date.now(),
      broadcastId,
      timeout: setTimeout(() => {
        // ✅ Individual request timeout cleanup
        deletePendingRequest(requestId);
      }, 30000)
    });

    // ✅ Only send request if opponent is not in a game
    const client = clients.get(opponent._id);
    if (client && client.ws.readyState === 1 && !client.inGameWith) {
      client.ws.send(JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST,
        data: requestPayload
      }));
    } else if (client && client.inGameWith) {
      console.log(`[Tournament] 🔇 Not sending request to ${opponent._id} - already in game`);
      // Clean up this specific request since it can't be delivered
      deletePendingRequest(requestId); // ✅ Use safe delete
      const index = broadcast.sentRequestIds.indexOf(requestId);
      if (index > -1) {
        broadcast.sentRequestIds.splice(index, 1);
      }
    } else {
       // Send push notification if configured and player is offline
       // sendGameRequestNotification(...)
    }
  }
  
  return { broadcastId, sentRequestIds };
}

// --------------------------------------------------------------------------------
// 🚀 MAIN HANDLER: TOURNAMENT REQUEST
// --------------------------------------------------------------------------------

export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  console.log(`[TOURNAMENT-DEBUG] 🏁 START Request for Tournament: ${data.tournamentId}`);
  

  if (!ws.db) {
    console.error(`[TOURNAMENT-DEBUG] ❌ No DB Context`);
    return sendError(ws, "Internal Error: Database context missing");
  }
  const { User, Tournament, Prize, AppVersion, GameSession } = ws.db;
  const models = { User, Tournament, Prize, AppVersion, GameSession };

  const { tournamentId, level, opponent } = data;
  const userId = ws._id;

  if (!opponent.isAI || opponent._id !== "69854aa012f6b73fc7709b66") {
    return console.log(`[TOURNAMENT-DEBUG] ❌ Blocked non-demo user: ${ws._id}`);
  }

  if (!userId || !tournamentId) {
    console.error(`[TOURNAMENT-DEBUG] ❌ Missing Params. User: ${userId}, Tourn: ${tournamentId}`);
    return sendError(ws, "Invalid request parameters");
  }

  // ✅ EARLY CHECK: Don't process if player is already in game
  const requestingClient = clients.get(userId);
  if (requestingClient && requestingClient.inGameWith) {
    console.log(`[TOURNAMENT-DEBUG] 🔇 Silent reject: User ${userId} already in game`);
    return; // Silent return - no message sent
  }

  // ✅ 0. FAST CHECK: BLOCK IF IN ACTIVE GAME
  if (isPlayerBusy(userId)) {
      console.error(`[TOURNAMENT-DEBUG] ❌ Blocked: User ${userId} is in an active game`);
      return sendError(ws, 'You are currently in an active game.');
  }

  // ✅ 0.1 FAST CHECK: BLOCK IF PENDING REQUESTS EXIST
  if (hasPendingRequests(userId)) {
      console.error(`[TOURNAMENT-DEBUG] ❌ Blocked: User ${userId} has pending requests`);
      return sendError(ws, 'You have a pending game request. Please wait or cancel it.');
  }

  try {
    // 1. Validate User
    const userWithData = await getUserWithTournamentData(userId, User);
    if (!userWithData) {
      console.error(`[TOURNAMENT-DEBUG] ❌ User not found`);
      return sendError(ws, 'User not found');
    }

    // 2. Validate Tournament
    const tournament = await getTournamentById(tournamentId, Tournament);
    if (!tournament) {
      console.error(`[TOURNAMENT-DEBUG] ❌ Tournament not found`);
      return sendError(ws, 'Tournament not found or inactive');
    }

    // 3. Check Eligibility
    const eligibilityCheck = validateUserEligibility(userWithData, tournament);
    if (!eligibilityCheck.eligible) {
      console.error(`[TOURNAMENT-DEBUG] ❌ Not Eligible: ${eligibilityCheck.reason}`);
      return sendError(ws, eligibilityCheck.reason || 'Not eligible');
    }

    // 4. Determine Level & Target
    const currentLevel = level || getUserTournamentLevel(userWithData, tournamentId);
    const targetOpponentId = opponent?._id;
    
    let eligibleOpponents: TournamentOpponent[] = [];

    // --------------------------------------------------------
    // ✅ 5. TARGETED REQUEST LOGIC (AI OR HUMAN)
    // --------------------------------------------------------
    if (targetOpponentId) {
        if (targetOpponentId === userId) return sendError(ws, "Cannot challenge yourself");

        console.log(`[TOURNAMENT-DEBUG] 🎯 Direct Target Opponent ID: ${targetOpponentId}`);

        // Fetch opponent directly (Bypassing search)
        const targetUser = await User.findById(targetOpponentId)
            .select('_id username avatar balance isAI tournamentProgress')
            .lean();

        if (!targetUser) {
            // ✅ Only send declined if requester is not in game
            if (!requestingClient || !requestingClient.inGameWith) {
                return ws.send(JSON.stringify({
                    type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                    data: { message: 'Opponent not found.', tournamentId, currentLevel },
                }));
            } else {
                console.log(`[TOURNAMENT-DEBUG] 🔇 Not sending 'opponent not found' - requester in game`);
                return;
            }
        }

        // --- AI TARGET ---
        if (targetUser.isAI) {
            console.log(`[TOURNAMENT-DEBUG] 🤖 Target is AI. Redirecting to AI Handler...`);
            const aiPayload = {
                ...data,
                gameType: GAME_TYPES.TOURNAMENT,
                stake: tournament.stake || { amount: 0, charge: 0 },
                user: userWithData,
                opponent: targetUser
            };
            await handleAIGameRequest({ ws, data: aiPayload });
            console.log(`[TOURNAMENT-DEBUG] ✅ Handed off to AI Handler successfully.`);
            return;
        }

        // --- HUMAN TARGET ---
        // Validate Human Target availability
        const targetClient = clients.get(targetOpponentId);
        
        if (!targetClient) {
            // ✅ Only send declined if requester is not in game
            if (!requestingClient || !requestingClient.inGameWith) {
                return ws.send(JSON.stringify({
                    type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                    data: { message: 'Opponent is offline.', tournamentId, currentLevel },
                }));
            } else {
                console.log(`[TOURNAMENT-DEBUG] 🔇 Not sending 'opponent offline' - requester in game`);
                return;
            }
        }
        
        // ✅ Check if opponent is busy using strict check OR inGame flag
        if (isPlayerBusy(targetOpponentId) || targetClient.inGameWith) {
            // ✅ Only send declined if requester is not in game
            if (!requestingClient || !requestingClient.inGameWith) {
                return ws.send(JSON.stringify({
                    type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                    data: { message: 'Opponent is busy in another game.', tournamentId, currentLevel },
                }));
            } else {
                console.log(`[TOURNAMENT-DEBUG] 🔇 Not sending 'opponent busy' - requester in game`);
                return;
            }
        }

        // Validate Eligibility (Balance)
        const stake = tournament.stake || { amount: 0, charge: 0 };
        const required = (stake.amount || 0) + (stake.charge || 0);
        if ((targetUser.balance || 0) < required) {
            // ✅ Only send declined if requester is not in game
            if (!requestingClient || !requestingClient.inGameWith) {
                return ws.send(JSON.stringify({
                    type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                    data: { message: 'Opponent has insufficient balance.', tournamentId, currentLevel },
                }));
            } else {
                console.log(`[TOURNAMENT-DEBUG] 🔇 Not sending 'insufficient balance' - requester in game`);
                return;
            }
        }

        // Validate Level Logic (Optional: if you want to enforce specific levels)
        const targetTp = targetUser.tournamentProgress?.find((t: any) => t.tournamentId.toString() === tournamentId);
        const targetLevel = targetTp?.currentLevel || 1;

        // Add to eligible list
        eligibleOpponents.push({
            _id: targetUser._id.toString(),
            username: targetUser.username,
            avatar: targetUser.avatar,
            balance: targetUser.balance || 0,
            isAI: false,
            currentLevel: targetLevel
        });

    } else {
        // --------------------------------------------------------
        // 6. OPEN SEARCH FLOW (No Target)
        // --------------------------------------------------------
        console.log(`[TOURNAMENT-DEBUG] 🔍 No target. Searching for eligible opponents...`);
        eligibleOpponents = await findTournamentOpponents(
          userWithData,
          tournamentId,
          currentLevel,
          tournament,
          User
        );
    }

    if (eligibleOpponents.length === 0) {
      console.log(`[TOURNAMENT-DEBUG] ⚠️ No opponents found.`);
      const msg = targetOpponentId ? 'Selected opponent unavailable.' : 'No eligible opponents found.';
      
      // ✅ Only send declined if requester is not in game
      if (!requestingClient || !requestingClient.inGameWith) {
        return ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          data: { message: msg, tournamentId: tournament._id, tournamentName: tournament.name, currentLevel },
        }));
      } else {
        console.log(`[TOURNAMENT-DEBUG] 🔇 Not sending 'no opponents' - requester in game`);
        return;
      }
    }

    // Send requests
    console.log(`[TOURNAMENT-DEBUG] 📤 Sending requests to ${eligibleOpponents.length} opponents.`);
    await sendTournamentRequestsToAll(userWithData, eligibleOpponents, tournament, models, !!targetOpponentId);

  } catch (error) {
    console.error('[TOURNAMENT-DEBUG] ❌ Fatal Error:', error);
    sendError(ws, 'Failed to process tournament request');
  }
};

export const handleTournamentAcceptance = async ({ ws, data }: WsRequestProps) => {
  const { requestId, accepted } = data;
  if (!ws.db) return sendError(ws, "Internal Error");
  // Logic to handle acceptance would import 'processGameAcceptance' or similar
  // For now, this is a placeholder matching the provided snippet structure
  console.log(`[TOURNAMENT] Request ${requestId} accepted: ${accepted}`);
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

export { validateUserEligibility as validateTournamentPaymentHelper };