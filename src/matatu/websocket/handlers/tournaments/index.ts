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
import { handleGameRequestAccepted } from '../handleGameRequestAccepted';

const allowAIUsers = false;

export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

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

export const broadcastRequests = new Map<string, BroadcastRequest>();

const deletePendingRequest = (requestId: string, reason: string = 'unknown'): boolean => {
  const request = pendingRequests.get(requestId);
  if (!request) return false;

  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }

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
  return true;
};

const isPlayerBusy = (userId: string): boolean => {
  if (!userId) return false;

  const gameId = playerGameMap.get(userId);
  if (gameId) {
    return true;
  }

  const client = clients.get(userId);
  if (client) {
    if (client.inGameWith || client.gameId) {
      return true;
    }
  }

  return false;
};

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

export const cancelRequestByRequestId = (targetRequestId: string) => {
  const pendingReq = pendingRequests.get(targetRequestId);
  
  if (pendingReq && pendingReq.broadcastId) {
    cancelBroadcast(pendingReq.broadcastId, null);
    return true;
  }
  
  if (pendingReq) {
     deletePendingRequest(targetRequestId, 'manual cancel');
     return true;
  }
  
  return false;
};

export const cancelBroadcast = (broadcastId: string, acceptedRequestId: string | null) => {
  const broadcast = broadcastRequests.get(broadcastId);
  if (!broadcast) return;

  broadcast.isCompleted = true;
  if (broadcast.timeout) {
    clearTimeout(broadcast.timeout);
    broadcast.timeout = null;
  }

  const requestsToCancel = [...broadcast.sentRequestIds];

  requestsToCancel.forEach((reqId) => {
    if (acceptedRequestId && reqId === acceptedRequestId) return;

    const otherReq = pendingRequests.get(reqId);
    if (otherReq) {
      deletePendingRequest(reqId, 'broadcast cancelled');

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

function validateUserEligibility(
  user: UserWithTournamentData,
  tournament: TournamentData
): { eligible: boolean; reason?: string; userBalance: number } {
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
    console.log(`[DEBUG_TOURNAMENT] Searching opponents for User: ${requestingUser._id}, Tournament: ${tournamentId}, Level: ${currentLevel}`);
    
    const stake = tournament.stake || { amount: 0, charge: 0 };
    const requiredCredits = (stake.amount || 0) + (stake.charge || 0);

    const onlineUserIds = Array.from(clients.keys());
    const candidates = onlineUserIds.filter((_id) => 
      _id !== requestingUser._id && !isPlayerBusy(_id)
    );

    let queryConditions: any = {
      _id: { $in: candidates },
      balance: { $gte: requiredCredits },
      isAI: { $ne: true }, // Humans ONLY first
    };

    if (tournament.type === 'private' && tournament.allowedUsers) {
      queryConditions._id = { $in: candidates.filter((id) => tournament.allowedUsers.includes(id)) };
    }

    const reqProgress = requestingUser.tournamentProgress?.find((tp) => tp.tournamentId === tournamentId);
    const opponentsPlayed = reqProgress?.opponentsPlayed || [];

    // Filter opponentsPlayed ONLY for Humans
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

    const processedOpponents: TournamentOpponent[] = [];

    // 1. Process Human Opponents
    let eligibleOpponentsRaw = await UserModel.find(queryConditions)
      .select('_id username avatar balance isAI tournamentProgress')
      .limit(10)
      .lean();

    for (const opponent of eligibleOpponentsRaw) {
      const opponentId = opponent._id.toString();
      
      if (isPlayerBusy(opponentId) || hasPendingRequestBetween(requestingUser._id, opponentId)) {
         continue; // Skips busy humans
      }

      const tp = opponent.tournamentProgress?.find((t: any) => t.tournamentId.toString() === tournamentId);
      let effectiveLevel = tp?.currentLevel || 0;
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
          isAI: false,
          currentLevel: tp?.currentLevel || 1,
        });
      }
    }

    // 2. AI FALLBACK FIX: Trigger if `processedOpponents.length === 0` (even if human query returned busy humans)
    if (processedOpponents.length === 0 && allowAIUsers) {
      console.log(`[DEBUG_TOURNAMENT] No valid human opponents available. Instantly fetching AIs for level ${currentLevel}...`);
      
      // Deliberately empty query targeting ONLY AIs to guarantee they match and can replay
      const aiQuery: any = { isAI: true };
      
      const aiOpponentsRaw = await UserModel.find(aiQuery)
        .select('_id username avatar balance isAI tournamentProgress')
        .limit(10)
        .lean();
      
      aiOpponentsRaw.sort(() => 0.5 - Math.random());

      for (const ai of aiOpponentsRaw) {
        processedOpponents.push({
          _id: ai._id.toString(),
          username: ai.username,
          avatar: ai.avatar,
          balance: ai.balance,
          isAI: true,
          currentLevel: currentLevel // Instantly adopt requested level to force play
        });
      }
    }

    return processedOpponents.slice(0, 10);
  } catch (error) {
    console.error('[Tournament] Error finding opponents:', error);
    return [];
  }
}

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
    timeout: null,
  };

  broadcastRequests.set(broadcastId, broadcast);

  try {
    for (const opponent of eligibleOpponents) {
      if (opponent.isAI) continue;

      if (isPlayerBusy(opponent._id) || hasPendingRequestBetween(user._id, opponent._id)) {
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
        status: 'pending', 
        processingBy: undefined,
        timeout: setTimeout(() => deletePendingRequest(requestId, 'individual timeout'), 30000),
      });

      broadcast.sentRequestIds.push(requestId);
      sentRequestIds.push(requestId);

      const client = clients.get(opponent._id);
      if (client && client.ws.readyState === 1 && !client.inGameWith) {
        try {
          client.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST,
            data: requestPayload,
          }));
        } catch (sendError) {
          deletePendingRequest(requestId, 'send failed');
          failedCount++;
        }
      } else {
        deletePendingRequest(requestId, 'client not ready');
        failedCount++;
      }
    }

    if (broadcast.sentRequestIds.length > 0) {
      broadcast.timeout = setTimeout(() => cancelBroadcast(broadcastId, null), 10000);
    } else {
      broadcastRequests.delete(broadcastId);
    }

  } catch (error) {
    console.error('[Tournament] Error in sendTournamentRequestsToAll:', error);
    cancelBroadcast(broadcastId, null);
    throw error;
  }

  return { broadcastId, sentRequestIds, failedCount };
}

