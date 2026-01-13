// AI Player - Execution Layer
// Handles HOW to execute decisions from the strategy brain for WHOT
// @ts-nocheck
import { NextActionType } from '@whot/rules/rules';
import { ActionCard, AIMove, Card, GameState } from '../types';
import {
  makeStrategicDecision,
  canPlayCard,
  selectOptimalSuit,
  findBestPlayableCard,
  isWhotCard,
  isSkipCard,
  isPenaltyCard,
  AI_CONFIG,
  StrategyDecision
} from './ai-strategy-brain';

// ===== CENTRALIZED DRAW/PLAY SYSTEM =====

interface DrawPlayContext {
  gameState: GameState;
  playerId: string;
  currentHand: Card[];
  actions: ActionCard[];
}

interface DrawResult {
  success: boolean;
  drawnCard?: Card;
  updatedDeck: Card[];
  updatedHand: Card[];
  actions: ActionCard[];
}

interface PlayResult {
  success: boolean;
  updatedGameState: GameState;
  updatedHand: Card[];
  actions: ActionCard[];
  actionResult?: any;
  requiresSuitChoice?: boolean;
  continueTurn?: boolean;
}

/**
 * Helper: Draw a card from the deck state
 */
const drawCard = (context: DrawPlayContext): DrawResult => {
  const { gameState, currentHand, actions } = context;

  if (gameState.deck.length === 0) {
    return {
      success: false,
      updatedDeck: gameState.deck,
      updatedHand: currentHand,
      actions: [...actions],
    };
  }

  // Draw from TOP of deck (end of array)
  const drawnCard = gameState.deck[gameState.deck.length - 1];
  const updatedDeck = gameState.deck.slice(0, -1);
  const updatedHand = [...currentHand, drawnCard];
  const updatedActions = [
    ...actions,
    { type: 'DRAW', v: drawnCard.v, s: drawnCard.s },
  ];

  return {
    success: true,
    drawnCard,
    updatedDeck,
    updatedHand,
    actions: updatedActions,
  };
};

/**
 * Helper: Play a card and update context
 */
const playCard = (card: Card, context: DrawPlayContext): PlayResult => {
  const { gameState, playerId, currentHand, actions } = context;

  const { canPlay, result } = canPlayCard(card, gameState);

  if (!canPlay) {
    return {
      success: false,
      updatedGameState: gameState,
      updatedHand: currentHand,
      actions: [...actions],
    };
  }

  const updatedHand = currentHand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  const updatedActions = [...actions, { type: 'PLAY', v: card.v, s: card.s }];

  // Whot Logic: 20 always requires suit choice
  const requiresSuitChoice = result.type === NextActionType.CHOOSE_SUIT;

  // Simulate State Update
  const updatedGameState = {
    ...gameState,
    currentCard: card,
    chosenSuit: requiresSuitChoice
      ? selectOptimalSuit(gameState, playerId)
      : gameState.chosenSuit,
    // If transferring penalty, update count.
    activePenaltyCount: result.nextPlayerPenaltyCount || 0,
  };

  // In Whot, 1 and 8 are "Play Again" (SKIP_TURN for opponent)
  const continueTurn =
    result.type === NextActionType.SKIP_TURN &&
    updatedHand.length > 0;

  return {
    success: true,
    updatedGameState,
    updatedHand,
    actions: updatedActions,
    actionResult: result,
    requiresSuitChoice,
    continueTurn,
  };
};

/**
 * Helper: Draw and immediately attempt to play the drawn card
 */
const drawAndTryPlay = (
  context: DrawPlayContext,
): {
  success: boolean;
  updatedContext: DrawPlayContext;
  continueTurn: boolean;
} => {
  const drawResult = drawCard(context);

  if (!drawResult.success || !drawResult.drawnCard) {
    return {
      success: false,
      updatedContext: context,
      continueTurn: false,
    };
  }

  const updatedContext: DrawPlayContext = {
    ...context,
    gameState: { ...context.gameState, deck: drawResult.updatedDeck },
    currentHand: drawResult.updatedHand,
    actions: drawResult.actions,
  };

  // Check if drawn card is playable
  const playResult = playCard(drawResult.drawnCard, updatedContext);

  if (playResult.success) {
    return {
      success: true,
      updatedContext: {
        ...updatedContext,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      },
      continueTurn: playResult.continueTurn || false,
    };
  }

  return {
    success: true,
    updatedContext,
    continueTurn: false,
  };
};

/**
 * Execute a sequence of Drawing and Playing (e.g. Draw until play)
 */
const executeDrawAndPlaySequence = (
  gameState: GameState,
  playerId: string,
  maxDraws: number = 20,
): ActionCard[] => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...gameState.players[playerId].hand],
    actions: [],
  };

  let continueTurn = true;
  let drawCount = 0;

  while (
    continueTurn &&
    drawCount < maxDraws &&
    context.gameState.deck.length > 0
  ) {
    continueTurn = false;

    // Use brain to find best card in current (potentially updated) hand
    const playableCard = findBestPlayableCard(
      context.currentHand,
      context.gameState,
      playerId,
    );

    if (playableCard) {
      const playResult = playCard(playableCard, context);

      if (playResult.success) {
        context = {
          ...context,
          gameState: playResult.updatedGameState,
          currentHand: playResult.updatedHand,
          actions: playResult.actions,
        };
        // If we played a skip card, loop again
        continueTurn = playResult.continueTurn || false;
      }
    } else {
      // Draw and try to play
      const drawPlayResult = drawAndTryPlay(context);
      drawCount++;

      if (drawPlayResult.success) {
        context = drawPlayResult.updatedContext;
        continueTurn = drawPlayResult.continueTurn;
      } else {
        // Just drawn, couldn't play. Stop.
        break;
      }
    }
  }

  return context.actions;
};

