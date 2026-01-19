// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { encryptJSON } from '../../utils';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';

export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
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

  console.log(`[GAME_ACCEPT] 🚀 STARTING ACCEPT FLOW for Request ID: ${requestId}`);

  // 1. VALIDATE WS CONTEXT
  if (!ws.db) {
    console.error(`[GAME_ACCEPT] ❌ CRITICAL: ws.db is undefined.`);
    return;
  }
  
  // FIX: Rename 'User' to 'UserModel' to avoid "ReferenceError" with imported User model
  const { User: UserModel, GameSession } = ws.db;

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

  // Cleanup timeout immediately
  if (request.timeout) {
    clearTimeout(request.timeout);
  }
  pendingRequests.delete(requestId);

  try {
    const { user, opponent, gameType, stake } = request;

    // 3. ID SANITIZATION (Strict String Conversion)
    const userId = String(user._id);
    const opponentId = String(opponent._id);

    console.log(`[GAME_ACCEPT] 🔍 Processing Match -> User: ${userId} vs Opponent: ${opponentId}`);

    // ==========================================
    // CRITICAL: BALANCE CHECK
    // ==========================================
    
    // Use UserModel (the aliased const) here
    const [dbUser, dbOpponent] = await Promise.all([
      UserModel.findOne({ _id: userId }).lean(),
      UserModel.findOne({ _id: opponentId }).lean(),
    ]);

    // 4. VALIDATE DB USERS
    if (!dbUser) {
      console.error(`[GAME_ACCEPT] ❌ DB Lookup Failed for User: ${userId}`);
      ws.send(JSON.stringify({ type: 'ERRO', message: 'User not found in DB' }));
      return;
    }
    if (!dbOpponent) {
      console.error(`[GAME_ACCEPT] ❌ DB Lookup Failed for Opponent: ${opponentId}`);
      ws.send(JSON.stringify({ type: 'ERRO', message: 'Opponent not found in DB' }));
      return;
    }

    // Ensure DB objects also use string IDs
    const dbUserId = String(dbUser._id);
    const dbOpponentId = String(dbOpponent._id);

    const totalRequired = (stake?.amount || 0) + (stake?.charge || 0);

    console.log(`[GAME_ACCEPT] 💰 Checking Balances. Required: ${totalRequired}`);
    console.log(`[GAME_ACCEPT] -- User Bal: ${dbUser.balance}`);
    console.log(`[GAME_ACCEPT] -- Opp Bal: ${dbOpponent.balance}`);

    // Validate user balance
    if (dbUser.balance < totalRequired) {
      console.warn(`[GAME_ACCEPT] ⚠️ User Insufficient Funds`);
      const fromPlayer = clients.get(userId);
      const toPlayer = clients.get(opponentId);

      const errorResponse = {
        type: 'ERRO',
        message: `Insufficient balance. Required: ${totalRequired}, Available: ${dbUser.balance}`,
        code: 'INSUFFICIENT_BALANCE_USER',
      };

      if (fromPlayer) fromPlayer.ws.send(JSON.stringify(errorResponse));
      if (toPlayer) {
        toPlayer.ws.send(
          JSON.stringify({
            type: 'ERRO',
            message: `${dbUser.username || 'Opponent'} has insufficient balance`,
            code: 'OPPONENT_INSUFFICIENT_BALANCE',
          }),
        );
      }
      return;
    }

    // Validate opponent balance
    if (dbOpponent.balance < totalRequired) {
      console.warn(`[GAME_ACCEPT] ⚠️ Opponent Insufficient Funds`);
      const fromPlayer = clients.get(userId);
      const toPlayer = clients.get(opponentId);

      const errorResponse = {
        type: 'ERRO',
        message: `Insufficient balance. Required: ${totalRequired}, Available: ${dbOpponent.balance}`,
        code: 'INSUFFICIENT_BALANCE_OPPONENT',
      };

      if (toPlayer) toPlayer.ws.send(JSON.stringify(errorResponse));
      if (fromPlayer) {
        fromPlayer.ws.send(
          JSON.stringify({
            type: 'ERRO',
            message: `${dbOpponent.username || 'Opponent'} has insufficient balance`,
            code: 'OPPONENT_INSUFFICIENT_BALANCE',
          }),
        );
      }
      return;
    }

    // ==========================================
    // CHECK EXISTING GAMES
    // ==========================================
    const userCurrentGameId = playerGameMap.get(userId);
    const opponentCurrentGameId = playerGameMap.get(opponentId);

    if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
      if (userCurrentGameId) {
        console.log(`[GAME_ACCEPT] ℹ️ User busy. Queuing request.`);
        const currentGameState = gameStates.get(userCurrentGameId);

        if (currentGameState) {
          currentGameState.pendingRequestId = requestId;
          gameStates.set(userCurrentGameId, currentGameState);

          // Restore request to pending map since we aren't starting it yet
          request.timeout = null;
          pendingRequests.set(requestId, request);

          const fromPlayer = clients.get(userId);
          const toPlayer = clients.get(opponentId);

          const response = {
            type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
            data: {
              pending: true,
              pendingRequestId: requestId,
              message: 'Tournament request queued',
            },
          };

          if (fromPlayer) fromPlayer.ws.send(JSON.stringify(response));
          if (toPlayer) toPlayer.ws.send(JSON.stringify(response));
          return;
        }
      }

      if (opponentCurrentGameId) {
        console.log(`[GAME_ACCEPT] ℹ️ Opponent busy. Queuing request.`);
        const currentGameState = gameStates.get(opponentCurrentGameId);

        if (currentGameState) {
          currentGameState.pendingRequestId = requestId;
          gameStates.set(opponentCurrentGameId, currentGameState);

          // Restore request to pending map
          request.timeout = null;
          pendingRequests.set(requestId, request);

          const fromPlayer = clients.get(userId);
          const toPlayer = clients.get(opponentId);

          const response = {
            type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
            data: {
              gameState: encryptJSON(currentGameState),
              pendingRequestId: requestId,
              message: 'Tournament request queued',
            },
          };

          if (fromPlayer) fromPlayer.ws.send(JSON.stringify(response));
          if (toPlayer) toPlayer.ws.send(JSON.stringify(response));
          return;
        }
      }
    } else {
      if (userCurrentGameId || opponentCurrentGameId) {
        console.error(`[GAME_ACCEPT] ❌ Normal Game blocked: One player already busy.`);
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'One or both players are already in a game',
          }),
        );
        return;
      }
    }

    // ==========================================
    // INITIALIZE GAME
    // ==========================================
    const fromPlayer = clients.get(userId);
    const toPlayer = clients.get(opponentId);

    if (!fromPlayer || !toPlayer) {
      console.error(`[GAME_ACCEPT] ❌ Socket Missing. User: ${!!fromPlayer}, Opp: ${!!toPlayer}`);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'One or both players disconnected',
        }),
      );
      return;
    }

    if (gameType === GAME_TYPES.TOURNAMENT && !request.tournamentId) {
      console.error(`[GAME_ACCEPT] ❌ Missing Tournament ID`);
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Tournament ID is required' }));
      return;
    }

    console.log(`[GAME_ACCEPT] 🎲 Initializing Deck...`);
    
    // Pass explicit strings AND MODELS to deck initializer
    const { gameState } = await initializeDeck({
      user: { ...dbUser, _id: dbUserId }, 
      opponent: { ...dbOpponent, _id: dbOpponentId },
      stake: stake,
      gameType,
      tournamentId: request.tournamentId,
      models: ws.db, // ✅ FIX: Pass the DB models object
    });

    console.log(`[GAME_ACCEPT] ✅ Deck Initialized. GameID: ${gameState.gameId}`);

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

    fromPlayer.ws.send(JSON.stringify(response));
    toPlayer.ws.send(JSON.stringify(response));
    
    console.log(`[GAME_ACCEPT] 📡 Game Start sent to both players.`);

    // ==========================================
    // TOURNAMENT UPDATES
    // ==========================================
    if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
      console.log(`[GAME_ACCEPT] 🏆 Updating Tournament Progress DB...`);
      // Use UserModel (aliased) here
      await Promise.all([
        UserModel.updateOne(
          {
            _id: dbUserId,
            'tournamentProgress.tournamentId': request.tournamentId,
          },
          {
            $addToSet: {
              'tournamentProgress.$.opponentsPlayed': dbOpponentId,
            },
            $set: { 'tournamentProgress.$.lastUpdated': new Date() },
          },
        ),
        UserModel.updateOne(
          {
            _id: dbOpponentId,
            'tournamentProgress.tournamentId': request.tournamentId,
          },
          {
            $addToSet: { 'tournamentProgress.$.opponentsPlayed': dbUserId },
            $set: { 'tournamentProgress.$.lastUpdated': new Date() },
          },
        ),
      ]);

      // Revoke other pending requests
      for (const [key, val] of pendingRequests.entries()) {
        if (key === requestId) continue;

        if (
          val.gameType === GAME_TYPES.TOURNAMENT &&
          val.tournamentId === request.tournamentId &&
          String(val.user._id) === userId
        ) {
          const opponentClient = clients.get(String(val.opponent._id));

          if (opponentClient) {
            opponentClient.ws.send(
              JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST_DECLINED,
                message:
                  'Tournament request revoked: Game accepted by another player',
                requestId: key,
              }),
            );
          }

          if (val.timeout) {
            clearTimeout(val.timeout);
          }
          pendingRequests.delete(key);
        }
      }
    }
    console.log(`[GAME_ACCEPT] ✅✅ SUCCESS.`);

  } catch (error) {
    console.error(`[GAME_ACCEPT] 💥 CRITICAL ERROR:`, error);
    ws.send(JSON.stringify({ type: 'ERROR', message: 'Server error processing acceptance' }));
  }
};