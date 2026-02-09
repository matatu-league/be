// @ts-nocheck
import { Model } from 'mongoose';
import { WebSocketMessageType } from '@common/types/messageTypes';
import {
  clients,
  gameStates,
  pendingRequests,
  playerGameMap,
} from '../../state';
import { WsRequestProps, GameStake } from '../../types';
import { generateId } from '../../wsUtil';
// import { sendGameRequestNotification } from '@common/firebase/notifications'; // Uncomment if needed
import { handleAIGameRequest } from '@matatu/websocket/aiPlayer';

// --- CONFIGURATION ---
const allowAIUsers = true;

export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// --- INTERFACES ---

export interface PlayerData {
  ws: WebSocket & { _id: string };
  username: string;
  avatar: number;
  balance: number;
  stake: GameStake;
  lastActivity?: number;
  _id: string;
  inGameWith?: string; // Crucial: Tracks if player is currently locked in a game
  isAI?: boolean;
}

interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  GameSession: Model<any>;
  Prize: Model<any>;
  AppVersion: Model<any>;
}

export interface BroadcastRequest {
  broadcastId: string;
  requesterId: string;
  tournamentId: string;
  sentRequestIds: string[]; // List of all requestIds generated in this batch
  isCompleted: boolean;
  timeout: NodeJS.Timeout | null;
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

// --- STATE MANAGEMENT ---

export const broadcastRequests = new Map<string, BroadcastRequest>();

/**
 * ✅ SAFE DELETE: Safely delete a pending request and clear its timeout
 */
const deletePendingRequest = (requestId: string): boolean => {
  const request = pendingRequests.get(requestId);
  if (!request) return false;

  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }

  pendingRequests.delete(requestId);
  return true;
};

// --- HELPERS ---

/**
 * ✅ CHECK BUSY STATUS
 * Checks if a player is strictly in an active game using both
 * the global game map and the individual client socket state.
 */
const isPlayerBusy = (userId: string): boolean => {
  if (!userId) return false;

  // 1. Check Global Game Map (Server Authority)
  const gameId = playerGameMap.get(userId);
  if (gameId) {
    const game = gameStates.get(gameId);
    if (game) return true; // Busy in a valid game
    
    // Cleanup stale map if game doesn't exist
    console.log(`[State] Cleaning up stale game mapping for user ${userId}`);
    playerGameMap.delete(userId);
  }

  // 2. Check Client Socket State (Real-time Connection Authority)
  const client = clients.get(userId);
  if (client && client.inGameWith) {
    return true; // Busy based on socket property
  }

  return false;
};

/**
 * Checks if a player has any other outgoing or incoming requests pending.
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

/**
 * ✅ REVOKE VIA REQUEST ID
 * Finds the parent broadcast associated with a specific requestId and cancels it.
 * This allows the client to send a requestId to cancel, rather than needing the broadcastId.
 */
export const cancelRequestByRequestId = (targetRequestId: string) => {
  // 1. Find the request object
  const pendingReq = pendingRequests.get(targetRequestId);
  
  // 2. If found, use its broadcastId to cancel everything
  if (pendingReq && pendingReq.broadcastId) {
    console.log(`[Cancel] Found broadcast ${pendingReq.broadcastId} via request ${targetRequestId}`);
    cancelBroadcast(pendingReq.broadcastId, null);
    return true;
  }
  
  // 3. Fallback: If it's a loose request without a broadcast (rare), just delete it
  if (pendingReq) {
     deletePendingRequest(targetRequestId);
     return true;
  }
  
  return false;
};

/**
 * Cancels a broadcast and notifies all users involved (except the one who might have accepted).
 */
export const cancelBroadcast = (broadcastId: string, acceptedRequestId: string | null) => {
  const broadcast = broadcastRequests.get(broadcastId);
  if (!broadcast) return;

  broadcast.isCompleted = true;
  if (broadcast.timeout) clearTimeout(broadcast.timeout);

  // Iterate through all requests generated by this broadcast
  broadcast.sentRequestIds.forEach((reqId) => {
    // Skip the request that was accepted (if any)
    if (acceptedRequestId && reqId === acceptedRequestId) return;

    const otherReq = pendingRequests.get(reqId);
    if (otherReq) {
      deletePendingRequest(reqId);

      // Notify opponent only if they are human and NOT busy
      if (!otherReq.opponent.isAI) {
        const otherClient = clients.get(otherReq.opponent._id);
        
        // Double check they aren't in a game before sending "Cancelled"
        if (otherClient && !otherClient.inGameWith && !isPlayerBusy(otherReq.opponent._id)) {
          otherClient.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            data: {
              requestId: reqId,
              reason: 'Request cancelled',
              revoked: true
            },
          }));
        }
      }
    }
  });

  broadcastRequests.delete(broadcastId);
};