// ===== STRATEGY EXECUTION =====

/**
 * Strategy: DEFEND (Penalty Active)
 */
const executePenaltyStrategy = (
  gameState: GameState,
  playerId: string,
  decision: StrategyDecision,
): AIMove => {
  const hand = gameState.players[playerId].hand;
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  // 1. Try to play the defense card identified by brain
  if (decision.cardToPlay) {
    const playResult = playCard(decision.cardToPlay, context);

    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      };

      let newSuit: string | undefined;
      if (playResult.requiresSuitChoice) {
        newSuit = selectOptimalSuit(gameState, playerId);
      }

      // Check if this was a skip card (unlikely for penalty, but robust check)
      if (playResult.continueTurn) {
         const followUp = executeDrawAndPlaySequence(context.gameState, playerId, 1);
         context.actions.push(...followUp);
      }

      return {
        cards: context.actions,
        newSuit,
        reasoning: decision.reasoning || "Defending penalty",
        confidence: 0.95,
        expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
      };
    }
  }

  // 2. Fallback: Draw the penalty
  // The server handles the quantity based on activePenaltyCount.
  const drawActions = [{ type: 'DRAW', v: 0, s: '', count: 1 }];

  return {
    cards: drawActions,
    reasoning: "Drawing penalty cards",
    confidence: 1.0,
    expectedOutcome: NextActionType.END_TURN
  };
};

/**
 * Strategy: WIN / ATTACK / CLEAR (Regular Play)
 */
const executeRegularStrategy = (
  gameState: GameState,
  playerId: string,
  decision: StrategyDecision,
): AIMove => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...gameState.players[playerId].hand],
    actions: [],
  };

  if (decision.cardToPlay) {
    const playResult = playCard(decision.cardToPlay, context);

    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      };

      let newSuit: string | undefined;
      if (playResult.requiresSuitChoice) {
        newSuit = selectOptimalSuit(gameState, playerId);
      }

      // Handle "Play Again" card chains (1 & 8)
      if (playResult.continueTurn) {
         // Recursive play: Use general logic to find next best move
         const followUpActions = executeDrawAndPlaySequence(
             context.gameState, 
             playerId, 
             5 // Limit chain to avoid infinite loops
         );
         
         // Merge actions
         context.actions.push(...followUpActions);
         
         // If follow-up ended in a Whot card, update suit choice
         const lastPlay = context.actions.filter(a => a.type === 'PLAY').pop();
         if (lastPlay && lastPlay.v === 20) {
             newSuit = selectOptimalSuit(gameState, playerId);
         }
      }

      return {
        cards: context.actions,
        newSuit,
        reasoning: decision.reasoning || "Execute best play",
        confidence: 0.8,
        expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
      };
    }
  }

  // Fallback: Draw
  return executeDrawStrategy(gameState, playerId);
};

/**
 * Strategy: DRAW (No plays available)
 */
const executeDrawStrategy = (
  gameState: GameState,
  playerId: string
): AIMove => {
  // Use the draw-and-try-play logic
  const actions = executeDrawAndPlaySequence(gameState, playerId, 1);
  
  // If we played a Whot 20 after drawing
  let newSuit: string | undefined;
  const lastPlay = actions.filter(a => a.type === 'PLAY').pop();
  if (lastPlay && lastPlay.v === 20) {
      newSuit = selectOptimalSuit(gameState, playerId);
  }

  return {
    cards: actions.length > 0 ? actions : [{ type: 'DRAW', v: 0, s: '', count: 1 }],
    newSuit,
    reasoning: "No playable cards, drawing...",
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN
  };
};

// ===== MAIN AI DECISION ORCHESTRATOR =====

const makeAIDecision = (gameState: GameState, playerId: string): AIMove => {
  // 1. Get high-level strategy from Brain
  const decision = makeStrategicDecision(gameState, playerId);

  // 2. Route to appropriate execution logic
  switch (decision.strategy) {
    case 'DEFEND':
      return executePenaltyStrategy(gameState, playerId, decision);

    case 'DRAW':
      return executeDrawStrategy(gameState, playerId);

    case 'WIN':
    case 'ATTACK':
    case 'CLEAR':
    default:
      // All these involve playing a specific card (skip, whot, regular)
      return executeRegularStrategy(gameState, playerId, decision);
  }
};

// ===== MOVE DATA CREATION =====

const createMoveData = (
  gameState: GameState,
  aiMove: AIMove,
  playerId: string,
): any => {
  const opponentId =
    Object.keys(gameState.players).find((id) => id !== playerId) || 'opponent';

  // Estimate new penalty count based on AI move
  let newPenaltyCount = gameState.activePenaltyCount || 0;
  
  // If AI drew cards, penalty is likely cleared
  const hasDraw = aiMove.cards.some(c => c.type === 'DRAW');
  if (hasDraw && newPenaltyCount > 0) newPenaltyCount = 0;

  // If AI played a penalty, update count (logic simplified, server re-validates)
  // We don't need perfect accuracy here as backend re-runs rules.

  return {
    gameId: gameState.gameId,
    from: playerId,
    to: opponentId,
    cards: aiMove.cards,
    newSuit: aiMove.newSuit,
    activePenaltyCount: newPenaltyCount,
  };
};

// ===== PUBLIC API =====

export const handleAIMove = async (gameState: GameState): Promise<any> => {
  const aiPlayerId = gameState.currentTurn;
  const aiMove = makeAIDecision(gameState, aiPlayerId);
  return createMoveData(gameState, aiMove, aiPlayerId);
};
