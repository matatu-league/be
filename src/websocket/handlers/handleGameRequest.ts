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

export const handleGameRequest = async ({ ws, data }: WsRequestProps) => {
  const { user, opponent, gameType, tournamentId, stake } = data;

  // Check for existing games and clean up expired ones
  const userGameId = playerGameMap.get(user.uid);
  const opponentGameId = playerGameMap.get(opponent.uid);

  // Handle user's existing game
  if (userGameId) {
    const userGame = gameStates.get(userGameId);
    
    if (userGame) {
      const { expired, reason } = isGameExpired(userGame);
      
      if (expired) {
        console.log(`Cleaning up expired game ${userGameId} for user ${user.uid}: ${reason}`);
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
              message: 'Tournament game request registered. Will start after current game completes.',
              data: {
                requestId,
                tournamentId,
                currentGameId: userGameId,
                pending: true,
              },
            }),
          );

          console.log(
            `Tournament request ${requestId} registered as pending for user ${user.uid}. Attached to game ${userGameId}`,
          );

          // Notify opponent
          const toPlayer = clients.get(opponent.uid);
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
      console.log(`Cleaning up orphaned player mapping for ${user.uid}`);
      playerGameMap.delete(user.uid);
    }
  }

  // Handle opponent's existing game
  if (opponentGameId) {
    const opponentGame = gameStates.get(opponentGameId);
    
    if (opponentGame) {
      const { expired, reason } = isGameExpired(opponentGame);
      
      if (expired) {
        console.log(`Cleaning up expired game ${opponentGameId} for opponent ${opponent.uid}: ${reason}`);
        cleanupGame(opponentGameId, reason);
      } else {
        console.log('====opponentGameId====', {
          requestId,
          tournamentId,
          user,
          opponent,
          stake,
          gameType,
          expiresAt: Date.now() + 10000,
          pending: true,
        });
        // For tournament games with opponent busy
        if (gameType === GAME_TYPES.TOURNAMENT) {
          console.log('====opponentGameId====');
          
          ws.send(
            JSON.stringify({
              type: 'ERROR',
              message: 'Your opponent is currently in another game. Please try again later.',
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
      console.log(`Cleaning up orphaned player mapping for ${opponent.uid}`);
      playerGameMap.delete(opponent.uid);
    }
  }

  // Clean up any missed game results
  const missed = missedGameResults.get(user.uid);
  if (missed) {
    missedGameResults.delete(user.uid);
  }

  // Check if there's an existing request from opponent to user (mutual request)
  let existingRequest = null;
  for (const [reqId, request] of pendingRequests.entries()) {
    if (
      request.user.uid === opponent.uid &&
      request.opponent.uid === user.uid &&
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

    
    await handleGameRequestAccepted({
      ws,
      data: {
        requestId: existingRequest.id,
      },
    });

    pendingRequests.delete(existingRequest.id);


    console.log(`Auto-accepted mutual request (ID: ${existingRequest.id})`);
    return;
  }

  // Calculate required amount for tournament games
  console.log('========requiredAmount======', stake);

  let requiredAmount = stake.amount;
  
  console.log('========requiredAmount======', requiredAmount);
  
  if (gameType === GAME_TYPES.TOURNAMENT && tournamentId) {
    requiredAmount = await getTournamentStakeRequirement(
      tournamentId,
      stake.amount,
    );
  }

  // Validate balances
  const opponentHasInsufficientBalance = opponent.balance < requiredAmount;

  if (opponentHasInsufficientBalance) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: "Your opponent couldn't join this round",
      }),
    );
    return;
  }

  const userHasInsufficientBalance = user.balance < requiredAmount;

  if (userHasInsufficientBalance) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: "You don't have enough coins to join this game",
      }),
    );
    return;
  }

  const toPlayer = clients.get(opponent.uid);
  const requestId = generateId();

  // Create pending request for non-battle games
  if (gameType !== GAME_TYPES.BATTLE) {
    pendingRequests.set(requestId, {
      user,
      opponent,
      stake,
      tournamentId,
      gameType,
      timestamp: Date.now(),
      timeout: null,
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
    uid: user.uid,
    requestId,
    stake: stake,
    tournamentId,
    gameType,
  });

  console.log(`${gameType} game request sent (ID: ${requestId})`);
};