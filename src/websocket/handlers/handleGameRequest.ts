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

// Game expiration helper
const isGameExpired = (game: any): { expired: boolean; reason?: string } => {
  if (!game) return { expired: true, reason: 'game not found' };

  const now = Date.now();
  const gameAge = now - new Date(game.createdAt).getTime();
  const GAME_EXPIRATION_TIME = 30 * 60 * 1000; // 30 minutes
  const INACTIVE_GAME_TIME = 5 * 60 * 1000; // 5 minutes

  if (game.gameOverState) {
    return { expired: true, reason: 'game over' };
  }

  if (['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'].includes(game.status)) {
    return { expired: true, reason: `status: ${game.status}` };
  }

  if (gameAge > GAME_EXPIRATION_TIME) {
    return { expired: true, reason: 'exceeded max age' };
  }

  if (game.lastActionAt) {
    const inactiveTime = now - game.lastActionAt;
    if (inactiveTime > INACTIVE_GAME_TIME && game.status === 'PLAYING') {
      return { expired: true, reason: 'inactive' };
    }
  }

  return { expired: false };
};

// Cleanup helper
const cleanupGame = (gameId: string, reason: string = 'cleanup') => {
  const game = gameStates.get(gameId);
  if (!game) return;

  console.log(`Cleaning up game ${gameId}: ${reason}`);

  if (game.waitTimeout) {
    clearTimeout(game.waitTimeout);
  }

  Object.keys(game.players).forEach((playerId) => {
    playerGameMap.delete(playerId);
  });

  gameStates.delete(gameId);
};

// Helper to clean up stale pending requests for a player
const cleanupStaleRequests = (userId: string, reason: string = 'cleanup') => {
  const now = Date.now();
  const REQUEST_EXPIRATION_TIME = 10000; // 10 seconds
  let cleanedCount = 0;

  for (const [reqId, request] of pendingRequests.entries()) {
    const isInvolvedInRequest =
      request.user._id === userId || request.opponent._id === userId;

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
    const isRequestBetweenPlayers =
      (request.user._id === userId && request.opponent._id === opponentId) ||
      (request.user._id === opponentId && request.opponent._id === userId);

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

  // Clean up any stale requests for both players first
  cleanupStaleRequests(user._id);
  cleanupStaleRequests(opponent._id);

  // FIRST CHECK: Validate balances before anything else
  let requiredAmount = stake.amount;

  if (gameType === GAME_TYPES.TOURNAMENT && tournamentId) {
    requiredAmount = await getTournamentStakeRequirement(
      tournamentId,
      stake.amount,
    );
  }

  console.log('========requiredAmount======', requiredAmount);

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

  // Check for existing games and clean up expired ones
  const userGameId = playerGameMap.get(user._id);
  const opponentGameId = playerGameMap.get(opponent._id);

  // Handle user's existing game
  if (userGameId) {
    const userGame = gameStates.get(userGameId);

    if (userGame) {
      const { expired, reason } = isGameExpired(userGame);

      if (expired) {
        console.log(
          `Cleaning up expired game ${userGameId} for user ${user._id}: ${reason}`,
        );
        cleanupGame(userGameId, reason);
      } else {
        // For tournament games, allow registering as pending request
        if (gameType === GAME_TYPES.TOURNAMENT) {
          const requestId = generateId();

          const expiryTimeout = setTimeout(() => {
            pendingRequests.delete(requestId);
          }, 10000);

          const gameRequest = {
            user,
            opponent,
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
            `Tournament request ${requestId} registered as pending for user ${user._id}. Attached to game ${userGameId}`,
          );

          // Notify opponent
          const toPlayer = clients.get(opponent._id);
          if (toPlayer) {
            toPlayer.ws.send(
              JSON.stringify({
                type: WebSocketMessageType.GAME_REQUEST,
                data: {
                  requestId,
                  tournamentId,
                  user,
                  opponent,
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

        // For non-tournament games, reject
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
      }
    } else {
      // Orphaned mapping
      console.log(`Cleaning up orphaned player mapping for ${user._id}`);
      playerGameMap.delete(user._id);
    }
  }

  // Handle opponent's existing game
  if (opponentGameId) {
    const opponentGame = gameStates.get(opponentGameId);

    if (opponentGame) {
      const { expired, reason } = isGameExpired(opponentGame);

      if (expired) {
        console.log(
          `Cleaning up expired game ${opponentGameId} for opponent ${opponent._id}: ${reason}`,
        );
        cleanupGame(opponentGameId, reason);
      } else {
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

        // For non-tournament games
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'One or both players are already in a game',
          }),
        );
        return;
      }
    } else {
      console.log(`Cleaning up orphaned player mapping for ${opponent._id}`);
      playerGameMap.delete(opponent._id);
    }
  }

  // Clean up any missed game results
  const missed = missedGameResults.get(user._id);
  if (missed) {
    missedGameResults.delete(user._id);
  }

  // Check if there's an existing request from opponent to user (mutual request)
  let existingRequest = null;
  for (const [reqId, request] of pendingRequests.entries()) {
    if (
      request.user._id === opponent._id &&
      request.opponent._id === user._id &&
      request.stake.amount === stake.amount &&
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
    // This ensures no stale requests remain
    const cleanedCount = cleanupRequestsBetweenPlayers(user._id, opponent._id);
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

  const toPlayer = clients.get(opponent._id);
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
      user,
      opponent,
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
          user,
          opponent,
          stake,
          gameType,
          expiresAt: Date.now() + 10000,
        },
      }),
    );
  }

  // Send push notification
  sendGameRequestNotification({
    _id: user._id,
    requestId,
    stake: stake,
    tournamentId,
    gameType,
  });

  console.log(`${gameType} game request sent (ID: ${requestId})`);
};
