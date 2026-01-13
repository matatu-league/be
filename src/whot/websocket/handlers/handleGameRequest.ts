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
    // Ensure strict string comparison for stored requests
    const requestUserId = String(request.user._id);
    const requestOpponentId = String(request.opponent._id);

    const isInvolvedInRequest =
      requestUserId === userId || requestOpponentId === userId;

    if (isInvolvedInRequest) {
      const requestAge = now - request.timestamp;

      // Clean up if expired or if explicitly requested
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
    // Skip the excluded request if specified
    if (excludeRequestId && reqId === reqId) {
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
  const { user, opponent, gameType, tournamentId, stake } = data;

  // 1. Validation & ID Conversion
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

  // Convert IDs to strings immediately to ensure consistency throughout function
  const userId = String(user._id);
  const opponentId = String(opponent._id);

  // 2. Balance Validation
  let requiredAmount = stake.amount;

  if (gameType === GAME_TYPES.TOURNAMENT && tournamentId) {
    requiredAmount = await getTournamentStakeRequirement(
      tournamentId,
      stake.amount,
    );
  }

  const userHasInsufficientBalance = user.balance < requiredAmount;
  const opponentHasInsufficientBalance = opponent.balance < requiredAmount;

  if (userHasInsufficientBalance) {
    cleanupStaleRequests(userId);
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
          current: user.balance,
        },
      }),
    );
    return;
  }

  if (opponentHasInsufficientBalance) {
    cleanupStaleRequests(opponentId);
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
          opponentBalance: opponent.balance,
        },
      }),
    );
    return;
  }

  // 3. Existing Game Check - STRICT MODE
  // We do not check for expiration. If the user is in a game state, they are blocked.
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
          user: { ...user, _id: userId }, // Store with string ID
          opponent: { ...opponent, _id: opponentId }, // Store with string ID
          stake,
          tournamentId,
          gameType,
          timestamp: Date.now(),
          timeout: expiryTimeout,
        };

        pendingRequests.set(requestId, gameRequest);

        // Attach pending request to active game
        userGame.pendingRequestId = requestId;

        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
            message:
              'Tournament game request registered. Will start after current game completes.',
            data: {
              requestId,
              tournamentId,
              currentGameId: userGameId,
              pending: true,
            },
          }),
        );
        // Notify opponent
        const toPlayer = clients.get(opponentId);
        if (toPlayer) {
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
                expiresAt: Date.now() + 10000,
                pending: true,
              },
            }),
          );
        }
        return;
      }

      // For non-tournament games, REJECT STRICTLY
      cleanupStaleRequests(userId);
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
      return;
    } else {
      // Orphaned mapping - Map says they are in game, but GameState is missing.
      // This is the ONLY case we auto-cleanup.
      playerGameMap.delete(userId);
    }
  }

  // --- Handle Opponent's Existing Game ---
  if (opponentGameId) {
    const opponentGame = gameStates.get(opponentGameId);

    if (opponentGame) {
      // For tournament games with opponent busy
      if (gameType === GAME_TYPES.TOURNAMENT) {
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_REQUEST_DECLINED,
            message:
              'Your opponent is currently in another game. Please try again later.',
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
        return;
      }

      // For non-tournament games, REJECT STRICTLY
      cleanupStaleRequests(opponentId);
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
      return;
    } else {
      // Orphaned mapping
      playerGameMap.delete(opponentId);
    }
  }

  // Clean up any missed game results
  const missed = missedGameResults.get(userId);
  if (missed) {
    missedGameResults.delete(userId);
  }

  // 4. Mutual Request Check (Auto-Accept)
  let existingRequest = null;

  // Robust handling for Tournament ID (handle 0 vs null)
  const currentTournamentId =
    tournamentId !== undefined && tournamentId !== null
      ? String(tournamentId)
      : '';

  for (const [reqId, request] of pendingRequests.entries()) {
    // Ensure strict string comparison for stored requests
    const requestUserId = String(request.user._id);
    const requestOpponentId = String(request.opponent._id);

    // Robust handling for Stored Tournament ID
    const requestTournamentId =
      request.tournamentId !== undefined && request.tournamentId !== null
        ? String(request.tournamentId)
        : '';

    if (
      requestUserId === opponentId &&
      requestOpponentId === userId &&
      // Ensure numeric match for stake
      Number(request.stake.amount) === Number(stake.amount) &&
      request.gameType === gameType &&
      requestTournamentId === currentTournamentId
    ) {
      existingRequest = { id: reqId, ...request };
      break;
    }
  }

  // If there's a mutual request, auto-accept it
  if (existingRequest) {
    // Clear the timeout to prevent auto-expiry
    if (existingRequest.timeout) {
      clearTimeout(existingRequest.timeout);
    }

    // Clean up OTHER pending requests between these players
    // BUT exclude the one we're about to accept
    cleanupRequestsBetweenPlayers(userId, opponentId, existingRequest.id);

    // Now that we secured the match, we can clean up other stale requests
    cleanupStaleRequests(userId);
    cleanupStaleRequests(opponentId);

    // Now accept the request (handleGameRequestAccepted will handle its own cleanup)
    await handleGameRequestAccepted({
      ws,
      data: {
        requestId: existingRequest.id,
      },
    });
    return;
  }

  // If no mutual match found, NOW we clean up stale requests
  // This ensures we don't clean up a request that was about to match
  cleanupStaleRequests(userId);
  cleanupStaleRequests(opponentId);

  // 5. Create New Request
  const toPlayer = clients.get(opponentId);
  const requestId = generateId();

  // Create pending request for non-battle games
  if (gameType !== GAME_TYPES.BATTLE) {
    const expiryTimeout = setTimeout(() => {
      const request = pendingRequests.get(requestId);
      if (request) {
        pendingRequests.delete(requestId);
      }
    }, 10000);

    pendingRequests.set(requestId, {
      user: { ...user, _id: userId }, // Store with string ID
      opponent: { ...opponent, _id: opponentId }, // Store with string ID
      stake,
      tournamentId,
      gameType,
      timestamp: Date.now(),
      timeout: expiryTimeout,
    });
  }

  // Send request to opponent if online
  if (toPlayer) {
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
          expiresAt: Date.now() + 10000,
        },
      }),
    );
  }

  // Send push notification
  // sendGameRequestNotification({
  //   _id: userId,
  //   requestId,
  //   stake: stake,
  //   tournamentId,
  //   gameType,
  // });
};
