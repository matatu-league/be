// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { encryptJSON } from '../../utils';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import { cancelBroadcast, GAME_TYPES } from './tournaments';

/**
 * ✅ REQUEST STATUS MANAGEMENT
 * Prevents race conditions by marking requests as processing
 */
type RequestStatus = 'pending' | 'processing' | 'completed' | 'failed';

interface PendingRequest {
  user: any;
  opponent: any;
  requester?: any;
  gameType: string;
  stake?: any;
  betAmount?: number;
  skipBalanceCheck?: boolean;
  isContinuation?: boolean;
  tournamentId?: string;
  broadcastId?: string;
  timeout: NodeJS.Timeout | null;
  status: RequestStatus; 
  processingBy?: string; 
  rules?: 'JOKERS' | 'CLASSIC'; 
}

/**
 * ✅ ATOMIC REQUEST CLAIM
 */
const claimRequest = (requestId: string, handlerId: string): boolean => {
  const request = pendingRequests.get(requestId) as PendingRequest;
  if (!request) return false;
  
  if (!request.status) {
    request.status = 'pending';
  }
  
  if (request.status !== 'pending') {
    return false;
  }
  
  request.status = 'processing';
  request.processingBy = handlerId;
  
  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }
  
  return true;
};

const deletePendingRequest = (requestId: string, reason: string = 'unknown'): boolean => {
  const request = pendingRequests.get(requestId) as PendingRequest;
  if (!request) return false;
  
  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }
  
  pendingRequests.delete(requestId);
  return true;
};

const markRequestFailed = (requestId: string, reason: string): void => {
  const request = pendingRequests.get(requestId) as PendingRequest;
  if (request && request.status === 'processing') {
    request.status = 'failed';
    setTimeout(() => deletePendingRequest(requestId, `failed: ${reason}`), 1000);
  }
};

const isPlayerInActiveGame = (playerId: string): { inGame: boolean; gameId?: string } => {
  const gameId = playerGameMap.get(playerId);
  
  if (!gameId) {
    return { inGame: false };
  }
  
  const game = gameStates.get(gameId);
  
  if (!game) {
    playerGameMap.delete(playerId);
    
    const client = clients.get(playerId);
    if (client) {
      client.inGameWith = undefined;
      client.gameId = undefined;
      client.activeStake = undefined;
    }
    
    return { inGame: false };
  }
  
  if (!game.players?.[playerId]) {
    playerGameMap.delete(playerId);
    return { inGame: false };
  }
  
  return { inGame: true, gameId };
};

const isWebSocketReady = (ws: any): boolean => {
  return ws && ws.readyState === 1; 
};

const sendError = (ws: any, message: string, code?: string): void => {
  if (!isWebSocketReady(ws)) {
    return;
  }
  
  ws.send(JSON.stringify({
    type: 'ERRO',
    message,
    code,
  }));
};

/**
 * ✅ CLEANUP PLAYER REQUESTS & NOTIFY 3RD PARTIES
 * Removes all pending requests involving specific players and notifies third parties.
 * This is crucial for multi-request functionality: when a user accepts one request,
 * all their other pending requests to/from other users are safely cancelled.
 */
const cleanupPlayerRequests = (userId: string, opponentId: string): number => {
  let cleanedCount = 0;
  
  for (const [reqId, req] of pendingRequests.entries()) {
    const request = req as PendingRequest;
    
    if (request.status && request.status !== 'pending') continue;
    
    const rUserId = String(request.user?._id || request.requester?._id);
    const rOpponentId = request.opponent ? String(request.opponent._id) : null;
    
    const involvesUser = rUserId === userId || rOpponentId === userId;
    const involvesOpponent = rUserId === opponentId || rOpponentId === opponentId;
    
    if (involvesUser || involvesOpponent) {
      
      let thirdPartyId = null;
      if (involvesUser) {
        thirdPartyId = rUserId === userId ? rOpponentId : rUserId;
      } else if (involvesOpponent) {
        thirdPartyId = rUserId === opponentId ? rOpponentId : rUserId;
      }

      if (thirdPartyId && thirdPartyId !== userId && thirdPartyId !== opponentId) {
        const thirdPartyClient = clients.get(thirdPartyId);
        if (thirdPartyClient && isWebSocketReady(thirdPartyClient.ws)) {
          thirdPartyClient.ws.send(JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: 'The player is now in another game.',
            reason: 'PLAYER_BUSY'
          }));
        }
      }

      deletePendingRequest(reqId, 'player now in game');
      cleanedCount++;
    }
  }
  
  return cleanedCount;
};

