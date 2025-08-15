import { WebSocketMessageType } from '../../types/messageTypes';
import { gameStates, clients, playerGameMap } from '../state';
import { makeAIMove, getNextPlayer, AI_CONFIGS, GameRules } from './aiPlayer';
import {
  GameState,
  PlayerInfo,
  ExtendedWebSocket,
  MoveData,
  GameStake,
} from '../types';
import { initializeDeck } from '../../utils/cardUtils';
import { handleMove } from '../handlers/moves';
import User from '../../models/User';
import { getNextAction } from '../../../rules/rules';
import { validateMove } from '../handlers/moves/validation';

interface AIGameRequestData {
  user: PlayerInfo;
  stake: GameStake;
  opponent: PlayerInfo;
  isBattle?: boolean;
}

/**
 * Generate a random thinking delay to make AI appear more human-like
 * @param min Minimum delay in milliseconds (default: 200)
 * @param max Maximum delay in milliseconds (default: 1000)
 * @returns Random delay in milliseconds
 */
const getRandomThinkingDelay = (
  min: number = 200,
  max: number = 1000,
): number => {
  return Math.floor(Math.random() * (max - min + 1)) + min;
};

/**
 * Add contextual thinking delay based on game complexity
 * More complex situations require longer thinking time
 */
const getContextualThinkingDelay = (
  gameState: GameState,
  playerId: string,
  gameRules: GameRules,
): number => {
  const baseMin = 200;
  const baseMax = 1000;

  let complexityMultiplier = 1;
  const player = gameState.players[playerId];

  if (!player) return getRandomThinkingDelay(baseMin, baseMax);

  // Adjust delay based on game-specific complexity
  const handSize = player.hand?.length || 0;
  if (handSize > gameRules.complexityThresholds.highHandSize)
    complexityMultiplier += 0.3;
  if (handSize > gameRules.complexityThresholds.veryHighHandSize)
    complexityMultiplier += 0.2;

  // Longer delay when penalties are active
  if (gameState.activePenaltyCount && gameState.activePenaltyCount > 0) {
    complexityMultiplier += 0.4;
  }

  // Longer delay for special cards on table
  const currentCard = gameState.currentCard;
  if (
    currentCard &&
    (gameRules.skipCards.includes(currentCard.v) ||
      gameRules.penaltyCards.includes(currentCard.v) ||
      gameRules.cuttingCards.includes(currentCard.v) ||
      gameRules.masterCards.includes(currentCard.v))
  ) {
    complexityMultiplier += 0.2;
  }

  // Longer delay when close to winning
  if (handSize <= gameRules.complexityThresholds.lowHandSize) {
    complexityMultiplier += 0.5;
  }

  // Cap the multiplier to prevent excessively long delays
  complexityMultiplier = Math.min(complexityMultiplier, 2.5);

  const adjustedMin = Math.floor(baseMin * complexityMultiplier);
  const adjustedMax = Math.floor(baseMax * complexityMultiplier);

  return getRandomThinkingDelay(adjustedMin, adjustedMax);
};

