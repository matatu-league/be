// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { encryptJSON } from '../../utils';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import { cancelBroadcast, GAME_TYPES } from './tournaments';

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

  // 1. VALIDATE WS CONTEXT
  if (!ws.db) {
    console.error(`[GAME_ACCEPT] ❌ CRITICAL: ws.db is undefined.`);
    return;
  }
  
  const { User: UserModel } = ws.db;

  const request = pendingRequests.get(requestId);

  // 2. VALIDATE REQUEST EXISTENCE
  if (!request) {
    console.error(`[GAME_ACCEPT] ❌ Request expired or missing in memory.`);
    ws.send(
      JSON.stringify({
        type: 'ERRO',
        message: 'Request expired or invalid',
      }),
    );
    return;
  }

  // ✅ DON'T DELETE REQUEST YET - Clear timeout only
  if (request.timeout) {
    clearTimeout(request.timeout);
  }
  
  // ✅ REVOKE BROADCAST IMMEDIATELY
  if (request.gameType === GAME_TYPES.TOURNAMENT && request.broadcastId) {
    cancelBroadcast(request.broadcastId, requestId);
  }

  try {
    const user = request.user || request.requester;
    const opponent = request.opponent;
    const { gameType } = request;

    // ✅ CHECK FOR SKIP BALANCE FLAG
    const skipBalanceCheck = request.skipBalanceCheck === true || request.isContinuation === true;

    // ✅ FIX: "stake" validation
    let stake = request.stake;
    if (!stake) {
        if (request.betAmount !== undefined) {
             stake = { amount: request.betAmount, charge: 0, points: 0 };
        } else {
             stake = { amount: 0, charge: 0, points: 0 };
        }
    }

    if (!user || !user._id || !opponent || !opponent._id) {
        console.error('[GAME_ACCEPT] ❌ Missing participants in request');
        ws.send(JSON.stringify({ type: 'ERRO', message: 'Invalid request data' }));
        return;
    }

    // 3. ID SANITIZATION
    const userId = String(user._id);
    const opponentId = String(opponent._id);

    // ==========================================
    // ✅ NEW: STRICT ACTIVE GAME CHECK (BEFORE DB)
    // ==========================================
    const userActiveGameId = playerGameMap.get(userId);
    const opponentActiveGameId = playerGameMap.get(opponentId);

    // Helper to verify if game actually exists in state (not stale)
    const isPlayerInActiveGame = (pid: string, gid: string | undefined) => {
        if (!gid) return false;
        const game = gameStates.get(gid);
        if (!game) {
            // Cleanup stale mapping
            playerGameMap.delete(pid);
            return false;
        }
        return true;
    };

    if (isPlayerInActiveGame(userId, userActiveGameId) || isPlayerInActiveGame(opponentId, opponentActiveGameId)) {
        console.error(`[GAME_ACCEPT] ❌ Blocked: One player is already in an active game.`);
        
        // Remove this request as it cannot be fulfilled
        deletePendingRequest(requestId); // ✅ Use safe delete

        // ✅ Only send declined message if player is NOT already in game
        const fromPlayer = clients.get(userId);
        const toPlayer = clients.get(opponentId);
        
        // Note: checking !inGameWith works for both boolean false and undefined string
        if (fromPlayer && !fromPlayer.inGameWith) {
            fromPlayer.ws.send(JSON.stringify({ 
                type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
                message: 'You or your opponent are already in an active game.',
                reason: 'PLAYER_BUSY'
            }));
        }
        
        if (toPlayer && !toPlayer.inGameWith) {
            toPlayer.ws.send(JSON.stringify({ 
                type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
                message: 'You or your opponent are already in an active game.',
                reason: 'PLAYER_BUSY'
            }));
        }
        
        return;
    }

    // ==========================================
    // CRITICAL: BALANCE CHECK
    // ==========================================
    
    const [dbUser, dbOpponent] = await Promise.all([
      UserModel.findOne({ _id: userId }).lean(),
      UserModel.findOne({ _id: opponentId }).lean(),
    ]);

    // 4. VALIDATE DB USERS
    if (!dbUser || !dbOpponent) {
      console.error(`[GAME_ACCEPT] ❌ DB Lookup Failed`);
      ws.send(JSON.stringify({ type: 'ERRO', message: 'User not found in DB' }));
      return;
    }

    const dbUserId = String(dbUser._id);
    const dbOpponentId = String(dbOpponent._id);

    // ✅ SKIP BALANCE CHECK IF FLAG IS SET (Tournament Continuation)
    if (!skipBalanceCheck) {
        const totalRequired = (stake.amount || 0) + (stake.charge || 0);

        // Validate user balance
        const userBalance = dbUser.balance || 0;
        if (userBalance < totalRequired) {
          const fromPlayer = clients.get(userId);
          const toPlayer = clients.get(opponentId);
          if (fromPlayer) fromPlayer.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: `Insufficient balance.`, 
            code: 'INSUFFICIENT_BALANCE_USER' 
          }));
          if (toPlayer) toPlayer.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: 'Opponent has insufficient balance', 
            code: 'OPPONENT_INSUFFICIENT_BALANCE' 
          }));
          return; // ⚠️ Request still in pendingRequests - other player might fail too
        }

        // Validate opponent balance
        const opponentBalance = dbOpponent.balance || 0;
        if (opponentBalance < totalRequired) {
          const fromPlayer = clients.get(userId);
          const toPlayer = clients.get(opponentId);
          if (toPlayer) toPlayer.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: `Insufficient balance.`, 
            code: 'INSUFFICIENT_BALANCE_OPPONENT' 
          }));
          if (fromPlayer) fromPlayer.ws.send(JSON.stringify({ 
            type: 'ERRO', 
            message: 'Opponent has insufficient balance', 
            code: 'OPPONENT_INSUFFICIENT_BALANCE' 
          }));
          return; // ⚠️ Request still in pendingRequests
        }
    } else {
        console.log(`[GAME_ACCEPT] ✅ Skipping balance check (Tournament Continuation) for ${userId} vs ${opponentId}`);
    }

    // ==========================================
    // ✅ ALL VALIDATION PASSED - DELETE REQUEST NOW
    // ==========================================
    deletePendingRequest(requestId); // ✅ Use safe delete

    // ==========================================
    // INITIALIZE GAME
    // ==========================================
    const fromPlayer = clients.get(userId);
    const toPlayer = clients.get(opponentId);

    const { gameState } = await initializeDeck({
      user: { ...dbUser, _id: dbUserId }, 
      opponent: { ...dbOpponent, _id: dbOpponentId },
      stake: stake,
      gameType,
      tournamentId: request.tournamentId,
      models: ws.db,
      skipWalletCharge: skipBalanceCheck // ✅ Pass flag to prevent charging wallet
    });

    playerGameMap.set(dbUserId, gameState.gameId);
    playerGameMap.set(dbOpponentId, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // -------------------------------------------------------------
    // ✅ UPDATE: Set inGameWith to opponent's ID (String) + Game Info
    // -------------------------------------------------------------
    if (fromPlayer) {
        fromPlayer.inGameWith = String(dbOpponentId);
        fromPlayer.gameId = gameState.gameId; // ✅ NEW: Set game ID
        fromPlayer.activeStake = stake; // ✅ NEW: Set active stake
    }
    if (toPlayer) {
        toPlayer.inGameWith = String(dbUserId);
        toPlayer.gameId = gameState.gameId; // ✅ NEW: Set game ID
        toPlayer.activeStake = stake; // ✅ NEW: Set active stake
    }

    // ==========================================
    // ✅ CLEANUP: DELETE ALL OTHER PENDING REQUESTS
    // ==========================================
    // Now that they are in a game, they cannot accept/send other requests.
    let cleanedRequests = 0;
    for (const [reqId, req] of pendingRequests.entries()) {
        const rUserId = String(req.user._id);
        const rOpponentId = String(req.opponent._id);

        // Check if either player in the NEW game is involved in this pending request
        const involvesUser = rUserId === userId || rOpponentId === userId;
        const involvesOpponent = rUserId === opponentId || rOpponentId === opponentId;

        if (involvesUser || involvesOpponent) {
            deletePendingRequest(reqId); // ✅ Use safe delete
            cleanedRequests++;
        }
    }
    console.log(`[GAME_ACCEPT] 🧹 Cleaned ${cleanedRequests} other pending requests for users ${userId} and ${opponentId}`);
    
    broadcastOnlineUsers();

    const response = {
      type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
      data: {
        gameState: encryptJSON(gameState),
      },
    };

    // ✅ Only send GAME_REQUEST_ACCEPTED if player was not already in a game
    // This prevents race conditions where a player accepts multiple games simultaneously
    // Note: Checking truthiness of inGameWith string covers the logic
    if (fromPlayer && fromPlayer.ws.readyState === 1 && fromPlayer.inGameWith) {
      fromPlayer.ws.send(JSON.stringify(response));
    }
    if (toPlayer && toPlayer.ws.readyState === 1 && toPlayer.inGameWith) {
      toPlayer.ws.send(JSON.stringify(response));
    }

    // ==========================================
    // TOURNAMENT UPDATES
    // ==========================================
    if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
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

      console.log(`[GAME_ACCEPT] ✅ Tournament ${request.tournamentId} - Next Round Started`);
    }
  } catch (error) {
    console.error(`[GAME_ACCEPT] 💥 CRITICAL ERROR:`, error);
    ws.send(JSON.stringify({ 
      type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
      message: 'Server error processing acceptance' 
    }));
  }
};