interface HandleGameRequestAcceptedProps {
  ws: any;
  data: {
    requestId: string;
  };
}

export const handleGameRequestAccepted = async ({
  ws,
  data,
}: HandleGameRequestAcceptedProps): Promise<void> => {
  const { requestId } = data;
  const handlerId = `accept-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

  if (!ws.db) {
    sendError(ws, 'Server configuration error');
    return;
  }
  
  if (!isWebSocketReady(ws)) {
    return;
  }
  
  const { User: UserModel } = ws.db;

  if (!claimRequest(requestId, handlerId)) {
    sendError(ws, 'Request already processed or expired', 'REQUEST_ALREADY_PROCESSED');
    return;
  }
  
  const request = pendingRequests.get(requestId) as PendingRequest;
  
  if (!request) {
    sendError(ws, 'Request no longer available');
    return;
  }

  try {
    const user = request.user || request.requester;
    const opponent = request.opponent;
    const { gameType } = request;

    if (!user || !user._id || !opponent || !opponent._id) {
      markRequestFailed(requestId, 'missing participants');
      sendError(ws, 'Invalid request data - missing participants');
      return;
    }

    const userId = String(user._id);
    const opponentId = String(opponent._id);

    const skipBalanceCheck = request.skipBalanceCheck === true || request.isContinuation === true;
    
    let stake = request.stake;
    if (!stake) {
      if (request.betAmount !== undefined) {
        stake = { amount: request.betAmount, charge: 0, points: 0 };
      } else {
        stake = { amount: 0, charge: 0, points: 0 };
      }
    }

    const userGameCheck = isPlayerInActiveGame(userId);
    const opponentGameCheck = isPlayerInActiveGame(opponentId);

    if (userGameCheck.inGame || opponentGameCheck.inGame) {
      console.error(`[GAME_ACCEPT] ❌ BLOCKED: Player already in active game`);
      
      markRequestFailed(requestId, 'player busy');
      
      const userClient = clients.get(userId);
      const opponentClient = clients.get(opponentId);
      
      if (userClient && !userClient.inGameWith && isWebSocketReady(userClient.ws)) {
        userClient.ws.send(JSON.stringify({ 
          type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
          message: 'You or your opponent are already in an active game.',
          reason: 'PLAYER_BUSY'
        }));
      }
      
      if (opponentClient && !opponentClient.inGameWith && isWebSocketReady(opponentClient.ws)) {
        opponentClient.ws.send(JSON.stringify({ 
          type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
          message: 'You or your opponent are already in an active game.',
          reason: 'PLAYER_BUSY'
        }));
      }
      
      return;
    }

    const [dbUser, dbOpponent] = await Promise.all([
      UserModel.findOne({ _id: userId }).lean(),
      UserModel.findOne({ _id: opponentId }).lean(),
    ]);

    if (!dbUser || !dbOpponent) {
      console.error(`[GAME_ACCEPT] ❌ DB Lookup Failed`);
      markRequestFailed(requestId, 'user not found in DB');
      sendError(ws, 'User not found in database', 'USER_NOT_FOUND');
      return;
    }

    const dbUserId = String(dbUser._id);
    const dbOpponentId = String(dbOpponent._id);

    if (!skipBalanceCheck) {
      const totalRequired = (stake.amount || 0) + (stake.charge || 0);

      const userBalance = dbUser.balance || 0;
      if (userBalance < totalRequired) {
        console.error(`[GAME_ACCEPT] ❌ User insufficient balance: ${userBalance} < ${totalRequired}`);
        markRequestFailed(requestId, 'user insufficient balance');
        
        const userClient = clients.get(userId);
        const opponentClient = clients.get(opponentId);
        
        if (userClient && isWebSocketReady(userClient.ws)) {
          userClient.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: `Insufficient balance. Required: ${totalRequired}, Available: ${userBalance}`, 
            code: 'INSUFFICIENT_BALANCE_USER' 
          }));
        }
        
        if (opponentClient && isWebSocketReady(opponentClient.ws)) {
          opponentClient.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: 'Opponent has insufficient balance', 
            code: 'OPPONENT_INSUFFICIENT_BALANCE' 
          }));
        }
        
        return;
      }

      const opponentBalance = dbOpponent.balance || 0;
      if (opponentBalance < totalRequired) {
        console.error(`[GAME_ACCEPT] ❌ Opponent insufficient balance: ${opponentBalance} < ${totalRequired}`);
        markRequestFailed(requestId, 'opponent insufficient balance');
        
        const userClient = clients.get(userId);
        const opponentClient = clients.get(opponentId);
        
        if (opponentClient && isWebSocketReady(opponentClient.ws)) {
          opponentClient.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: `Insufficient balance. Required: ${totalRequired}, Available: ${opponentBalance}`, 
            code: 'INSUFFICIENT_BALANCE_OPPONENT' 
          }));
        }
        
        if (userClient && isWebSocketReady(userClient.ws)) {
          userClient.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: 'Opponent has insufficient balance', 
            code: 'OPPONENT_INSUFFICIENT_BALANCE' 
          }));
        }
        
        return;
      }
    }

    if (request.gameType === GAME_TYPES.TOURNAMENT && request.broadcastId) {
      try {
        cancelBroadcast(request.broadcastId, requestId);
      } catch (err) {
        console.error(`[GAME_ACCEPT] ⚠️ Failed to cancel broadcast:`, err);
      }
    }

    let gameState;
    let tournamentMatchResult;
    
    try {
      const initResult = await initializeDeck({
        user: { ...dbUser, _id: dbUserId }, 
        opponent: { ...dbOpponent, _id: dbOpponentId },
        stake: stake,
        gameType,
        tournamentId: request.tournamentId,
        models: ws.db,
        skipWalletCharge: skipBalanceCheck,
        rules: request.rules || 'JOKERS'
      });
      
      gameState = initResult.gameState;
      tournamentMatchResult = initResult.tournamentMatchResult;
      
    } catch (initError) {

      markRequestFailed(requestId, 'game init failed');
      
      const userClient = clients.get(userId);
      const opponentClient = clients.get(opponentId);
      
      if (userClient && isWebSocketReady(userClient.ws)) {
        userClient.ws.send(JSON.stringify({ 
          type: 'ERRO', 
          message: 'Failed to create game. Please try again.', 
          code: 'GAME_INIT_FAILED' 
        }));
      }
      
      if (opponentClient && isWebSocketReady(opponentClient.ws)) {
        opponentClient.ws.send(JSON.stringify({ 
          type: 'ERRO', 
          message: 'Failed to create game. Please try again.', 
          code: 'GAME_INIT_FAILED' 
        }));
      }
      
      return;
    }

    playerGameMap.set(dbUserId, gameState.gameId);
    playerGameMap.set(dbOpponentId, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);
    
    request.status = 'completed';
    deletePendingRequest(requestId, 'game started');
    
    // ✅ This effectively cleans up all other active requests sent or received by these users
    cleanupPlayerRequests(userId, opponentId);
 
    broadcastOnlineUsers();

    const response = {
      type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
      data: {
        gameState: encryptJSON(gameState),
      },
    };

    const userClient = clients.get(userId);
    const opponentClient = clients.get(opponentId);

    if (userClient) {
      userClient.inGameWith = opponentId;
      userClient.gameId = gameState.gameId;
      if (isWebSocketReady(userClient.ws)) {
        userClient.ws.send(JSON.stringify(response));
      }
    }
    
    if (opponentClient) {
      opponentClient.inGameWith = userId;
      opponentClient.gameId = gameState.gameId;
      if (isWebSocketReady(opponentClient.ws)) {
        opponentClient.ws.send(JSON.stringify(response));
      }
    }

    if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
      if (!request.isContinuation) {
        try {
          await Promise.all([
            UserModel.updateOne(
              { _id: dbUserId, 'tournamentProgress.tournamentId': request.tournamentId },
              {
                $addToSet: { 'tournamentProgress.$.opponentsPlayed': dbOpponentId },
                $set: { 'tournamentProgress.$.lastUpdated': new Date() },
              },
            ),
            UserModel.updateOne(
              { _id: dbOpponentId, 'tournamentProgress.tournamentId': request.tournamentId },
              {
                $addToSet: { 'tournamentProgress.$.opponentsPlayed': dbUserId },
                $set: { 'tournamentProgress.$.lastUpdated': new Date() },
              },
            ),
          ]);

        } catch (tournamentErr) {
          console.error(`[GAME_ACCEPT] ⚠️ Failed to update tournament progress:`, tournamentErr);
        }
      }
    }

  } catch (error) {
    markRequestFailed(requestId, 'unexpected error');
    
    if (isWebSocketReady(ws)) {
      ws.send(JSON.stringify({ 
        type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
        message: 'Server error processing acceptance. Please try again.', 
        code: 'SERVER_ERROR' 
      }));
    }
  }
};