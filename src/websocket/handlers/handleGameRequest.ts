// @ts-nocheck
import { sendGameRequestNotification } from '../../firebase/notifications';
import { WebSocketMessageType } from '../../types/messageTypes';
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
        console.log(
          `Cleaned up stale request ${reqId} for user ${userId}: ${reason}`,
        );
      }
    }
  }

  if (cleanedCount > 0) {
    console.log(`Total stale requests cleaned for ${userId}: ${cleanedCount}`);
  }

  return cleanedCount;
};

// Helper to clean up all requests between two players
const cleanupRequestsBetweenPlayers = (userId: string, opponentId: string) => {
  let cleanedCount = 0;

  for (const [reqId, request] of pendingRequests.entries()) {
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
      console.log(
        `Cleaned up request ${reqId} between ${userId} and ${opponentId}`,
      );
    }
  }

  return cleanedCount;
};

export const handleGameRequest = async ({ ws, data }: WsRequestProps) => {
  const { user, opponent, gameType, tournamentId, stake } = data;

  console.log('A==========',{ user, opponent, gameType, tournamentId, stake });
  

  // 1. Validation & ID Conversion
  if (!user || !user._id || !opponent || !opponent._id) {
     ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Invalid request data: Missing user or opponent ID',
      }),
    );
    return;
  }

  // Convert IDs to strings immediately to ensure consistency throughout function
  const userId = String(user._id);
  const opponentId = String(opponent._id);

  // Clean up any stale requests for both players first
  cleanupStaleRequests(userId);
  cleanupStaleRequests(opponentId);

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
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: "You don't have enough coins to join this game",
        data: {
          required: requiredAmount,
          current: user.balance,
        },
      }),
    );
    return;
  }

  if (opponentHasInsufficientBalance) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: "Your opponent doesn't have enough coins to join this game",
        data: {
          required: requiredAmount,
        },
      }),
    );
    return;
  }

  // 3. Existing Game Check - STRICT MODE
  // We do not check for expiration. If the user is in a game state, they are blocked.
  const userGameId = playerGameMap.get(userId);
  const opponentGameId = playerGameMap.get(opponentId);

  console.log('B==========', playerGameMap);

  // --- Handle User's Existing Game ---
  if (userGameId) {
    const userGame = gameStates.get(userGameId);

    if (userGame) {
        console.log(`[GAME_REQUEST_BLOCK] User ${userId} blocked. Active Game: ${userGameId}. Status: ${userGame.status}. GameOverState: ${!!userGame.gameOverState}`);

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

          console.log(
            `Tournament request ${requestId} registered as pending for user ${userId}. Attached to game ${userGameId}`,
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
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'You are already in an active game',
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
      console.log(`[GAME_REQUEST_CLEANUP] Cleaning up orphaned player mapping for user ${userId} -> ${userGameId}`);
      playerGameMap.delete(userId);
    }
  }

  // --- Handle Opponent's Existing Game ---
  if (opponentGameId) {
    const opponentGame = gameStates.get(opponentGameId);

    if (opponentGame) {
        console.log(`[GAME_REQUEST_BLOCK] Opponent ${opponentId} blocked. Active Game: ${opponentGameId}. Status: ${opponentGame.status}`);

        // For tournament games with opponent busy
        if (gameType === GAME_TYPES.TOURNAMENT) {
          ws.send(
            JSON.stringify({
              type: 'ERROR',
              message:
                'Your opponent is currently in another game. Please try again later.',
              data: {
                opponentGameId,
                gameStatus: opponentGame.status,
              },
            }),
          );
          return;
        }

        // For non-tournament games, REJECT STRICTLY
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'One or both players are already in a game',
          }),
        );
        return;
    } else {
      // Orphaned mapping
      console.log(`[GAME_REQUEST_CLEANUP] Cleaning up orphaned player mapping for opponent ${opponentId} -> ${opponentGameId}`);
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
  for (const [reqId, request] of pendingRequests.entries()) {
    // Ensure strict string comparison for stored requests
    const requestUserId = String(request.user._id);
    const requestOpponentId = String(request.opponent._id);

    if (
      requestUserId === opponentId &&
      requestOpponentId === userId &&
      // FIX: Ensure numeric match for stake
      Number(request.stake.amount) === Number(stake.amount) &&
      request.gameType === gameType &&
      request.tournamentId === tournamentId
    ) {
      existingRequest = { id: reqId, ...request };
      break;
    }
  }

  // If there's a mutual request, auto-accept it
  if (existingRequest) {
    console.log(
      `Mutual request detected! Auto-accepting request ${existingRequest.id}`,
    );

    if (existingRequest.timeout) {
      clearTimeout(existingRequest.timeout);
    }

    // Clean up ALL pending requests between these two players before accepting
    const cleanedCount = cleanupRequestsBetweenPlayers(userId, opponentId);
    console.log(
      `Cleaned up ${cleanedCount} pending requests between players before auto-accept`,
    );

    await handleGameRequestAccepted({
      ws,
      data: {
        requestId: existingRequest.id,
      },
    });

    console.log(`Auto-accepted mutual request (ID: ${existingRequest.id})`);
    return;
  }

  // 5. Create New Request
  const toPlayer = clients.get(opponentId);
  const requestId = generateId();

  // Create pending request for non-battle games
  if (gameType !== GAME_TYPES.BATTLE) {
    const expiryTimeout = setTimeout(() => {
      const request = pendingRequests.get(requestId);
      if (request) {
        pendingRequests.delete(requestId);
        console.log(`Request ${requestId} expired and was cleaned up`);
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
  sendGameRequestNotification({
    _id: userId,
    requestId,
    stake: stake,
    tournamentId,
    gameType,
  });

  console.log(`${gameType} game request sent (ID: ${requestId})`);
};
