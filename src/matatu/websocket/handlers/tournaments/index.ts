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
  inGameWith?: string;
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
  sentRequestIds: string[];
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
 * Also removes from parent broadcast's sentRequestIds
 */
const deletePendingRequest = (requestId: string, reason: string = 'unknown'): boolean => {
  const request = pendingRequests.get(requestId);
  if (!request) return false;

  // Clear timeout
  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }

  // ✅ FIX: Remove from parent broadcast if exists
  if (request.broadcastId) {
    const broadcast = broadcastRequests.get(request.broadcastId);
    if (broadcast) {
      const index = broadcast.sentRequestIds.indexOf(requestId);
      if (index > -1) {
        broadcast.sentRequestIds.splice(index, 1);
      }
    }
  }

  pendingRequests.delete(requestId);
  console.log(`[DELETE] Request ${requestId} deleted (${reason})`);
  return true;
};

// --- HELPERS ---

/**
 * ✅ IMPROVED: CHECK BUSY STATUS
 * Validates both gameMap and gameState existence
 */
const isPlayerBusy = (userId: string): boolean => {
  if (!userId) return false;

  // 1. Check Global Game Map
  const gameId = playerGameMap.get(userId);
  if (gameId) {
    const game = gameStates.get(gameId);
    if (game && game.players?.[userId]) {
      return true; // Busy in a valid game with proper player entry
    }
    
    // ✅ Cleanup stale mapping
    console.log(`[State] Cleaning stale game mapping for user ${userId}`);
    playerGameMap.delete(userId);
    
    const client = clients.get(userId);
    if (client) {
      client.inGameWith = undefined;
      client.gameId = undefined;
    }
  }

  // 2. Check Client Socket State
  const client = clients.get(userId);
  if (client && client.inGameWith) {
    // ✅ FIX: Validate the inGameWith actually exists
    const referencedGameId = client.gameId;
    if (referencedGameId && gameStates.has(referencedGameId)) {
      return true;
    }
    
    // Stale client state - clean it
    console.log(`[State] Cleaning stale client state for user ${userId}`);
    client.inGameWith = undefined;
    client.gameId = undefined;
  }

  return false;
};

/**
 * ✅ NEW: Check if specific pairing already has a pending request
 */
const hasPendingRequestBetween = (userId1: string, userId2: string): boolean => {
  for (const request of pendingRequests.values()) {
    const uId = request.user?._id?.toString() || request.requester?._id?.toString();
    const oId = request.opponent?._id?.toString();

    if ((uId === userId1 && oId === userId2) || (uId === userId2 && oId === userId1)) {
      return true;
    }
  }
  return false;
};

/**
 * Checks if a player has any outgoing or incoming requests pending.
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
 */
export const cancelRequestByRequestId = (targetRequestId: string) => {
  const pendingReq = pendingRequests.get(targetRequestId);
  
  if (pendingReq && pendingReq.broadcastId) {
    console.log(`[Cancel] Found broadcast ${pendingReq.broadcastId} via request ${targetRequestId}`);
    cancelBroadcast(pendingReq.broadcastId, null);
    return true;
  }
  
  if (pendingReq) {
     deletePendingRequest(targetRequestId, 'manual cancel');
     return true;
  }
  
  return false;
};

/**
 * ✅ IMPROVED: Cancels a broadcast with proper cleanup
 */
