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
  status: RequestStatus; // ✅ Track processing status
  processingBy?: string; // ✅ Track which handler is processing
  rules?: 'JOKERS' | 'CLASSIC'; // ✅ Added rules to interface
}

/**
 * ✅ ATOMIC REQUEST CLAIM (FIXED)
 * Returns true only if this handler successfully claims the request
 * Now handles undefined status for backward compatibility
 */
const claimRequest = (requestId: string, handlerId: string): boolean => {
  const request = pendingRequests.get(requestId) as PendingRequest;
  if (!request) return false;
  
  // ✅ FIX: Initialize status if not set (backward compatibility)
  if (!request.status) {
    request.status = 'pending';
  }
  
  // Only claim if still pending
  if (request.status !== 'pending') {
    return false;
  }
  
  // Atomically claim the request
  request.status = 'processing';
  request.processingBy = handlerId;
  
  // Clear timeout to prevent it from firing during processing
  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }
  
  return true;
};

/**
 * ✅ SAFE DELETE: Safely delete a pending request
 */
const deletePendingRequest = (requestId: string, reason: string = 'unknown'): boolean => {
  const request = pendingRequests.get(requestId) as PendingRequest;
  if (!request) return false;
  
  // Clear timeout if still exists (safety net)
  if (request.timeout) {
    clearTimeout(request.timeout);
    request.timeout = null;
  }
  
  pendingRequests.delete(requestId);
  return true;
};

/**
 * ✅ MARK REQUEST AS FAILED
 * Marks request as failed but doesn't delete it immediately
 */
const markRequestFailed = (requestId: string, reason: string): void => {
  const request = pendingRequests.get(requestId) as PendingRequest;
  if (request && request.status === 'processing') {
    request.status = 'failed';
    // Schedule cleanup after a short delay to allow duplicate attempts to see the failure
    setTimeout(() => deletePendingRequest(requestId, `failed: ${reason}`), 1000);
  }
};

/**
 * ✅ VALIDATE ACTIVE GAME STATE
 * Checks if player is truly in an active game (not stale mapping)
 */
const isPlayerInActiveGame = (playerId: string): { inGame: boolean; gameId?: string } => {
  const gameId = playerGameMap.get(playerId);
  
  if (!gameId) {
    return { inGame: false };
  }
  
  const game = gameStates.get(gameId);
  
  // Stale mapping - cleanup
  if (!game) {
    playerGameMap.delete(playerId);
    
    // Also cleanup client state
    const client = clients.get(playerId);
    if (client) {
      client.inGameWith = undefined;
      client.gameId = undefined;
      client.activeStake = undefined;
    }
    
    return { inGame: false };
  }
  
  // Verify player is actually in the game state
  if (!game.players?.[playerId]) {
    playerGameMap.delete(playerId);
    return { inGame: false };
  }
  
  return { inGame: true, gameId };
};

/**
 * ✅ VALIDATE WEBSOCKET CONNECTION
 * Ensures WebSocket is open and ready to receive messages
 */
const isWebSocketReady = (ws: any): boolean => {
  return ws && ws.readyState === 1; // 1 = OPEN
};

/**
 * ✅ SEND ERROR SAFELY
 * Only sends error if WebSocket is open
 */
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
 * Removes all pending requests involving specific players and notifies third parties
 */
