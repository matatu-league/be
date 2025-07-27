// Enhanced AI game handler with better rule compliance
import { WebSocketMessageType } from '../../types/messageTypes';
import { gameStates, clients, playerGameMap } from '../state';
import { makeAIMove, getNextPlayer, AI_CONFIGS } from './aiPlayer';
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

interface AIGameRequestData {
  playerId?: string;
  from?: string;
  user: PlayerInfo;
  difficulty?: string;
  stake?: GameStake;
  isBattle?: boolean;
  aiUserId?: string;
}

// Enhanced AI turn processing with better error handling and rule compliance
export const processAITurnIfNeeded = async (
  gameState: GameState,
  aiPlayerId: string,
): Promise<void> => {
  // const gameState = gameStates.get(gameId);
  // if (!gameState || gameState.status !== 'ACTIVE') {
  //   console.log(`Game ${gameId} not active or not found`);
  //   return;
  // }

  // const currentPlayer = gameState.players[gameState.currentTurn];
  // if (!currentPlayer?.isAI) {
  //   console.log(`Current player in game ${gameId} is not AI`);
  //   return;
  // }

  try {
    // console.log(
    //   `Processing AI turn for game ${gameId}, player: ${gameState.currentTurn}`,
    // );
    console.log(`Game state:`, {
      currentCard: gameState.currentCard,
      chosenSuit: gameState.chosenSuit,
      activePenaltyCount: gameState.activePenaltyCount,
      aiHandSize: gameState.players[aiPlayerId].hand?.length || 0,
    });

    // Make AI decision with enhanced logic
    const moveData = await makeAIMove(gameState!);

    console.log(`AI Decision:`, moveData);

    // Validate AI decision before processing
    // if (!validateAIDecision(aiDecision, gameState, gameState.currentTurn)) {
    //   console.error('Invalid AI decision, forcing draw');
    //   aiDecision.action = 'DRAW';
    //   aiDecision.drawCount = Math.max(1, gameState.activePenaltyCount || 1);
    //   aiDecision.cards = [];
    //   delete aiDecision.newSuit;
    // }

    // Create move data that matches what human players send

    // Create a mock WebSocket-like object for AI
    const mockAIWebSocket = {
      send: (message: string) => {
        try {
          const parsedMessage = JSON.parse(message);

          // Log AI responses for debugging
          console.log(`AI WebSocket Response:`, parsedMessage);

          // If it's an error, log it and handle gracefully
          if (parsedMessage.type === 'ERROR') {
            console.error('AI move error:', parsedMessage.message);
            // Could implement retry logic here
            return;
          }

          // Broadcast valid responses to human players
          broadcastToHumanPlayers(gameState.gameId, parsedMessage);
        } catch (error) {
          console.error('Error parsing AI message:', error);
        }
      },
      readyState: 1, // WebSocket.OPEN
    } as any;

    console.log('=======ai========', moveData);

    // Process the AI move using the existing handleMove function
    await handleMove({ ws: mockAIWebSocket, data: moveData });

    console.log(`AI move processed successfully for game ${gameState.gameId}`);

    // Check if it's still AI's turn (in case of special cards that give extra turns)
    // Add a delay to prevent rapid succession and allow for game state updates
    setTimeout(() => {
      const updatedGameState = gameStates.get(gameState.gameId);
      if (
        updatedGameState &&
        updatedGameState.players[updatedGameState.currentTurn]?.isAI
      ) {
        processAITurnIfNeeded(gameState);
      }
    }, 1200);
  } catch (error) {
    console.error('Error processing AI turn:', error);

    // Graceful error handling - try to continue the game
    try {
      const fallbackMoveData: MoveData = {
        gameId,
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
              broadcastToHumanPlayers(gameId, parsedMessage);
            }
          } catch (e) {
            console.error('Error in fallback AI move:', e);
          }
        },
        readyState: 1,
      } as any;

      await handleMove({ ws: mockErrorWebSocket, data: fallbackMoveData });
    } catch (fallbackError) {
      console.error('Fallback AI move also failed:', fallbackError);
    }
  }
};

