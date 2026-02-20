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

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

// Helper to clean up stale pending requests for a player
const cleanupStaleRequests = (userId: string, reason: string = 'cleanup') => {
  const now = Date.now();
  const REQUEST_EXPIRATION_TIME = 10000; // 10 seconds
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

// Helper to clean up all requests between two players (excluding a specific request)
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
  // ✅ 1. SAFETY: Check DB Context
  if (!ws.db || !ws.db.User) {
    console.error("Critical: Database context missing in handleGameRequest");
    ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'Internal Server Error' }));
    return;
  }
  const { User } = ws.db;

  // ✅ Extract rules from data (defaulting to JOKERS if missing)
  const { user, opponent, gameType, tournamentId, stake, rules = 'JOKERS' } = data;

  // 2. Validation & ID Conversion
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

  // ✅ EARLY CHECK: Don't send messages to players already in game
  const fromPlayer = clients.get(userId);
  const toPlayer = clients.get(opponentId);
  
  // If the requesting player is already in a game, silently reject
  if (fromPlayer && fromPlayer.inGameWith) {
    console.log(`[GAME_REQUEST] 🔇 Silent reject: User ${userId} already in game`);
    cleanupStaleRequests(userId);
    return; // Silent return - no message sent
  }
  
  // If the opponent is already in a game, silently reject
  if (toPlayer && toPlayer.inGameWith) {
    console.log(`[GAME_REQUEST] 🔇 Silent reject: Opponent ${opponentId} already in game`);
    cleanupStaleRequests(opponentId);
    return; // Silent return - no message sent
  }

  // 3. Balance Validation (SOURCE OF TRUTH: DATABASE)
  let requiredAmount = stake.amount;

  if (gameType === GAME_TYPES.TOURNAMENT && tournamentId) {
    requiredAmount = await getTournamentStakeRequirement(
      tournamentId,
      stake.amount,
    );
  }

  try {
    // ✅ FETCH REAL BALANCES FROM DB
    // We fetch both users to ensure neither is broke according to the server
    const [dbUser, dbOpponent] = await Promise.all([
      User.findById(userId).select('balance').lean(),
      User.findById(opponentId).select('balance').lean()
    ]);

    if (!dbUser) {
      // Only send if player is not in game
      if (!fromPlayer || !fromPlayer.inGameWith) {
        ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'User not found in database' }));
      }
      return;
    }

    // ✅ CHECK 1: REAL USER BALANCE
    if (dbUser.balance < requiredAmount) {
      cleanupStaleRequests(userId);
      // Only send if player is not in game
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
              current: dbUser.balance, // Return real balance to update UI
            },
          }),
        );
      }
      return;
    }

    // ✅ CHECK 2: REAL OPPONENT BALANCE
    if (dbOpponent && dbOpponent.balance < requiredAmount) {
      cleanupStaleRequests(opponentId);
      // Only send if player is not in game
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
    // Only send if player is not in game
    if (!fromPlayer || !fromPlayer.inGameWith) {
      ws.send(JSON.stringify({ type: WebSocketMessageType.GAME_REQUEST_DECLINED, message: 'Balance check failed' }));
    }
    return;
  }

  // 4. Existing Game Check - STRICT MODE
  const userGameId = playerGameMap.get(userId);
  const opponentGameId = playerGameMap.get(opponentId);

  // --- Handle User's Existing Game ---
  if (userGameId) {
    const userGame = gameStates.get(userGameId);

    if (userGame) {
      // For tournament games, allow registering as pending request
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
          rules, // ✅ Store rules
          timestamp: Date.now(),
          timeout: expiryTimeout,
        };

        pendingRequests.set(requestId, gameRequest);
        userGame.pendingRequestId = requestId;

        // Only send if player is not in game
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
        
        // Notify opponent only if they're not in a game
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
                rules, // ✅ Send rules to opponent
                expiresAt: Date.now() + 10000,
                pending: true,
              },
            }),
          );
        }
        return;
      }

      // For non-tournament games, REJECT (silently if in game)
      cleanupStaleRequests(userId);
      
      // Only send if player is not in game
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
      } else {
        console.log(`[GAME_REQUEST] 🔇 Silent reject: User ${userId} in active game`);
      }
      return;
    } else {
      // Orphaned mapping - cleanup
      playerGameMap.delete(userId);
    }
  }

  // --- Handle Opponent's Existing Game ---
  if (opponentGameId) {
    const opponentGame = gameStates.get(opponentGameId);

    if (opponentGame) {
      if (gameType === GAME_TYPES.TOURNAMENT) {
        // Only send if player is not in game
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
        } else {
          console.log(`[GAME_REQUEST] 🔇 Silent reject: Opponent ${opponentId} in active game (tournament)`);
        }
        return;
      }

      cleanupStaleRequests(opponentId);
      
      // Only send if player is not in game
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
      } else {
        console.log(`[GAME_REQUEST] 🔇 Silent reject: Opponent ${opponentId} in active game`);
      }
      return;
    } else {
      playerGameMap.delete(opponentId);
    }
  }

  // Clean up any missed game results
  if (missedGameResults.has(userId)) {
    missedGameResults.delete(userId);
  }

  // 5. Mutual Request Check (Auto-Accept)
  // This must run BEFORE the pending check to allow matching logic to work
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

    // Check if matching request exists (A->B and B->A)
    // ✅ MUST MATCH RULES TOO
    if (
      requestUserId === opponentId &&
      requestOpponentId === userId &&
      Number(request.stake.amount) === Number(stake.amount) &&
      request.gameType === gameType &&
      requestTournamentId === currentTournamentId &&
      (request.rules || 'JOKERS') === rules // ✅ Check rules match
    ) {
      existingRequest = { id: reqId, ...request };
      break;
    }
  }

  // If there's a mutual request, auto-accept it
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

  // 6. Check for Pending Requests (Blocking)
  // If we haven't found a mutual match, we strictly check if either player is already busy with another request.
  
  // First, clean up any expired ones so we don't block valid requests due to stale data
  cleanupStaleRequests(userId);
  cleanupStaleRequests(opponentId);

  let userHasPending = false;
  let opponentHasPending = false;

  for (const [reqId, request] of pendingRequests.entries()) {
    const rUserId = String(request.user._id);
    const rOpponentId = String(request.opponent._id);

    // Check if I am involved in another request (as Sender or Receiver)
    if (rUserId === userId || rOpponentId === userId) {
      userHasPending = true;
    }
    // Check if Opponent is involved in another request (as Sender or Receiver)
    if (rUserId === opponentId || rOpponentId === opponentId) {
      opponentHasPending = true;
    }
  }

  if (userHasPending) {
    // Only send if player is not in game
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
    } else {
      console.log(`[GAME_REQUEST] 🔇 Silent reject: User ${userId} has pending request but is in game`);
    }
    return;
  }

  if (opponentHasPending) {
    // Only send if player is not in game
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
    } else {
      console.log(`[GAME_REQUEST] 🔇 Silent reject: Opponent ${opponentId} has pending request but user is in game`);
    }
    return;
  }

  // 7. Create New Request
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
      rules, // ✅ Store rules in pending request
      timestamp: Date.now(),
      timeout: expiryTimeout,
    });
  }

  // Only send game request to opponent if they're not in a game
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
          rules, // ✅ Send rules to opponent client
          expiresAt: Date.now() + 10000,
        },
      }),
    );
    
    // Send notification only if we sent the WS message
    sendGameRequestNotification({
      _id: opponentId,              // Recipient
      requestId,
      stake: stake,
      tournamentId,
      gameType,
      senderUsername: user.username, // ✅ ADD: Sender's username
      senderId: userId,              // ✅ ADD: Sender's ID (optional)
      rules, // ✅ Include rules in notification payload
    }, User);
  } else if (toPlayer && toPlayer.inGameWith) {
    console.log(`[GAME_REQUEST] 🔇 Not sending request to opponent ${opponentId} - already in game`);
    // Clean up the request we just created since it can't be delivered
    const request = pendingRequests.get(requestId);
    if (request && request.timeout) {
      clearTimeout(request.timeout);
    }
    pendingRequests.delete(requestId);
  }
};