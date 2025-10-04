// @ts-nocheck
import { WebSocketMessageType } from '../../types/messageTypes';
import { gameStates, playerGameMap, missedGameResults } from '../state';
import { PlayerInfo, GameStake, WsRequestProps } from '../types';
import { initializeDeck } from '../../utils/cardUtils';
import { getTournamentStakeRequirement } from '../../utils';
import User from '../../models/User';
import { handleAIMove } from './player';
import { handleMove } from '../handlers/moves';

// Game type constants
export const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE'
};

export const manageAIMove = async ({ ws, data }) => {
  const gameState = gameStates.get(data.gameId);
  if (
    gameState?.currentTurn.match('ai_bot') &&
    gameState?.status !== 'GAME_OVER'
  ) {
    const moveData = await handleAIMove(gameState);
    await handleMove({ ws, data: moveData });
  }
};

export const handleAIGameRequest = async ({
  ws,
  data,
}: WsRequestProps): Promise<void> => {
  const humanPlayerId = data.user.uid;
  const { gameType, tournamentId } = data;

  if (!humanPlayerId) {
    console.log('=====BBB=====1');
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Player ID required',
      }),
    );
    return;
  }

  // Check if player is already in a game
  const gameId = playerGameMap.get(humanPlayerId);
  const game = gameStates.get(gameId);
  
  if (game?.gameOverState) {
    gameStates.delete(gameId);
  }
  
  const missed = missedGameResults.get(humanPlayerId);
  if (missed) {
    missedGameResults.delete(humanPlayerId);
  }

  if (playerGameMap.has(humanPlayerId)) {
    console.log('=====BBB=====2');
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Already in a game',
      }),
    );
    return;
  }

  console.log('=====BBB=====3');

  // Validate tournament data
  if (gameType === GAME_TYPES.TOURNAMENT) {
    if (!tournamentId) {
      console.log('=====BBB=====4');
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Tournament ID is required for tournament games',
        }),
      );
      return;
    }

    if (!data.entryFee || typeof data.entryFee !== 'number') {
      console.log('=====BBB=====5', data);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Valid entry fee is required for tournament games',
        }),
      );
      return;
    }

    if (data.entryFee < 0) {
      console.log('=====BBB=====6');
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Entry fee must be a positive number',
        }),
      );
      return;
    }
  }

  // Use entryFee for tournaments, stake for normal games
  const stake: GameStake = gameType === GAME_TYPES.TOURNAMENT 
    ? { amount: data.entryFee, charge: data.charge || 0 }
    : data.stake;

  if (!stake || typeof stake.amount === 'undefined') {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: gameType === GAME_TYPES.TOURNAMENT 
          ? 'Entry fee is required' 
          : 'Stake is required',
      }),
    );
    return;
  }

  let userCanUseLife = false;
  let requiredAmount = stake.amount;

  console.log('==requiredAmount==', requiredAmount);

  try {
    const dbUser = await User.findOne({ uid: humanPlayerId }).lean();

    if (!dbUser) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'User not found in database',
        }),
      );
      return;
    }

    // Validate balance/lives for paid games
    if (stake.amount > 0) {
      const { charge = 0 } = stake;
      const totalCost = requiredAmount + charge;
      const isLifeValid = stake.amount === 25; // Use original stake amount for life validation
      userCanUseLife = isLifeValid && dbUser.lives > 0;
      const userHasBalance = dbUser.balance >= totalCost;

      if (!userHasBalance && !userCanUseLife) {
        const gameTypeLabel = gameType === GAME_TYPES.TOURNAMENT ? 'tournament' : 'game';
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: `You have insufficient balance and no lives to join this ${gameTypeLabel}`,
          }),
        );
        return;
      }

      // Mark if user will use a life
      if (!userHasBalance && userCanUseLife) {
        data.user.hasUsedLife = true;
      }
    }

    // Get specific AI opponent using data.opponent.uid
    if (!data.opponent.uid) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'AI user ID is required',
        }),
      );
      return;
    }

    const dbAIUser = await User.findOne({
      uid: data.opponent.uid,
      isAI: true,
    }).lean();

    if (!dbAIUser) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Specified AI user not found in database',
        }),
      );
      return;
    }

    const aiPlayer: PlayerInfo = convertAIUserToPlayerInfo(
      dbAIUser,
      data,
      data.opponent.stake || stake,
    );

    const humanPlayerInfo: PlayerInfo = {
      uid: dbUser.uid,
      username: dbUser.username,
      avatar: dbUser.avatar || 1,
      balance: dbUser.balance,
      lives: dbUser.lives,
      isAI: false,
      hasUsedLife: data.user.hasUsedLife || false,
      stake: data.user.stake || stake,
    };

    // Initialize game with tournament/game type context
    const gameInitData = {
      user: dbUser,
      opponent: { ...dbAIUser, ...data.opponent },
      stake: {
        ...stake,
        amount: requiredAmount, // Use calculated tournament amount
      },
      userCanUseLife,
      gameType,
      tournamentId,
      entryFee: gameType === GAME_TYPES.TOURNAMENT ? data.entryFee : undefined,
    };

    const { gameState } = await initializeDeck(gameInitData);

    // Store game state
    playerGameMap.set(humanPlayerInfo.uid, gameState.gameId);
    playerGameMap.set(aiPlayer.uid, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    const { waitTimeout, moveTimeout, ...cleanGameState } = gameState;

    // Send response to human player
    setTimeout(() => {
      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
          data: { 
            gameState: cleanGameState,
            gameType,
            tournamentId,
            entryFee: gameType === GAME_TYPES.TOURNAMENT ? data.entryFee : undefined,
          },
        }),
      );
    }, 1000);
    
    const gameTypeLabel = gameType === GAME_TYPES.TOURNAMENT 
      ? `Tournament (${tournamentId})` 
      : gameType || 'AI';
    
    console.log(`${gameTypeLabel} game created: ${gameState.gameId} vs ${aiPlayer.username}`);
  } catch (error) {
    console.error(`Error creating AI game:`, error);
    const gameTypeLabel = gameType === GAME_TYPES.TOURNAMENT ? 'tournament' : 'AI game';
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: `Failed to create ${gameTypeLabel}`,
      }),
    );
  }
};

// Helper functions
const convertAIUserToPlayerInfo = (
  dbAIUser: any,
  data: any,
  stake: GameStake,
): PlayerInfo => {
  return {
    uid: dbAIUser.uid,
    username: data.opponent.username,
    avatar: data.opponent.avatar || 1,
    balance: dbAIUser.balance,
    lives: dbAIUser.lives,
    isAI: true,
    hasUsedLife: false,
    stake: stake,
  };
};

const getRandomThinkingDelay = (min: number, max: number): number => {
  return Math.floor(Math.random() * (max - min + 1)) + min;
};