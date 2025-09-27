import { sendGameRequestNotification } from '../../firebase/notifications';
import BattleSession from '../../models/BattleSession';
import { WebSocketMessageType } from '../../types/messageTypes';
import { getTournamentStakeRequirement } from '../../utils';
import { clients, gameStates, missedGameResults, pendingRequests, playerGameMap } from '../state';
import { WsRequestProps } from '../types';
import { generateId } from '../wsUtil';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE'
};

export const handleGameRequest = async ({ ws, data }: WsRequestProps) => {
  const { user, opponent, gameType, tournamentId } = data;
  const { stake } = opponent;

  // Check if either player is already in a game
  const gameId = playerGameMap.get(user.uid);
  const game = gameStates.get(gameId)
  if(game?.gameOverState){
    gameStates.delete(gameId)
  }
  const missed = missedGameResults.get(user.uid);

    if (missed) {
      missedGameResults.delete(user.uid);
    }

  if (playerGameMap.has(user.uid) || playerGameMap.has(opponent.uid) ) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players are already in a game',
      }),
    );
    return;
  }

  let requiredAmount = stake.amount;

  if (gameType === GAME_TYPES.TOURNAMENT && tournamentId) {
    requiredAmount = await getTournamentStakeRequirement(tournamentId, stake.amount);
  }
  

  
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

  // Handle different game types
  if (gameType !== GAME_TYPES.BATTLE) {
    const expiryTimeout = setTimeout(() => {
      pendingRequests.delete(requestId);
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
  
  // else {
  //   // Battle game type
  //   pendingRequests.set(requestId, {
  //     user,
  //     opponent,
  //     stake,
  //     gameType,
  //     timestamp: Date.now(),
  //   });
    
  //   BattleSession.create({
  //     requestId,
  //     players: [user.uid, opponent.uid],
  //     stake,
  //     wins: { [user.uid]: 0, [opponent.uid]: 0 },
  //   });
  // }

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

  sendGameRequestNotification({
    uid: user.uid,
    requestId,
    stake: stake.amount,
    tournamentId,
    gameType, // Include game type in notification
  });
  
  console.log(`${gameType} game request sent (ID: ${requestId})`);
};