const cleanupPlayerRequests = (userId: string, opponentId: string): number => {
  let cleanedCount = 0;
  
  for (const [reqId, req] of pendingRequests.entries()) {
    const request = req as PendingRequest;
    
    // Skip if already being processed or completed
    if (request.status && request.status !== 'pending') continue;
    
    const rUserId = String(request.user?._id || request.requester?._id);
    const rOpponentId = request.opponent ? String(request.opponent._id) : null;
    
    const involvesUser = rUserId === userId || rOpponentId === userId;
    const involvesOpponent = rUserId === opponentId || rOpponentId === opponentId;
    
    if (involvesUser || involvesOpponent) {
      
      // ✅ Identify any 3rd party player waiting on this canceled request
      let thirdPartyId = null;
      if (involvesUser) {
        thirdPartyId = rUserId === userId ? rOpponentId : rUserId;
      } else if (involvesOpponent) {
        thirdPartyId = rUserId === opponentId ? rOpponentId : rUserId;
      }

      // ✅ Actively notify the 3rd party so their UI doesn't hang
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

  // ==========================================
  // 1. VALIDATE WS CONTEXT
  // ==========================================
  if (!ws.db) {
    sendError(ws, 'Server configuration error');
    return;
  }
  
  if (!isWebSocketReady(ws)) {
    return;
  }
  
  const { User: UserModel } = ws.db;

  // ==========================================
  // 2. ATOMIC REQUEST CLAIM
  // ==========================================
  if (!claimRequest(requestId, handlerId)) {
    sendError(ws, 'Request already processed or expired', 'REQUEST_ALREADY_PROCESSED');
    return;
  }
  
  const request = pendingRequests.get(requestId) as PendingRequest;
  
  // Double-check after claim (safety)
  if (!request) {
    sendError(ws, 'Request no longer available');
    return;
  }

  try {
    // ==========================================
    // 3. EXTRACT AND VALIDATE REQUEST DATA
    // ==========================================
    const user = request.user || request.requester;
    const opponent = request.opponent;
    const { gameType } = request;

    if (!user || !user._id || !opponent || !opponent._id) {
      markRequestFailed(requestId, 'missing participants');
      sendError(ws, 'Invalid request data - missing participants');
      return;
    }

    // ✅ ID SANITIZATION
    const userId = String(user._id);
    const opponentId = String(opponent._id);

    // ✅ STAKE VALIDATION & NORMALIZATION
    const skipBalanceCheck = request.skipBalanceCheck === true || request.isContinuation === true;
    
    let stake = request.stake;
    if (!stake) {
      if (request.betAmount !== undefined) {
        stake = { amount: request.betAmount, charge: 0, points: 0 };
      } else {
        stake = { amount: 0, charge: 0, points: 0 };
      }
    }

    // ==========================================
    // 4. ACTIVE GAME CHECK (RACE CONDITION PREVENTION)
    // ==========================================
    const userGameCheck = isPlayerInActiveGame(userId);
    const opponentGameCheck = isPlayerInActiveGame(opponentId);

    if (userGameCheck.inGame || opponentGameCheck.inGame) {
      console.error(`[GAME_ACCEPT] ❌ BLOCKED: Player already in active game`);
      
      markRequestFailed(requestId, 'player busy');
      
      // ✅ Only notify players who are NOT currently in a game
      const userClient = clients.get(userId);
      const opponentClient = clients.get(opponentId);
      
      // Check client state to avoid notifying players already in game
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

    // ==========================================
    // 5. DATABASE VALIDATION & BALANCE CHECK
    // ==========================================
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

    // ✅ BALANCE CHECK (unless skipped for tournament continuation)
    if (!skipBalanceCheck) {
      const totalRequired = (stake.amount || 0) + (stake.charge || 0);

      // Validate user balance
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

      // Validate opponent balance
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

    // ==========================================
    // 6. REVOKE TOURNAMENT BROADCAST (if applicable)
    // ==========================================
    if (request.gameType === GAME_TYPES.TOURNAMENT && request.broadcastId) {
      try {
        cancelBroadcast(request.broadcastId, requestId);
      } catch (err) {
        console.error(`[GAME_ACCEPT] ⚠️ Failed to cancel broadcast:`, err);
        // Non-fatal - continue with game creation
      }
    }

    // ==========================================
    // 7. INITIALIZE GAME STATE
    // ==========================================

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
        rules: request.rules || 'JOKERS' // ✅ Pass rules from request to initialization
      });
      
      gameState = initResult.gameState;
      tournamentMatchResult = initResult.tournamentMatchResult;
      
    } catch (initError) {

      markRequestFailed(requestId, 'game init failed');
      
      // Notify both players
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

    // ==========================================
    // 8. REGISTER GAME STATE (ATOMIC)
    // ==========================================
    // ✅ CRITICAL: Only set playerGameMap AFTER successful game creation
    playerGameMap.set(dbUserId, gameState.gameId);
    playerGameMap.set(dbOpponentId, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);
    
    // ==========================================
    // 9. CLEANUP PENDING REQUESTS
    // ==========================================
    // Mark this request as completed before deleting
    request.status = 'completed';
    deletePendingRequest(requestId, 'game started');
    
    // Clean up all other requests involving these players AND notify third parties
    cleanupPlayerRequests(userId, opponentId);
 
    // Update online user status
    broadcastOnlineUsers();

    // ==========================================
    // 10. SEND GAME STATE TO PLAYERS
    // ==========================================
    const response = {
      type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
      data: {
        gameState: encryptJSON(gameState),
      },
    };

    // ✅ Get fresh client references
    const userClient = clients.get(userId);
    const opponentClient = clients.get(opponentId);

    // ✅ CRITICAL FIX: Explicitly assign client connection states BEFORE sending broadcast
    // Without this, the server starts the game but the players' screens freeze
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

    // ==========================================
    // 11. TOURNAMENT DATABASE UPDATES
    // ==========================================
    if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
      
      // ✅ CRITICAL: Only update DB if this is an INITIAL ACCEPTANCE (not a continuation)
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
          // Non-fatal - game is already created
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
