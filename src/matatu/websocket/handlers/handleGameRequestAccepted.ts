// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { encryptJSON } from '../../utils';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import { cancelBroadcast, GAME_TYPES } from './tournaments';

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
    pendingRequests.delete(requestId);

    // ==========================================
    // CHECK EXISTING GAMES
    // ==========================================
    const userCurrentGameId = playerGameMap.get(userId);
    const opponentCurrentGameId = playerGameMap.get(opponentId);

    if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
      // For continuation, we usually force start as the previous game just ended.
    } else {
      if (userCurrentGameId || opponentCurrentGameId) {
        console.error(`[GAME_ACCEPT] ❌ Normal Game blocked: One player already busy.`);
        ws.send(JSON.stringify({ 
          type: WebSocketMessageType.GAME_REQUEST_DECLINED, 
          message: 'Player busy' 
        }));
        return;
      }
    }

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

    if (fromPlayer) fromPlayer.inGame = true;
    if (toPlayer) toPlayer.inGame = true;
    
    broadcastOnlineUsers();

    const response = {
      type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
      data: {
        gameState: encryptJSON(gameState),
      },
    };

    if (fromPlayer && fromPlayer.ws.readyState === 1) fromPlayer.ws.send(JSON.stringify(response));
    if (toPlayer && toPlayer.ws.readyState === 1) toPlayer.ws.send(JSON.stringify(response));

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