const sendError = (ws: any, message: string) => {
  if (ws && ws.readyState === 1) {
    // Don't send error if the user making the request is somehow already in game (race condition)
    const client = Array.from(clients.values()).find((c) => c.ws === ws);
    if (!client || !client.inGameWith) {
      ws.send(JSON.stringify({ type: 'ERROR', message }));
    }
  }
};

// --- DATABASE FETCHERS ---

async function getTournamentById(tournamentId: string, TournamentModel: Model<any>): Promise<TournamentData | null> {
  try {
    const tournament = await TournamentModel.findById(tournamentId).lean();
    if (!tournament) return null;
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
    console.error('[Tournament] Error fetching tournament:', error);
    return null;
  }
}

async function getUserWithTournamentData(userId: string, UserModel: Model<any>): Promise<UserWithTournamentData | null> {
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
      tournamentProgress: userDoc.tournamentProgress?.map((tp: any) => ({
          tournamentId: tp.tournamentId.toString(),
          currentLevel: tp.currentLevel || 1,
          status: tp.status,
          opponentsPlayed: tp.opponentsPlayed?.map((id: any) => id.toString()) || [],
          updatedAt: tp.updatedAt,
        })) || [],
    };
  } catch (error) {
    console.error('[Tournament] Error fetching user:', error);
    return null;
  }
}

// --- LOGIC: ELIGIBILITY & OPPONENTS ---

function validateUserEligibility(
  user: UserWithTournamentData,
  tournament: TournamentData
): { eligible: boolean; reason?: string; userBalance: number } {
  if (!allowAIUsers && user.isAI) return { eligible: false, reason: 'AI restricted', userBalance: user.balance };

  const stake = tournament.stake || { amount: 0, charge: 0 };
  const required = (stake.amount || 0) + (stake.charge || 0);

  if (user.balance < required) {
    return { eligible: false, reason: `Insufficient balance: ${required}`, userBalance: user.balance };
  }

  // ✅ Check if user is busy (Global Map OR Socket property)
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

    // 1. Get Online Users who are NOT Busy
    const onlineUserIds = Array.from(clients.keys());
    const candidates = onlineUserIds.filter((_id) => 
      _id !== requestingUser._id && !isPlayerBusy(_id)
    );

    // 2. Build Query
    let queryConditions: any = {
      _id: { $in: candidates },
      balance: { $gte: requiredCredits },
      isAI: { $ne: true },
    };

    // Private Filter
    if (tournament.type === 'private' && tournament.allowedUsers) {
      queryConditions._id = { $in: candidates.filter((id) => tournament.allowedUsers.includes(id)) };
    }

    // Level & History Filter
    const reqProgress = requestingUser.tournamentProgress?.find((tp) => tp.tournamentId === tournamentId);
    const opponentsPlayed = reqProgress?.opponentsPlayed || [];

    if (opponentsPlayed.length > 0 && tournament.levels > 1) {
      queryConditions._id['$nin'] = opponentsPlayed;
    }

    if (currentLevel > 1) {
      const levelConditions = [{
        tournamentProgress: {
          $elemMatch: {
            tournamentId: tournamentId,
            currentLevel: { $gte: currentLevel },
          },
        },
      }];
      if (levelConditions.length > 0) queryConditions.$or = levelConditions;
    }

    // 3. Execute DB Query
    let eligibleOpponentsRaw = await UserModel.find(queryConditions)
      .select('_id username avatar balance isAI tournamentProgress')
      .limit(10)
      .lean();

    // 4. Fallback to AI if allowed and empty
    if (eligibleOpponentsRaw.length === 0 && allowAIUsers) {
      const aiQuery: any = { isAI: true, balance: { $gte: requiredCredits } };
      if (opponentsPlayed.length > 0) aiQuery._id = { $nin: opponentsPlayed };
      
      eligibleOpponentsRaw = await UserModel.find(aiQuery)
        .select('_id username avatar balance isAI tournamentProgress')
        .limit(10)
        .lean();
      
      // Shuffle AI
      eligibleOpponentsRaw.sort(() => 0.5 - Math.random());
    }

    // 5. Process & Final Filter
    const processedOpponents: TournamentOpponent[] = [];
    for (const opponent of eligibleOpponentsRaw) {
      const tp = opponent.tournamentProgress?.find((t: any) => t.tournamentId.toString() === tournamentId);
      let effectiveLevel = opponent.isAI ? currentLevel : (tp?.currentLevel || 0);

      // Match Logic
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
    console.error('[Tournament] Error finding opponents:', error);
    return [];
  }
}

// --- BROADCAST LOGIC ---

