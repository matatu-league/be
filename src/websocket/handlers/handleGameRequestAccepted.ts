// import { updateBattleStatusByRequestId } from '../../controllers/battle.controller';
// @ts-nocheck
import { createGameSession, updateGameSession } from '../../models/GameSession';
import User from '../../models/User';
import { WebSocketMessageType } from '../../types/messageTypes';
import { encryptJSON } from '../../utils';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';

// Game type constants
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

// Implementation
export const handleGameRequestAccepted = async ({
  ws,
  data,
}: HandleGameRequestAcceptedProps): Promise<void> => {
  const { requestId } = data;
  const request = pendingRequests.get(requestId);

  if (!request) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Request expired or invalid',
      }),
    );
    return;
  }

  if (request.timeout) {
    clearTimeout(request.timeout);
  }

  pendingRequests.delete(requestId);

  const { user, opponent, gameType } = request;

  // Double check players aren't in other games (race condition)
  if (playerGameMap.has(user.uid) || playerGameMap.has(opponent.uid)) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players are already in a game',
      }),
    );
    return;
  }

  let opponentCanUseLife = false;
  let userCanUseLife = false;

  // Handle balance and life validation for non-battle games
  if (gameType !== GAME_TYPES.BATTLE) {
    const { amount, charge } = opponent.stake;
    const totalCost = amount + charge;

    const isLifeValid = amount === 25;
    opponentCanUseLife = isLifeValid && opponent.lives > 0;
    userCanUseLife = isLifeValid && user.lives > 0;

    const hasSufficientBalance = opponent.balance >= totalCost;

    if (!hasSufficientBalance) {
      if (!opponentCanUseLife) {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Opponent has insufficient balance and no lives to use',
          }),
        );
        return;
      }
    }
  }

  const fromPlayer = clients.get(user.uid);
  const toPlayer = clients.get(opponent.uid);

  if (!fromPlayer || !toPlayer) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players disconnected',
      }),
    );
    return;
  }

  // ✅ Fetch full user documents from DB
  const [dbUser, dbOpponent] = await Promise.all([
    User.findOne({ uid: user.uid }).lean(),
    User.findOne({ uid: opponent.uid }).lean(),
  ]);

  if (!dbUser || !dbOpponent) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'User(s) not found in database',
      }),
    );
    return;
  }

  // Tournament-specific validation
  if (gameType === GAME_TYPES.TOURNAMENT) {
    // Check if both players are in the same tournament and eligible to play
    const tournamentId = request.tournamentId; // Assuming this is passed in the request

    if (!tournamentId) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Tournament ID is required for tournament games',
        }),
      );
      return;
    }

    // Validate tournament eligibility for both players
    const userTournamentProgress = dbUser.tournamentProgress?.find(
      (tp) => tp.tournamentId.toString() === tournamentId.toString(),
    );
    const opponentTournamentProgress = dbOpponent.tournamentProgress?.find(
      (tp) => tp.tournamentId.toString() === tournamentId.toString(),
    );

    if (!userTournamentProgress || !opponentTournamentProgress) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'One or both players are not registered for this tournament',
        }),
      );
      return;
    }

    if (
      userTournamentProgress.status !== 'active' ||
      opponentTournamentProgress.status !== 'active'
    ) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'One or both players are not active in this tournament',
        }),
      );
      return;
    }

    // Check if players have already played against each other in this tournament
    if (
      userTournamentProgress.opponentsPlayed.includes(dbOpponent._id) ||
      opponentTournamentProgress.opponentsPlayed.includes(dbUser._id)
    ) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Players have already faced each other in this tournament',
        }),
      );
      return;
    }
  }

  // Balance validation for non-battle games (including tournaments)
  if (gameType !== GAME_TYPES.BATTLE) {
    const { amount, charge } = opponent.stake;
    const totalCost = amount + charge;

    const isLifeValid = amount === 25;

    opponentCanUseLife = isLifeValid && dbOpponent.lives > 0;
    userCanUseLife = isLifeValid && dbUser.lives > 0;

    const opponentHasBalance = dbOpponent.balance >= totalCost;
    const userHasBalance = dbUser.balance >= totalCost;

    if (!opponentHasBalance && !opponentCanUseLife) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Opponent has insufficient balance and no lives to use',
        }),
      );
      return;
    }

    if (!userHasBalance && !userCanUseLife) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'You have insufficient balance and no lives to use',
        }),
      );
      return;
    }
  }

  // ✅ Initialize game using up-to-date user objects
  const { gameState } = await initializeDeck({
    user: dbUser,
    opponent: dbOpponent,
    stake: opponent.stake,
    opponentCanUseLife,
    userCanUseLife,
    gameType, // Pass game type to initializeDeck
    tournamentId: request.tournamentId, // Pass tournament ID if applicable
  });

  // ✅ Store game
  playerGameMap.set(dbUser.uid, gameState.gameId);
  playerGameMap.set(dbOpponent.uid, gameState.gameId);
  gameStates.set(gameState.gameId, gameState);
  

  const response = {
    type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
    data: {
      gameState: encryptJSON(gameState),
    },
  };

  fromPlayer.ws.send(JSON.stringify(response));
  toPlayer.ws.send(JSON.stringify(response));

  createGameSession(gameState).catch(err => {
    console.error('Failed to persist game state:', err);
  });

  // Handle different game type specific actions
  switch (gameType) {
    case GAME_TYPES.BATTLE:
      // await updateBattleStatusByRequestId(requestId, 'ONGOING');
      break;

    case GAME_TYPES.TOURNAMENT:
      // Update tournament progress for both players
      if (request.tournamentId) {
        await Promise.all([
          User.updateOne(
            {
              uid: dbUser.uid,
              'tournamentProgress.tournamentId': request.tournamentId,
            },
            {
              $addToSet: {
                'tournamentProgress.$.opponentsPlayed': dbOpponent._id,
              },
              $set: { 'tournamentProgress.$.lastUpdated': new Date() },
            },
          ),
          User.updateOne(
            {
              uid: dbOpponent.uid,
              'tournamentProgress.tournamentId': request.tournamentId,
            },
            {
              $addToSet: { 'tournamentProgress.$.opponentsPlayed': dbUser._id },
              $set: { 'tournamentProgress.$.lastUpdated': new Date() },
            },
          ),
        ]);
      }
      break;

    case GAME_TYPES.NORMAL:
    default:
      // No additional actions needed for normal games
      break;
  }

  console.log(`${gameType} game started (Game ID: ${gameState.gameId})`);
};
