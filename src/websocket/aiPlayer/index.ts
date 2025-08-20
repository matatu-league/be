import { WebSocketMessageType } from '../../types/messageTypes';
import { gameStates, playerGameMap } from '../state';
import { PlayerInfo, GameStake } from '../types';
import { initializeDeck } from '../../utils/cardUtils';
import User from '../../models/User';
import { handleAIMove } from './player';
import { handleMove } from '../handlers/moves';

export const manageAIMove = async ({ ws, data }) => {
  const gameState = gameStates.get(data.gameId);
  if (
    gameState?.currentTurn.match('ai_bot') &&
    gameState?.status !== 'GAME_OVER'
  ) {
    const moveData = await handleAIMove(gameState);
    await handleMove({ ws, data: moveData });
    // console.log("=AI MOVE=", moveData, {
    //   hands: Object.fromEntries(
    //     Object.entries(gameState.players).map(([id, player]) => [
    //       player.username || id,
    //       player.hand.map(c => `${c.v}${c.s}`) // format like "10S", "9C"
    //     ])
    //   ),
    //   playedCards: gameState.playedCards.map(c => `${c.v}${c.s}`),
    //   deck: gameState.deck.slice(0, 10).map(c => `${c.v}${c.s}`),
    // });
  }
};

export const handleAIGameRequest = async ({
  ws,
  data,
}: {
  data: any;
}): Promise<void> => {
  const humanPlayerId = data.user.uid;
  if (!humanPlayerId) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Player ID required',
      }),
    );
    return;
  }

  // Check if player is already in a game
  if (playerGameMap.has(humanPlayerId)) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Already in a game',
      }),
    );
    return;
  }

  const stake: GameStake = data.stake;
  let userCanUseLife = false;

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
    if (!data.isBattle && stake.amount > 0) {
      const { amount, charge = 0 } = stake;
      const totalCost = amount + charge;
      const isLifeValid = amount === 25;
      userCanUseLife = isLifeValid && dbUser.lives > 0;
      const userHasBalance = dbUser.balance >= totalCost;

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
      hasUsedLife: false,
      stake: data.user.stake || stake,
    };

    // Initialize game
    const { gameState } = await initializeDeck({
      user: dbUser,
      opponent: { ...dbAIUser, ...data.opponent },
      stake,
      userCanUseLife,
    });

    // Store game state
    playerGameMap.set(humanPlayerInfo.uid, gameState.gameId);
    playerGameMap.set(aiPlayer.uid, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // Send response to human player
    ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
        data: { gameState },
      }),
    );

    console.log(`AI game created: ${gameState.gameId} vs ${aiPlayer.username}`);
  } catch (error) {
    console.error(`Error creating AI game:`, error);
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Failed to create AI game',
      }),
    );
  }
};

// Helper functions that need to be implemented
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
