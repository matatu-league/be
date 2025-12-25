// @ts-nocheck
import { createGameSession, updateGameSession } from '../../models/GameSession';
import User from '../../models/User';
import { WebSocketMessageType } from '../../types/messageTypes';
import { encryptJSON } from '../../utils';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';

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
  const request = pendingRequests.get(requestId);

  if (!request) {
    ws.send(
      JSON.stringify({
        type: 'ERRO',
        message: 'Request expired or invalid',
      }),
    );
    return;
  }

  if (request) {
    clearTimeout(request.timeout);
    pendingRequests.delete(requestId);
  }

  const { user, opponent, gameType, stake } = request;

  // Convert IDs to strings immediately to ensure consistency
  const userId = String(user._id);
  const opponentId = String(opponent._id);

  // ==========================================
  // CRITICAL: BALANCE CHECK - MUST BE FIRST
  // ==========================================
  const [dbUser, dbOpponent] = await Promise.all([
    User.findOne({ _id: userId }).lean(),
    User.findOne({ _id: opponentId }).lean(),
  ]);

  if (!dbUser || !dbOpponent) {
    ws.send(
      JSON.stringify({
        type: 'ERRO',
        message: 'User(s) not found in database',
      }),
    );
    pendingRequests.delete(requestId);
    return;
  }

  // Ensure DB objects also use string IDs
  const dbUserId = String(dbUser._id);
  const dbOpponentId = String(dbOpponent._id);

  // Calculate total required amount (stake + charge)
  const totalRequired = (stake?.amount || 0) + (stake?.charge || 0);

  // Validate user balance
  if (dbUser.balance < totalRequired) {
    const fromPlayer = clients.get(userId);
    const toPlayer = clients.get(opponentId);

    const errorResponse = {
      type: 'ERRO',
      message: `Insufficient balance. Required: ${totalRequired}, Available: ${dbUser.balance}`,
      code: 'INSUFFICIENT_BALANCE_USER',
    };

    if (fromPlayer) {
      fromPlayer.ws.send(JSON.stringify(errorResponse));
    }
    if (toPlayer) {
      toPlayer.ws.send(
        JSON.stringify({
          type: 'ERRO',
          message: `${
            dbUser.username || 'Opponent'
          } has insufficient balance to start the game`,
          code: 'OPPONENT_INSUFFICIENT_BALANCE',
        }),
      );
    }

    pendingRequests.delete(requestId);
    console.log(
      `Game rejected: User ${dbUserId} insufficient balance (${dbUser.balance} < ${totalRequired})`,
    );
    return;
  }

  // Validate opponent balance
  if (dbOpponent.balance < totalRequired) {
    const fromPlayer = clients.get(userId);
    const toPlayer = clients.get(opponentId);

    const errorResponse = {
      type: 'ERRO',
      message: `Insufficient balance. Required: ${totalRequired}, Available: ${dbOpponent.balance}`,
      code: 'INSUFFICIENT_BALANCE_OPPONENT',
    };

    if (toPlayer) {
      toPlayer.ws.send(JSON.stringify(errorResponse));
    }
    if (fromPlayer) {
      fromPlayer.ws.send(
        JSON.stringify({
          type: 'ERRO',
          message: `${
            dbOpponent.username || 'Opponent'
          } has insufficient balance to start the game`,
          code: 'OPPONENT_INSUFFICIENT_BALANCE',
        }),
      );
    }

    pendingRequests.delete(requestId);
    return;
  }

  // ==========================================
  // END BALANCE CHECK
  // ==========================================

  const userCurrentGameId = playerGameMap.get(userId);
  const opponentCurrentGameId = playerGameMap.get(opponentId);

  if (gameType === GAME_TYPES.TOURNAMENT && request.tournamentId) {
    if (userCurrentGameId) {
      const currentGameState = gameStates.get(userCurrentGameId);

      if (currentGameState) {
        currentGameState.pendingRequestId = requestId;
        gameStates.set(userCurrentGameId, currentGameState);

        updateGameSession(userCurrentGameId, {
          pendingRequestId: requestId,
        }).catch((err) => {
          console.error(
            'Failed to update game session with pending request:',
            err,
          );
        });

        const fromPlayer = clients.get(userId);
        const toPlayer = clients.get(opponentId);

        if (fromPlayer && toPlayer) {
          const response = {
            type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
            data: {
              pending: true,
              pendingRequestId: requestId,
              message: 'Tournament request queued - finish current game first',
            },
          };

          fromPlayer.ws.send(JSON.stringify(response));
          toPlayer.ws.send(JSON.stringify(response));
        }

        if (request.timeout) {
          clearTimeout(request.timeout);
          request.timeout = null;
        }

        pendingRequests.set(requestId, request);

        console.log(
          `Tournament request ${requestId} added to game ${userCurrentGameId} as pending`,
        );
        return;
      }
    }

    if (opponentCurrentGameId) {
      const currentGameState = gameStates.get(opponentCurrentGameId);

      if (currentGameState) {
        currentGameState.pendingRequestId = requestId;
        gameStates.set(opponentCurrentGameId, currentGameState);

        updateGameSession(opponentCurrentGameId, {
          pendingRequestId: requestId,
        }).catch((err) => {
          console.error(
            'Failed to update game session with pending request:',
            err,
          );
        });

        const fromPlayer = clients.get(userId);
        const toPlayer = clients.get(opponentId);

        if (fromPlayer && toPlayer) {
          const response = {
            type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
            data: {
              gameState: encryptJSON(currentGameState),
              pendingRequestId: requestId,
              message: 'Tournament request queued - finish current game first',
            },
          };

          fromPlayer.ws.send(JSON.stringify(response));
          toPlayer.ws.send(JSON.stringify(response));
        }

        console.log(
          `Tournament request ${requestId} added to game ${opponentCurrentGameId} as pending`,
        );
        return;
      }
    }
  } else {
    if (userCurrentGameId || opponentCurrentGameId) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'One or both players are already in a game',
        }),
      );
      return;
    }
  }

  const fromPlayer = clients.get(userId);
  const toPlayer = clients.get(opponentId);

  if (!fromPlayer || !toPlayer) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players disconnected',
      }),
    );
    pendingRequests.delete(requestId);
    return;
  }

  if (gameType === GAME_TYPES.TOURNAMENT) {
    const tournamentId = request.tournamentId;

    if (!tournamentId) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Tournament ID is required for tournament games',
        }),
      );
      pendingRequests.delete(requestId);
      return;
    }
  }

  const { gameState } = await initializeDeck({
    user: { ...dbUser, _id: dbUserId }, // Ensure _id passed to helper is string
    opponent: { ...dbOpponent, _id: dbOpponentId }, // Ensure _id passed to helper is string
    stake: stake,
    gameType,
    tournamentId: request.tournamentId,
  });

  playerGameMap.set(dbUserId, gameState.gameId);
  playerGameMap.set(dbOpponentId, gameState.gameId);
  gameStates.set(gameState.gameId, gameState);

  const response = {
    type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
    data: {
      gameState: encryptJSON(gameState),
    },
  };

  fromPlayer.ws.send(JSON.stringify(response));
  toPlayer.ws.send(JSON.stringify(response));

  createGameSession(gameState).catch((err) => {
    console.error('Failed to persist game state:', err);
  });

  switch (gameType) {
    case GAME_TYPES.TOURNAMENT:
      if (request.tournamentId) {
        await Promise.all([
          User.updateOne(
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
          User.updateOne(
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
      }
      break;

    case GAME_TYPES.NORMAL:
    default:
      break;
  }

  console.log(`${gameType} game started (Game ID: ${gameState.gameId})`);
};