// Enhanced AI turn processing with better error handling, rule compliance, and human-like delays
export const processAITurnIfNeeded = async (
  gameState: GameState,
  aiPlayerId: string,
  gameRules: GameRules,
): Promise<void> => {
  try {
    console.log(`Game state for game ${gameState.gameId}:`, {
      currentCard: gameState.currentCard,
      chosenSuit: gameState.chosenSuit,
      activePenaltyCount: gameState.activePenaltyCount,
      aiHandSize: gameState.players[aiPlayerId].hand?.length || 0,
    });

    // Calculate thinking delay based on game context
    const thinkingDelay = getContextualThinkingDelay(
      gameState,
      aiPlayerId,
      gameRules,
    );
    console.log(
      `AI thinking for ${thinkingDelay}ms before making move in game ${gameState.gameId}...`,
    );

    // Add human-like thinking delay
    await new Promise((resolve) => setTimeout(resolve, thinkingDelay));

    // Make AI decision with enhanced logic
    const moveData = await makeAIMove(gameState, gameRules);

    const aiPlayer = Object.values(gameState.players).find((p) =>
      p.id.includes('ai_bot'),
    );

    if (aiPlayer) {
      console.log(
        `AI Hand for game ${gameState.gameId}:`,
        JSON.stringify(aiPlayer.hand, null, 2),
      );
    } else {
      console.log(`No AI player found in game ${gameState.gameId}.`);
    }

    console.log(`AI Decision for game ${gameState.gameId}:`, moveData);

    // Create a mock WebSocket-like object for AI
    const mockAIWebSocket = {
      send: (message: string) => {
        try {
          const parsedMessage = JSON.parse(message);

          // Log AI responses for debugging
          console.log(
            `AI WebSocket Response for game ${gameState.gameId}:`,
            parsedMessage,
          );

          // If it's an error, log it and handle gracefully
          if (parsedMessage.type === 'ERROR') {
            console.error(
              `AI move error in game ${gameState.gameId}:`,
              parsedMessage.message,
            );
            return;
          }

          // Broadcast valid responses to human players
          broadcastToHumanPlayers(gameState.gameId, parsedMessage);
        } catch (error) {
          console.error(
            `Error parsing AI message in game ${gameState.gameId}:`,
            error,
          );
        }
      },
      readyState: 1, // WebSocket.OPEN
    } as any;

    // Process the AI move using the existing handleMove function
    await handleMove({ ws: mockAIWebSocket, data: moveData });

    console.log(`AI move processed successfully for game ${gameState.gameId}`);

    // Check if it's still AI's turn (in case of special cards that give extra turns)
    const continuationDelay = getRandomThinkingDelay(800, 1500);
    setTimeout(() => {
      const updatedGameState = gameStates.get(gameState.gameId);
      if (
        updatedGameState &&
        updatedGameState.players[updatedGameState.currentTurn]?.isAI
      ) {
        processAITurnIfNeeded(
          updatedGameState,
          updatedGameState.currentTurn,
          gameRules,
        );
      }
    }, continuationDelay);
  } catch (error) {
    console.error(
      `Error processing AI turn in game ${gameState.gameId}:`,
      error,
    );

    // Graceful error handling - try to continue the game
    try {
      const fallbackMoveData: MoveData = {
        gameId: gameState.gameId,
        from: gameState.currentTurn,
        to: getNextPlayer(gameState, gameState.currentTurn),
        cards: [{ type: 'DRAW' }],
        activePenaltyCount: gameState.activePenaltyCount || 0,
      };

      const mockErrorWebSocket = {
        send: (message: string) => {
          try {
            const parsedMessage = JSON.parse(message);
            if (parsedMessage.type !== 'ERROR') {
              broadcastToHumanPlayers(gameState.gameId, parsedMessage);
            }
          } catch (e) {
            console.error(
              `Error in fallback AI move in game ${gameState.gameId}:`,
              e,
            );
          }
        },
        readyState: 1,
      } as any;

      await handleMove({ ws: mockErrorWebSocket, data: fallbackMoveData });
    } catch (fallbackError) {
      console.error(
        `Fallback AI move also failed in game ${gameState.gameId}:`,
        fallbackError,
      );
    }
  }
};

export const getAvailableAIUsers = async (): Promise<any[]> => {
  try {
    const aiUsers = await User.find({ isAI: true }).lean();
    return aiUsers;
  } catch (error) {
    console.error('Error fetching AI users:', error);
    return [];
  }
};

export const getRandomAIUser = async (): Promise<any | null> => {
  try {
    const aiUsers = await getAvailableAIUsers();
    if (aiUsers.length === 0) return null;

    const randomIndex = Math.floor(Math.random() * aiUsers.length);
    return aiUsers[randomIndex];
  } catch (error) {
    console.error('Error getting random AI user:', error);
    return null;
  }
};

const convertAIUserToPlayerInfo = (
  dbAIUser: any,
  stake: GameStake,
): PlayerInfo => {
  return {
    uid: dbAIUser.uid,
    username: dbAIUser.username,
    avatar: dbAIUser.avatar || 1,
    balance: dbAIUser.balance || 999999,
    lives: dbAIUser.lives || 999,
    isAI: true,
    hasUsedLife: false,
    stake: {
      amount: stake.amount,
      charge: stake.charge,
      points: stake.points,
    },
  };
};