export const cancelBroadcast = (broadcastId: string, acceptedRequestId: string | null) => {
  const broadcast = broadcastRequests.get(broadcastId);
  if (!broadcast) return;

  broadcast.isCompleted = true;
  if (broadcast.timeout) {
    clearTimeout(broadcast.timeout);
    broadcast.timeout = null;
  }

  // Create a copy to avoid modification during iteration
  const requestsToCancel = [...broadcast.sentRequestIds];

  requestsToCancel.forEach((reqId) => {
    // Skip the request that was accepted (if any)
    if (acceptedRequestId && reqId === acceptedRequestId) return;

    const otherReq = pendingRequests.get(reqId);
    if (otherReq) {
      deletePendingRequest(reqId, 'broadcast cancelled');

      // Notify opponent only if they are human and NOT busy
      if (!otherReq.opponent?.isAI) {
        const otherClient = clients.get(otherReq.opponent._id);
        
        if (otherClient && !otherClient.inGameWith && !isPlayerBusy(otherReq.opponent._id)) {
          try {
            if (otherClient.ws.readyState === 1) {
              otherClient.ws.send(JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                data: {
                  requestId: reqId,
                  reason: 'Request cancelled',
                  revoked: true
                },
              }));
            }
          } catch (sendError) {
            console.error(`[Broadcast] Failed to notify ${otherReq.opponent._id}:`, sendError);
          }
        }
      }
    }
  });

  broadcastRequests.delete(broadcastId);
  console.log(`[Broadcast] Cancelled broadcast ${broadcastId}`);
};

const sendError = (ws: any, message: string) => {
  if (ws && ws.readyState === 1) {
    const client = Array.from(clients.values()).find((c) => c.ws === ws);
    if (!client || !client.inGameWith) {
      try {
        ws.send(JSON.stringify({ type: 'ERROR', message }));
      } catch (err) {
        console.error('[Error] Failed to send error message:', err);
      }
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
  // ✅ AI players don't need validation (infinite balance, always eligible)
  if (user.isAI) {
    return { eligible: true, userBalance: user.balance };
  }

  const stake = tournament.stake || { amount: 0, charge: 0 };
  const required = (stake.amount || 0) + (stake.charge || 0);

  if (user.balance < required) {
    return { eligible: false, reason: `Insufficient balance: ${required}`, userBalance: user.balance };
  }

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
      // ✅ NO BALANCE CHECK for AI - they have infinite balance
      const aiQuery: any = { isAI: true };
      if (opponentsPlayed.length > 0) aiQuery._id = { $nin: opponentsPlayed };
      
      eligibleOpponentsRaw = await UserModel.find(aiQuery)
        .select('_id username avatar balance isAI tournamentProgress')
        .limit(10)
        .lean();
      
      eligibleOpponentsRaw.sort(() => 0.5 - Math.random());
    }

    // 5. ✅ RE-VALIDATE: Filter out anyone who became busy during DB query
    const processedOpponents: TournamentOpponent[] = [];
    for (const opponent of eligibleOpponentsRaw) {
      const opponentId = opponent._id.toString();
      
      // ✅ Skip if now busy or already has pending request
      if (!opponent.isAI && (isPlayerBusy(opponentId) || hasPendingRequestBetween(requestingUser._id, opponentId))) {
        continue;
      }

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
          _id: opponentId,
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
): Promise<{ broadcastId: string; sentRequestIds: string[]; failedCount: number }> {
  
  const broadcastId = generateId();
  const sentRequestIds: string[] = [];
  let failedCount = 0;

  const broadcast: BroadcastRequest = {
    broadcastId,
    requesterId: user._id,
    tournamentId: tournament._id,
    sentRequestIds: [],
    isCompleted: false,
    timeout: null, // Set after loop completes
  };

  broadcastRequests.set(broadcastId, broadcast);

  try {
    for (const opponent of eligibleOpponents) {
      if (opponent.isAI) continue;

      // ✅ FINAL VALIDATION: Triple-check before creating request
      if (isPlayerBusy(opponent._id) || hasPendingRequestBetween(user._id, opponent._id)) {
        console.log(`[Tournament] Opponent ${opponent._id} busy or has pending request. Skipping.`);
        failedCount++;
        continue;
      }

      const requestId = generateId();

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
        broadcastId,
      };

      // ✅ FIX: Include status field
      pendingRequests.set(requestId, {
        id: requestId,
        requester: { ...user, isAI: false },
        opponent: { ...opponent, isAI: false },
        user: { ...user, _id: user._id },
        gameType: GAME_TYPES.TOURNAMENT,
        tournamentId: tournament._id,
        stake: tournament.stake,
        betAmount: (tournament.stake?.amount || 0) + (tournament.stake?.charge || 0),
        timestamp: Date.now(),
        broadcastId,
        status: 'pending', // ✅ CRITICAL FIX
        processingBy: undefined,
        timeout: setTimeout(() => deletePendingRequest(requestId, 'individual timeout'), 30000),
      });

      // Add to broadcast AFTER creating request
      broadcast.sentRequestIds.push(requestId);
      sentRequestIds.push(requestId);

      // ✅ SAFE SEND with try-catch
      const client = clients.get(opponent._id);
      if (client && client.ws.readyState === 1 && !client.inGameWith) {
        try {
          client.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST,
            data: requestPayload,
          }));
        } catch (sendError) {
          console.error(`[Tournament] Failed to send to ${opponent._id}:`, sendError);
          deletePendingRequest(requestId, 'send failed');
          failedCount++;
        }
      } else {
        console.log(`[Tournament] Client ${opponent._id} not ready for request`);
        deletePendingRequest(requestId, 'client not ready');
        failedCount++;
      }
    }

    // ✅ Set broadcast timeout AFTER all requests are created
    if (broadcast.sentRequestIds.length > 0) {
      broadcast.timeout = setTimeout(() => cancelBroadcast(broadcastId, null), 10000);
    } else {
      // No requests were successfully created - clean up broadcast
      broadcastRequests.delete(broadcastId);
    }

  } catch (error) {
    console.error('[Tournament] Error in sendTournamentRequestsToAll:', error);
    // ✅ Cleanup on error
    cancelBroadcast(broadcastId, null);
    throw error;
  }

  return { broadcastId, sentRequestIds, failedCount };
}

