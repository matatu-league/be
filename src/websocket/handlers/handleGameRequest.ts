import BattleSession from '../../models/BattleSession';
import { WebSocketMessageType } from '../../types/messageTypes';
import { sendPushNotification } from '../../utils/pushNotifications';
import { clients, pendingRequests, playerGameMap } from '../state';
import { WsRequestProps } from '../types';
import { generateId } from '../wsUtil';

export const handleGameRequest = async ({ ws, data }: WsRequestProps) => {
  const { user, opponent, isBattle } = data;
  const { stake } = opponent;
  
  // Check if either player is already in a game
  if (playerGameMap.has(user.uid) || playerGameMap.has(opponent.uid)) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players are already in a game',
      }),
    );
    return;
  }

  const requiredAmount = stake.amount;
  // Determine if life can be used and mark it
  const isLifeValid = stake.amount === 25;
  const opponentHasInsufficientBalance = opponent.balance < requiredAmount;
  const opponentCanUseLife = isLifeValid && opponent.lives > 0;

  if (opponentHasInsufficientBalance) {
    if (opponentCanUseLife) {
      opponent.hasUsedLife = true;
    } else {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: "Your opponent couldn't join this round",
        }),
      );
      return;
    }
  }

  const userHasInsufficientBalance = user.balance < requiredAmount;
  const userCanUseLife = isLifeValid && user.lives > 0;

  if (userHasInsufficientBalance) {
    if (userCanUseLife) {
      user.hasUsedLife = true;
    } else {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: "You don't have enough coins or lives to join this game",
        }),
      );
      return;
    }
  }

  const toPlayer = clients.get(opponent.uid);
  const requestId = generateId();

  if (!isBattle) {
    const expiryTimeout = setTimeout(() => {
      pendingRequests.delete(requestId);
    }, 10000);
    pendingRequests.set(requestId, {
      user,
      opponent,
      stake,
      isBattle,
      timestamp: Date.now(),
      timeout: expiryTimeout,
    });
  } else {
    pendingRequests.set(requestId, {
      user,
      opponent,
      stake,
      isBattle,
      timestamp: Date.now(),
    });
    BattleSession.create({
      requestId,
      players: [user.uid, opponent.uid],
      stake,
      wins: { [user.uid]: 0, [opponent.uid]: 0 },
    });
  }

  if (toPlayer) {
    toPlayer.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST,
        data: {
          requestId,
          user,
          opponent,
          stake,
          expiresAt: Date.now() + 10000,
        },
      }),
    );
  }

  await sendPushNotification(
    opponent.uid,
    isBattle ? '⚔️ Battle Challenge!' : '🎮 Game Request!',
    `${user.username} has challenged you to a ${
      isBattle ? 'battle' : 'game'
    }!`,
    {
      request: JSON.stringify({
        requestId,
        user,
        opponent,
        stake,
        expiresAt: Date.now() + 10000,
      }),
      type: isBattle ? 'BATTLE_REQUEST' : 'GAME_REQUEST',
      stake: JSON.stringify(stake),
    },
  );
  console.log(`Game request sent (ID: ${requestId})`);
};
