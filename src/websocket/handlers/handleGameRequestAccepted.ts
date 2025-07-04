// import { updateBattleStatusByRequestId } from '../../controllers/battle.controller';
import { WebSocketMessageType } from '../../types/messageTypes';
import { initializeDeck } from '../../utils/cardUtils';
import { clients, gameStates, pendingRequests, playerGameMap } from '../state';
import { GameState } from '../types';
import { generateId } from '../wsUtil';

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

    const isLifeValid = amount === 200;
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

  const { deck, playerHands, cuttingCard } = initializeDeck([
    user.uid,
    opponent.uid,
  ]);

  const gameId = generateId();
  const gameState: GameState = {
    gameId,
    players: {
      [user.uid]: {
        id: user.uid,
        uid: user.uid,
        hand: playerHands[user.uid],
        username: user.username,
        avatar: user.avatar,
        balance: user.balance,
        hasUsedLife: userCanUseLife, // Use life if available for 200 stake
        ready: false,
        stake: opponent.stake,
        lives: user.lives || 0,
        status: 'WAITING',
      },
      [opponent.uid]: {
        id: opponent.uid,
        uid: opponent.uid,
        hand: playerHands[opponent.uid],
        username: opponent.username,
        avatar: opponent.avatar,
        balance: opponent.balance,
        hasUsedLife: opponentCanUseLife, // Use life if available for 200 stake
        ready: false,
        stake: opponent.stake,
        lives: opponent.lives || 0,
        status: 'WAITING',
      },
    },
    status: 'ACTIVE',
    userId: user.uid,
    currentTurn: user.uid,
    cuttingCard,
    deck,
    ready: new Set(),
    playedCards: [],
    currentCard: null,
    chosenSuit: null,
    createdAt: new Date(),
    stake: opponent.stake,
    activePenaltyCount: 0,
    isBattle,
    actions: [],
  };

  console.log(JSON.stringify(gameState));

  // Update player-game mappings
  playerGameMap.set(user.uid, gameId);
  playerGameMap.set(opponent.uid, gameId);
  gameStates.set(gameId, gameState);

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