// Validate AI decisions to ensure they follow game rules
const validateAIDecision = (
  decision: any,
  gameState: GameState,
  playerId: string,
): boolean => {
  const player = gameState.players[playerId];
  if (!player) return false;

  if (decision.action === 'DRAW') {
    return typeof decision.drawCount === 'number' && decision.drawCount > 0;
  }

  if (decision.action === 'PLAY') {
    if (
      !decision.cards ||
      !Array.isArray(decision.cards) ||
      decision.cards.length === 0
    ) {
      return false;
    }

    // Check if AI actually has the cards it wants to play
    const aiHand = player.hand || [];
    return decision.cards.every((playCard: any) =>
      aiHand.some(
        (handCard: any) =>
          handCard.v === playCard.v && handCard.s === playCard.s,
      ),
    );
  }

  return false;
};

const broadcastToHumanPlayers = (gameId: string, message: any): void => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  Object.keys(gameState.players).forEach((playerId) => {
    const player = gameState.players[playerId];
    if (!player.isAI) {
      const client = clients.get(playerId);
      if (client?.ws?.readyState === 1) {
        try {
          client.ws.send(JSON.stringify(message));
        } catch (error) {
          console.error(`Error sending message to player ${playerId}:`, error);
        }
      }
    }
  });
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
  console.log('Processing AI Game Request:', data);

  const humanPlayerId = data.playerId || data.from || data.user?.uid;
  if (!humanPlayerId) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Player ID required',
      }),
    );
    return;
  }

  if (playerGameMap.has(humanPlayerId)) {
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'Already in a game',
      }),
    );
    return;
  }

  const stake: GameStake = data.stake || { amount: 0, charge: 0, points: 0 };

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
      const isLifeValid = amount === 200;
      const userCanUseLife = isLifeValid && dbUser.lives > 0;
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
    const dbAIUser = await getRandomAIUser();
    if (!dbAIUser) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'No AI users available',
        }),
      );
      return;
    }

    const aiPlayer = convertAIUserToPlayerInfo(dbAIUser, stake);

    const humanPlayerInfo: PlayerInfo = {
      uid: dbUser.uid,
      username: dbUser.username,
      avatar: dbUser.avatar || 1,
      balance: dbUser.balance,
      lives: dbUser.lives,
      isAI: false,
      hasUsedLife: false,
      stake: stake,
    };

    // Initialize game
    const { gameState } = await initializeDeck({
      user: humanPlayerInfo,
      opponent: aiPlayer,
    });

    // Store game state and mappings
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
    console.log(
      `Starting player: ${gameState.currentTurn} (AI: ${
        gameState.players[gameState.currentTurn]?.isAI
      })`,
    );

    // If AI goes first, process its turn after a delay
    if (gameState.players[gameState.currentTurn]?.isAI) {
      setTimeout(() => processAITurnIfNeeded(gameState.gameId), 2000);
    }
  } catch (error) {
    console.error('Error creating AI game:', error);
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

// Enhanced move handler wrapper
export const handleMoveWithAI = async ({
  ws,
  data,
}: {
  ws: ExtendedWebSocket;
  data: MoveData;
}): Promise<void> => {
  console.log(`Move data received:`, data);

  const gameState = gameStates.get(data.gameId);

  if (!gameState) return;

  // Handle human player's move normally
  if (data.to.match('ai_bot')) {
    console.log('====XXX=====gameState.currentTurn', gameState.currentTurn);

    await handleMove({ ws, data });

    // After human move, check if it's AI's turn
    setTimeout(() => {
      const aiPlayerId = Object.keys(gameState.players).find((id) =>
        gameState.players[id].uid.match('ai_bot'),
      );

      console.log('=========gameState.currentTurn', gameState.currentTurn);

      // Switch to AI if AI is the next player
      if (aiPlayerId) {
        gameState.currentTurn = aiPlayerId;
        processAITurnIfNeeded(gameState, aiPlayerId);
      }
    }, 500);
  } else {
    // Direct AI turn processing (e.g., forced move from server/game master)
    console.log(`Direct AI turn processing requested`);
    await processAITurnIfNeeded(gameState, data.to);
  }
};
