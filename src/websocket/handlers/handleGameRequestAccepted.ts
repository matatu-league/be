// import { updateBattleStatusByRequestId } from '../../controllers/battle.controller';
import User from '../../models/User';
import { WebSocketMessageType } from '../../types/messageTypes';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';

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

  const { user, opponent, isBattle } = request;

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

  if (!isBattle) {
    const { amount, charge } = opponent.stake;
    const totalCost = amount + charge;

    const isLifeValid = amount === 25;
    opponentCanUseLife = isLifeValid && opponent.lives > 0;
    userCanUseLife = isLifeValid && user.lives > 0; // Check if user can also use life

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

  if (!isBattle) {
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

  if (!fromPlayer || !toPlayer) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players disconnected',
      }),
    );
    return;
  }

  // ✅ Initialize game using up-to-date user objects
  const { gameState } = await initializeDeck({
    user: dbUser,
    opponent: dbOpponent,
    stake: opponent.stake,
    opponentCanUseLife,
    userCanUseLife
  });

  console.log('====================================');
  console.log('Game Request Accepted:', gameState);
  console.log('====================================');

  // ✅ Store game
  playerGameMap.set(dbUser.uid, gameState.gameId);
  playerGameMap.set(dbOpponent.uid, gameState.gameId);
  gameStates.set(gameState.gameId, gameState);

  const response = {
    type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
    data: {
      gameState,
    },
  };

  fromPlayer.ws.send(JSON.stringify(response));
  toPlayer.ws.send(JSON.stringify(response));

  // await updateBattleStatusByRequestId(requestId, 'ONGOING');
};
