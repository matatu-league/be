import { sendGameRequestNotification } from '../../firebase/notifications';
import { WebSocketMessageType } from '../../types/messageTypes';
import { getTournamentStakeRequirement } from '../../utils';
import { clients, gameStates, missedGameResults, pendingRequests, playerGameMap } from '../state';
import { WsRequestProps } from '../types';
import { generateId } from '../wsUtil';
import { handleGameRequestAccepted } from './handleGameRequestAccepted';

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
  const game = gameStates.get(gameId);
  if (game?.gameOverState) {
    gameStates.delete(gameId);
  }
  
  const missed = missedGameResults.get(user.uid);
  if (missed) {
    missedGameResults.delete(user.uid);
  }
  
  if (playerGameMap.has(user.uid) || playerGameMap.has(opponent.uid)) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'One or both players are already in a game',
      }),
    );
    return;
  }
  
  // Check if there's an existing request from opponent to user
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
    console.log(`Mutual request detected! Auto-accepting request ${existingRequest.id}`);
    
    // Clear the timeout for the existing request
    if (existingRequest.timeout) {
      clearTimeout(existingRequest.timeout);
    }
    
    // Remove the existing request from pending
    pendingRequests.delete(existingRequest.id);
    
    // Execute the game request accepted handler
    await handleGameRequestAccepted({
      ws,
      data: {
        requestId: existingRequest.id,
      },
    });
    
    console.log(`Auto-accepted mutual request (ID: ${existingRequest.id})`);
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
    gameType,
  });
  
  console.log(`${gameType} game request sent (ID: ${requestId})`);
};