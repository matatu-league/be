// @ts-nocheck
import { sendGameRequestNotification } from '@common/firebase/notifications';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { getTournamentStakeRequirement } from '../../utils';
import {
  clients,
  gameStates,
  missedGameResults,
  pendingRequests,
  playerGameMap,
} from '../state';
import { WsRequestProps } from '../types';
import { generateId } from '../wsUtil';
import { handleGameRequestAccepted } from './handleGameRequestAccepted';

export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

const cleanupStaleRequests = (userId: string, reason: string = 'cleanup') => {
  const now = Date.now();
  const REQUEST_EXPIRATION_TIME = 10000; 
  let cleanedCount = 0;

  for (const [reqId, request] of pendingRequests.entries()) {
    const requestUserId = String(request.user._id);
    const requestOpponentId = String(request.opponent._id);

    const isInvolvedInRequest =
      requestUserId === userId || requestOpponentId === userId;

    if (isInvolvedInRequest) {
      const requestAge = now - request.timestamp;

      if (requestAge > REQUEST_EXPIRATION_TIME || reason === 'force') {
        if (request.timeout) {
          clearTimeout(request.timeout);
        }
        pendingRequests.delete(reqId);
        cleanedCount++;
      }
    }
  }

  return cleanedCount;
};

const cleanupRequestsBetweenPlayers = (
  userId: string,
  opponentId: string,
  excludeRequestId?: string,
) => {
  let cleanedCount = 0;

  for (const [reqId, request] of pendingRequests.entries()) {
    if (excludeRequestId && reqId === excludeRequestId) {
      continue;
    }

    const requestUserId = String(request.user._id);
    const requestOpponentId = String(request.opponent._id);

    const isRequestBetweenPlayers =
      (requestUserId === userId && requestOpponentId === opponentId) ||
      (requestUserId === opponentId && requestOpponentId === userId);

    if (isRequestBetweenPlayers) {
      if (request.timeout) {
        clearTimeout(request.timeout);
      }
      pendingRequests.delete(reqId);
      cleanedCount++;
    }
  }

  return cleanedCount;
};