export const handleTournamentRequest = async ({ ws, data }: WsRequestProps) => {
  if (!ws.db) return sendError(ws, 'Internal Error: Database context missing');
  
  const { User, Tournament } = ws.db;
  const { tournamentId, level, opponent } = data;
  const userId = ws._id;
  const currentLevel = level || 1;

  if (!userId || !tournamentId) return sendError(ws, 'Invalid request parameters');

  if (isPlayerBusy(userId)) {
    return sendError(ws, 'You are currently in an active game.');
  }

  let createdBroadcastId: string | null = null;

  try {
    const userWithData = await getUserWithTournamentData(userId, User);
    if (!userWithData) return sendError(ws, 'User not found');

    const tournament = await getTournamentById(tournamentId, Tournament);
    if (!tournament) return sendError(ws, 'Tournament not found or inactive');

    const eligibility = validateUserEligibility(userWithData, tournament);
    if (!eligibility.eligible) return sendError(ws, eligibility.reason || 'Not eligible');
 
    let eligibleOpponents: TournamentOpponent[] = [];

    // 1. EXPLICIT OPPONENT BRANCH
    if (opponent?._id) {
      if (opponent._id === userId) return sendError(ws, "Cannot challenge yourself");
      
      const targetUser = await User.findById(opponent._id)
        .select('_id username avatar balance isAI tournamentProgress')
        .lean();
          
      if (!targetUser) return sendError(ws, 'Opponent not found.');

      if (targetUser.isAI) {
        console.log(`[DEBUG_TOURNAMENT] >> EXPLICIT AI INTERCEPTION << Routing to AI Handler.`);
        const aiPayload = {
          ...data,
          gameType: GAME_TYPES.TOURNAMENT,
          stake: tournament.stake,
          user: userWithData,
          opponent: targetUser,
          level: currentLevel 
        };
        try {
          await handleAIGameRequest({ ws, data: aiPayload });
        } catch (e) {
          console.error(`[DEBUG_TOURNAMENT] ❌ AI Explicit Routing Failed:`, e);
          sendError(ws, 'Failed to process AI game logic internals.');
        }
        return;
      }

      // Human opponent validation
      const requiredCredits = (tournament.stake?.amount || 0) + (tournament.stake?.charge || 0);
      if (targetUser.balance < requiredCredits) {
        return ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          data: { message: 'Opponent has insufficient balance.', tournamentId },
        }));
      }

      if (isPlayerBusy(targetUser._id.toString())) {
        return ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          data: { message: 'Opponent is currently in a game.', tournamentId },
        }));
      }

      // --- MUTUAL REQUEST / AUTO-ACCEPT LOGIC ---
      let existingMutualRequest = null;
      let duplicateOutgoingRequest = false;

      for (const [reqId, request] of pendingRequests.entries()) {
        const reqUserId = request.requester?._id?.toString() || request.user?._id?.toString();
        const reqOppId = request.opponent?._id?.toString();

        // Check if the target user has already requested the current user for this tournament
        if (
          reqUserId === targetUser._id.toString() && 
          reqOppId === userId && 
          request.gameType === GAME_TYPES.TOURNAMENT &&
          request.tournamentId === tournamentId
        ) {
          existingMutualRequest = { id: reqId, ...request };
          break;
        } 
        // Check if the current user already sent a request to the target user
        else if (reqUserId === userId && reqOppId === targetUser._id.toString()) {
          duplicateOutgoingRequest = true;
        }
      }

      if (existingMutualRequest) {
        console.log(`[DEBUG_TOURNAMENT] Mutual tournament request detected. Auto-accepting for ${userId} and ${targetUser._id}`);
        
        // Cleanup the opponent's broadcast/timeouts before accepting
        if (existingMutualRequest.broadcastId) {
          cancelBroadcast(existingMutualRequest.broadcastId, existingMutualRequest.id);
        } else if (existingMutualRequest.timeout) {
          clearTimeout(existingMutualRequest.timeout);
        }

        // Trigger the standard acceptance flow
        await handleGameRequestAccepted({
          ws,
          data: {
            requestId: existingMutualRequest.id,
          },
        });
        return; // Halt further request creation
      }

      if (duplicateOutgoingRequest) {
        return sendError(ws, 'You already have a pending request with this opponent.');
      }
      // --- END MUTUAL REQUEST LOGIC ---

      eligibleOpponents.push({
        _id: targetUser._id.toString(),
        username: targetUser.username,
        avatar: targetUser.avatar,
        balance: targetUser.balance,
        isAI: false,
        currentLevel: 1
      });

    } else {
      // 2. RANDOM MATCHMAKING BRANCH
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

    // INTERCEPT AI TO BYPASS BROADCAST QUEUE
    const randomAiOpponent = eligibleOpponents.find(opp => opp.isAI);
    
    if (!opponent?._id && randomAiOpponent) {
      console.log(`[DEBUG_TOURNAMENT] >> RANDOM AI INTERCEPTION TRIGGERED << for AI: ${randomAiOpponent.username}`);
      
      const aiPayload = {
        ...data,
        gameType: GAME_TYPES.TOURNAMENT,
        stake: tournament.stake,
        user: userWithData,
        opponent: randomAiOpponent,
        level: currentLevel 
      };
      
      try {
        await handleAIGameRequest({ ws, data: aiPayload });
        console.log(`[DEBUG_TOURNAMENT] ✅ AI Handshake complete. Game Request accepted immediately.`);
      } catch (aiError) {
        console.error(`[DEBUG_TOURNAMENT] ❌ CRITICAL: handleAIGameRequest THREW AN ERROR:`, aiError);
        sendError(ws, 'Failed to process AI game logic internals.');
      }
      
      return; 
    }

    const result = await sendTournamentRequestsToAll(userWithData, eligibleOpponents, tournament);
    createdBroadcastId = result.broadcastId;

  } catch (error) {
    console.error(`[DEBUG_TOURNAMENT] Critical Matchmaking Error:`, error);
    if (createdBroadcastId) {
      const broadcast = broadcastRequests.get(createdBroadcastId);
      if (broadcast) {
        cancelBroadcast(createdBroadcastId, null);
      }
    }
    
    sendError(ws, 'Failed to process tournament request');
  }
};