async function sendTournamentRequestsToAll(
  user: UserWithTournamentData,
  eligibleOpponents: TournamentOpponent[],
  tournament: TournamentData
): Promise<{ broadcastId: string; sentRequestIds: string[] }> {
  
  const broadcastId = generateId();
  const sentRequestIds: string[] = [];

  const broadcast: BroadcastRequest = {
    broadcastId,
    requesterId: user._id,
    tournamentId: tournament._id,
    sentRequestIds: [],
    isCompleted: false,
    timeout: setTimeout(() => cancelBroadcast(broadcastId, null), 10000), // 10s auto-cancel
  };

  broadcastRequests.set(broadcastId, broadcast);

  for (const opponent of eligibleOpponents) {
    if (opponent.isAI) continue; 

    // ✅ FINAL BUSY CHECK: Before creating request, ensure opponent didn't just join a game
    if (isPlayerBusy(opponent._id)) {
        console.log(`[Tournament] Opponent ${opponent._id} became busy during process. Skipping.`);
        continue;
    }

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
        matchFormat: tournament.matchFormat,
      },
      gameType: GAME_TYPES.TOURNAMENT,
      timestamp: Date.now(),
      // We still include broadcastId for reference, but client can use requestId to revoke
      broadcastId, 
    };

    // Store Pending Request
    pendingRequests.set(requestId, {
      id: requestId,
      requester: { ...user, isAI: false },
      opponent: { ...opponent, isAI: false },
      gameType: GAME_TYPES.TOURNAMENT,
      tournamentId: tournament._id,
      betAmount: (tournament.stake?.amount || 0) + (tournament.stake?.charge || 0),
      timestamp: Date.now(),
      broadcastId,
      timeout: setTimeout(() => deletePendingRequest(requestId), 30000), // Individual backup timeout
    });

    // Send via WebSocket
    const client = clients.get(opponent._id);
    if (client && client.ws.readyState === 1 && !client.inGameWith) {
      client.ws.send(JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST,
        data: requestPayload,
      }));
    } else {
        // Cleanup if send failed
        deletePendingRequest(requestId);
    }
  }

  return { broadcastId, sentRequestIds };
}

// --- MAIN HANDLER ---

export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  if (!ws.db) return sendError(ws, 'Internal Error: Database context missing');
  
  const { User, Tournament } = ws.db;
  const { tournamentId, level, opponent } = data;
  const userId = ws._id;

  if (!userId || !tournamentId) return sendError(ws, 'Invalid request parameters');

  // ✅ 1. CHECK REQUESTER STATUS (BUSY?)
  // Check if they are already in game or have pending requests
  if (isPlayerBusy(userId)) {
    return sendError(ws, 'You are currently in an active game.');
  }
  if (hasPendingRequests(userId)) {
    return sendError(ws, 'You have a pending game request. Please wait or cancel it.');
  }

  try {
    const userWithData = await getUserWithTournamentData(userId, User);
    if (!userWithData) return sendError(ws, 'User not found');

    const tournament = await getTournamentById(tournamentId, Tournament);
    if (!tournament) return sendError(ws, 'Tournament not found or inactive');

    const eligibility = validateUserEligibility(userWithData, tournament);
    if (!eligibility.eligible) return sendError(ws, eligibility.reason || 'Not eligible');

    const currentLevel = level || 1; 
    let eligibleOpponents: TournamentOpponent[] = [];

    // --- CASE A: TARGETED REQUEST ---
    if (opponent?._id) {
        if (opponent._id === userId) return sendError(ws, "Cannot challenge yourself");
        
        // Fetch specific opponent
        const targetUser = await User.findById(opponent._id)
            .select('_id username avatar balance isAI tournamentProgress')
            .lean();
            
        if (!targetUser) return sendError(ws, 'Opponent not found.');

        // AI Logic
        if (targetUser.isAI) {
             const aiPayload = {
                ...data,
                gameType: GAME_TYPES.TOURNAMENT,
                stake: tournament.stake,
                user: userWithData,
                opponent: targetUser
            };
            return await handleAIGameRequest({ ws, data: aiPayload });
        }

        // Check if Human Target is BUSY
        if (isPlayerBusy(targetUser._id.toString())) {
             return ws.send(JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                data: { message: 'Opponent is currently in a game.', tournamentId },
            }));
        }

        eligibleOpponents.push({
            _id: targetUser._id.toString(),
            username: targetUser.username,
            avatar: targetUser.avatar,
            balance: targetUser.balance,
            isAI: false,
            currentLevel: 1 // Simplified level for target
        });

    } 
    // --- CASE B: OPEN SEARCH ---
    else {
        eligibleOpponents = await findTournamentOpponents(
            userWithData, 
            tournamentId, 
            currentLevel, 
            tournament, 
            User
        );
    }

    if (eligibleOpponents.length === 0) {
        return ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            data: { message: 'No eligible opponents found.', tournamentId, currentLevel },
        }));
    }

    // Send Requests
    await sendTournamentRequestsToAll(userWithData, eligibleOpponents, tournament);

  } catch (error) {
    console.error('[Tournament] Fatal Error:', error);
    sendError(ws, 'Failed to process tournament request');
  }
};