export const handleGameRequest = async ({ ws, data }: WsRequestProps) => {
  if (!ws.db || !ws.db.User) {
    console.error("Critical: Database context missing in handleGameRequest");
    ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'Internal Server Error' }));
    return;
  }
  const { User } = ws.db;

  const { user, opponent, gameType, tournamentId, stake, rules = 'JOKERS' } = data;

  if (!user || !user._id || !opponent || !opponent._id) {
    ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_DECLINED,
        message: 'Invalid request data: Missing user or opponent ID',
        reason: 'INVALID_DATA',
        to: opponent?._id ? String(opponent._id) : null,
        from: user?._id ? String(user._id) : null,
        gameType,
        tournamentId,
      }),
    );
    return;
  }

  const userId = String(user._id);
  const opponentId = String(opponent._id);

  const fromPlayer = clients.get(userId);
  const toPlayer = clients.get(opponentId);

  // ✅ Strict checks to prevent silently dropping requests when clients are busy
  if (fromPlayer && fromPlayer.inGameWith && !playerGameMap.has(userId)) {
    cleanupStaleRequests(userId);
    ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'You are currently busy.' }));
    return; 
  }

  if (toPlayer && toPlayer.inGameWith && !playerGameMap.has(opponentId)) {
    cleanupStaleRequests(opponentId);
    ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'Your opponent is currently busy.' }));
    return; 
  }

  let requiredAmount = stake.amount;

  if (gameType === GAME_TYPES.TOURNAMENT && tournamentId) {
    requiredAmount = await getTournamentStakeRequirement(
      tournamentId,
      stake.amount,
    );
  }

  try {
    const [dbUser, dbOpponent] = await Promise.all([
      User.findById(userId).select('balance').lean(),
      User.findById(opponentId).select('balance').lean()
    ]);

    if (!dbUser) {
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'User not found in database' }));
      }
      return;
    }

    if (dbUser.balance < requiredAmount) {
      cleanupStaleRequests(userId);
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: "You don't have enough coins to join this game",
            reason: 'INSUFFICIENT_BALANCE',
            to: opponentId,
            from: userId,
            gameType,
            tournamentId,
            data: {
              required: requiredAmount,
              current: dbUser.balance, 
            },
          }),
        );
      }
      return;
    }
    
    if (dbOpponent && dbOpponent.balance < requiredAmount) {
      cleanupStaleRequests(opponentId);
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: "Your opponent doesn't have enough coins to join this game",
            reason: 'OPPONENT_INSUFFICIENT_BALANCE',
            to: opponentId,
            from: userId,
            gameType,
            tournamentId,
            data: {
              required: requiredAmount,
              opponentBalance: dbOpponent.balance,
            },
          }),
        );
      }
      return;
    }

  } catch (err) {
    console.error("Error fetching user balances:", err);
    if (!fromPlayer || !fromPlayer.inGameWith) {
      ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'Balance check failed' }));
    }
    return;
  }

  // 4. Existing Game Check
  const userGameId = playerGameMap.get(userId);
  const opponentGameId = playerGameMap.get(opponentId);

  // --- Handle User's Existing Game ---
  if (userGameId) {
    // 🛡️ Block requests if the player is technically in the timeout gap between tournament rounds
    if (userGameId.startsWith('TRANSITION_')) {
      cleanupStaleRequests(userId);
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: 'You are waiting for the next tournament round',
            reason: 'USER_IN_ACTIVE_GAME',
            to: opponentId,
            from: userId,
            gameType,
            tournamentId,
            data: { gameId: userGameId, gameStatus: 'TRANSITIONING' },
          }),
        );
      }
      return;
    }

    const userGame = gameStates.get(userGameId);

    if (userGame) {
      if (gameType === GAME_TYPES.TOURNAMENT) {
        const requestId = generateId();

        const expiryTimeout = setTimeout(() => {
          pendingRequests.delete(requestId);
        }, 10000);

        const gameRequest = {
          user: { ...user, _id: userId },
          opponent: { ...opponent, _id: opponentId },
          stake,
          tournamentId,
          gameType,
          rules, 
          timestamp: Date.now(),
          timeout: expiryTimeout,
        };

        pendingRequests.set(requestId, gameRequest);
        userGame.pendingRequestId = requestId;

        if (!fromPlayer || !fromPlayer.inGameWith) {
          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
              message: 'Tournament game request registered. Will start after current game.',
              data: {
                requestId,
                tournamentId,
                currentGameId: userGameId,
                pending: true,
              },
            }),
          );
        }
        
        if (toPlayer && !toPlayer.inGameWith) {
          toPlayer.ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST,
              data: {
                requestId,
                tournamentId,
                user: { ...user, _id: userId },
                opponent: { ...opponent, _id: opponentId },
                stake,
                gameType,
                rules, 
                expiresAt: Date.now() + 10000,
                pending: true,
              },
            }),
          );
        }
        return;
      }

      cleanupStaleRequests(userId);
      
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: 'You are already in an active game',
            reason: 'USER_IN_ACTIVE_GAME',
            to: opponentId,
            from: userId,
            gameType,
            tournamentId,
            data: {
              gameId: userGameId,
              gameStatus: userGame.status,
            },
          }),
        );
      }
      return;
    } else {
      playerGameMap.delete(userId);
    }
  }

  // --- Handle Opponent's Existing Game ---
  if (opponentGameId) {
    // 🛡️ Block requests if the opponent is technically in the timeout gap between tournament rounds
    if (opponentGameId.startsWith('TRANSITION_')) {
      cleanupStaleRequests(opponentId);
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: 'Your opponent is waiting for their next tournament round',
            reason: 'OPPONENT_IN_ACTIVE_GAME',
            to: opponentId,
            from: userId,
            gameType,
            tournamentId,
            data: { opponentGameId, gameStatus: 'TRANSITIONING' },
          }),
        );
      }
      return;
    }

    const opponentGame = gameStates.get(opponentGameId);

    if (opponentGame) {
      if (gameType === GAME_TYPES.TOURNAMENT) {
        if (!fromPlayer || !fromPlayer.inGameWith) {
          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.GAME_REQUEST_DECLINED,
              message: 'Your opponent is currently in another game.',
              reason: 'OPPONENT_IN_ACTIVE_GAME',
              to: opponentId,
              from: userId,
              gameType,
              tournamentId,
              data: {
                opponentGameId,
                gameStatus: opponentGame.status,
              },
            }),
          );
        } 
        return;
      }

      cleanupStaleRequests(opponentId);
      
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message: 'One or both players are already in a game',
            reason: 'OPPONENT_IN_ACTIVE_GAME',
            to: opponentId,
            from: userId,
            gameType,
            tournamentId,
            data: {
              opponentGameId,
              gameStatus: opponentGame.status,
            },
          }),
        );
      } 
      return;
    } else {
      playerGameMap.delete(opponentId);
    }
  }

  if (missedGameResults.has(userId)) {
    missedGameResults.delete(userId);
  }

  let existingRequest = null;

  const currentTournamentId =
    tournamentId !== undefined && tournamentId !== null
      ? String(tournamentId)
      : '';

  for (const [reqId, request] of pendingRequests.entries()) {
    const requestUserId = String(request.user._id);
    const requestOpponentId = String(request.opponent._id);
    const requestTournamentId =
      request.tournamentId !== undefined && request.tournamentId !== null
        ? String(request.tournamentId)
        : '';

    if (
      requestUserId === opponentId &&
      requestOpponentId === userId &&
      Number(request.stake.amount) === Number(stake.amount) &&
      request.gameType === gameType &&
      requestTournamentId === currentTournamentId &&
      (request.rules || 'JOKERS') === rules 
    ) {
      existingRequest = { id: reqId, ...request };
      break;
    }
  }

  if (existingRequest) {
    if (existingRequest.timeout) {
      clearTimeout(existingRequest.timeout);
    }

    cleanupRequestsBetweenPlayers(userId, opponentId, existingRequest.id);
    cleanupStaleRequests(userId);
    cleanupStaleRequests(opponentId);

    await handleGameRequestAccepted({
      ws,
      data: {
        requestId: existingRequest.id,
      },
    });
    return;
  }

  cleanupStaleRequests(userId);
  cleanupStaleRequests(opponentId);

  let userHasPending = false;
  let opponentHasPending = false;

  for (const [reqId, request] of pendingRequests.entries()) {
    const rUserId = String(request.user._id);
    const rOpponentId = String(request.opponent._id);

    if (rUserId === userId || rOpponentId === userId) {
      userHasPending = true;
    }
    if (rUserId === opponentId || rOpponentId === opponentId) {
      opponentHasPending = true;
    }
  }

  if (userHasPending) {
    if (!fromPlayer || !fromPlayer.inGameWith) {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          message: 'You already have a pending game request. Please wait or cancel it.',
          reason: 'USER_HAS_PENDING_REQUEST',
          to: opponentId,
          from: userId,
          gameType,
          tournamentId,
        }),
      );
    }
    return;
  }

  if (opponentHasPending) {
    if (!fromPlayer || !fromPlayer.inGameWith) {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_DECLINED,
          message: 'Your opponent has a pending game request.',
          reason: 'OPPONENT_HAS_PENDING_REQUEST',
          to: opponentId,
          from: userId,
          gameType,
          tournamentId,
        }),
      );
    }
    return;
  }

  const requestId = generateId();

  if (gameType !== GAME_TYPES.BATTLE) {
    const expiryTimeout = setTimeout(() => {
      const request = pendingRequests.get(requestId);
      if (request) {
        pendingRequests.delete(requestId);
      }
    }, 10000);

    pendingRequests.set(requestId, {
      user: { ...user, _id: userId },
      opponent: { ...opponent, _id: opponentId },
      stake,
      tournamentId,
      gameType,
      rules, 
      timestamp: Date.now(),
      timeout: expiryTimeout,
    });
  }

  if (toPlayer && !toPlayer.inGameWith) {
    toPlayer.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST,
        data: {
          requestId,
          tournamentId,
          user: { ...user, _id: userId },
          opponent: { ...opponent, _id: opponentId },
          stake,
          gameType,
          rules, 
          expiresAt: Date.now() + 10000,
        },
      }),
    );
    
    sendGameRequestNotification({
      _id: opponentId,              
      requestId,
      stake: stake,
      tournamentId,
      gameType,
      senderUsername: user.username, 
      senderId: userId,              
      rules, 
    }, User);
  } else if (toPlayer && toPlayer.inGameWith) {
    const request = pendingRequests.get(requestId);
    if (request && request.timeout) {
      clearTimeout(request.timeout);
    }
    pendingRequests.delete(requestId);
  }
};