// --- MAIN HANDLER ---

export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  if (!ws.db) return sendError(ws, 'Internal Error: Database context missing');
  
  const { User, Tournament } = ws.db;
  const { tournamentId, level, opponent } = data;
  const userId = ws._id;

  if (!userId || !tournamentId) return sendError(ws, 'Invalid request parameters');

  // ✅ 1. CHECK REQUESTER STATUS
  if (isPlayerBusy(userId)) {
    return sendError(ws, 'You are currently in an active game.');
  }
  if (hasPendingRequests(userId)) {
    return sendError(ws, 'You have a pending game request. Please wait or cancel it.');
  }

  let createdBroadcastId: string | null = null;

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
      
      const targetUser = await User.findById(opponent._id)
        .select('_id username avatar balance isAI tournamentProgress')
        .lean();
          
      if (!targetUser) return sendError(ws, 'Opponent not found.');

      // AI Logic - no balance validation needed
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

      // ✅ Validate balance for HUMAN targeted opponent only
      const requiredCredits = (tournament.stake?.amount || 0) + (tournament.stake?.charge || 0);
      if (targetUser.balance < requiredCredits) {
        return ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          data: { message: 'Opponent has insufficient balance.', tournamentId },
        }));
      }

      // Check if Human Target is BUSY
      if (isPlayerBusy(targetUser._id.toString())) {
        return ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          data: { message: 'Opponent is currently in a game.', tournamentId },
        }));
      }

      // ✅ Check for duplicate request
      if (hasPendingRequestBetween(userId, targetUser._id.toString())) {
        return sendError(ws, 'You already have a pending request with this opponent.');
      }

      eligibleOpponents.push({
        _id: targetUser._id.toString(),
        username: targetUser.username,
        avatar: targetUser.avatar,
        balance: targetUser.balance,
        isAI: false,
        currentLevel: 1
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
    const result = await sendTournamentRequestsToAll(userWithData, eligibleOpponents, tournament);
    createdBroadcastId = result.broadcastId;

    console.log(`[Tournament] Sent ${result.sentRequestIds.length} requests, ${result.failedCount} failed`);

  } catch (error) {
    console.error('[Tournament] Fatal Error:', error);
    
    // ✅ FIX: Cleanup broadcast if it was created
    if (createdBroadcastId) {
      const broadcast = broadcastRequests.get(createdBroadcastId);
      if (broadcast) {
        cancelBroadcast(createdBroadcastId, null);
      }
    }
    
    sendError(ws, 'Failed to process tournament request');
  }
};