export const handleAIGameRequest = async ({
  ws,
  data,
}: {
  ws: ExtendedWebSocket;
  data: AIGameRequestData;
}): Promise<void> => {
  console.log(`Processing AI Game Request:`, data);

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

    // Get AI opponent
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
      user: humanPlayerInfo,
      opponent: aiPlayer,
      stake,
      userCanUseLife,
    });

    // Store game state
    playerGameMap.set(humanPlayerInfo.uid, gameState.gameId);
    playerGameMap.set(aiPlayer.uid, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);

    // Define default game rules
    const gameRules: GameRules = {
      skipCards: [8, 11],
      penaltyCards: [2, 3, 50],
      cuttingCards: [7],
      masterCards: [15],
      controlSuits: ['R', 'B'],
      complexityThresholds: {
        highHandSize: 5,
        veryHighHandSize: 8,
        lowHandSize: 3,
      },
      validateMove: (
        gameState,
        playerId,
        cards,
        newSuit,
        activePenaltyCount,
      ) => {
        return validateMove(
          gameState,
          playerId,
          cards,
          newSuit,
          activePenaltyCount,
        );
      },
      getNextAction: (params) => {
        return getNextAction(params);
      },
    };

    // Send response to human player
    ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_ACCEPTED,
        data: { gameState },
      }),
    );

    console.log(`AI game created: ${gameState.gameId} vs ${aiPlayer.username}`);

    // If AI goes first, process its turn
    if (gameState.players[gameState.currentTurn]?.isAI) {
      const initialDelay = getRandomThinkingDelay(1500, 3000);
      console.log(
        `AI will start thinking in ${initialDelay}ms for game ${gameState.gameId}...`,
      );
      setTimeout(
        () =>
          processAITurnIfNeeded(gameState, gameState.currentTurn, gameRules),
        initialDelay,
      );
    }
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

export const hasAIPlayer = (gameState: GameState): boolean => {
  return Object.values(gameState.players).some((player) => player.isAI);
};

export const getAIPlayer = (gameState: GameState): string | null => {
  const aiPlayerId = Object.keys(gameState.players).find(
    (playerId) => gameState.players[playerId].isAI,
  );
  return aiPlayerId || null;
};

// Enhanced move handler wrapper with human-like AI response delays
export const handleMoveWithAI = async ({
  ws,
  data,
}: {
  ws: ExtendedWebSocket;
  data: MoveData;
}): Promise<void> => {
  console.log(`Move data received for game ${data.gameId}:`, data);

  const gameState = gameStates.get(data.gameId);
  if (
    !gameState ||
    gameState.status === 'GAME_OVER' ||
    gameState.currentTurn.match('ai_bot')
  )
    return;

  if (data.activePenaltyCount) {
    gameState.activePenaltyCount = data.activePenaltyCount;
  }

  console.log(`GAMESTATE ==========:`, gameState);

  // Define default game rules
  const gameRules: GameRules = {
    skipCards: [8, 11],
    penaltyCards: [2, 3, 50],
    cuttingCards: [7],
    masterCards: [15],
    controlSuits: ['R', 'B'],
    complexityThresholds: {
      highHandSize: 5,
      veryHighHandSize: 8,
      lowHandSize: 3,
    },
    validateMove: (gameState, playerId, cards, newSuit, activePenaltyCount) => {
      return validateMove(
        gameState,
        playerId,
        cards,
        newSuit,
        activePenaltyCount,
      );
    },
    getNextAction: (params) => {
      return getNextAction(params);
    },
  };

  // Handle human player's move normally
  if (data.to.match('ai_bot')) {
    await handleMove({ ws, data });

    // After human move, check if it's AI's turn
    const responseDelay = getRandomThinkingDelay(300, 800);
    setTimeout(() => {
      const aiPlayerId = Object.keys(gameState.players).find((id) =>
        gameState.players[id].uid.match('ai_bot'),
      );

      if (aiPlayerId) {
        gameState.currentTurn = aiPlayerId;
        processAITurnIfNeeded(gameState, aiPlayerId, gameRules);
      }
    }, responseDelay);
  } else {
    // Direct AI turn processing
    console.log(
      `Direct AI turn processing requested for game ${gameState.gameId}`,
    );
    await processAITurnIfNeeded(gameState, data.to, gameRules);
  }
};
