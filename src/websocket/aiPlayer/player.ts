// Complete Enhanced Matatu AI Implementation with Centralized Draw/Play System
// Integrates all improvements with reusable drawing and playing helpers

import { getNextAction, NextActionType } from '../../../rules/rules';
import { ActionCardType, ActionCard, AIMove, Card, GameState } from '../types';

const PENALTY_VALUES = [2, 3, 50];
const JOKER_SUITS = ['R', 'B'];
const SKIP_VALUES = [8, 11];
const ACE_VALUE = 15;
const NORMAL_CARD_VALUES = [3, 4, 5, 6, 7, 9, 10, 12, 13];

// AI Configuration
const AI_CONFIG = {
  errorRate: 0.01,
  bluffFrequency: 0.35,
  lookaheadDepth: 5,
  riskTolerance: 0.9,
};

// Enhanced scoring weights
const SCORING_WEIGHTS = {
  handReduction: 10,
  comboSetup: 15,
  opponentDisruption: 25,
  finishingPotential: 30,
  valueReduction: 8,
  skipChainPotential: 20,
  aceControlValue: 18,
  penaltyNeutralization: 35,
  actionTypeBonus: {
    [NextActionType.CHOOSE_SUIT]: 15,
    [NextActionType.TRANSFER_PENALTY]: 30,
    [NextActionType.REDUCE_PENALTY]: 20,
    [NextActionType.SKIP_TURN]: 25,
    [NextActionType.END_TURN]: 5,
    [NextActionType.INVALID_MOVE]: -100,
  },
};

// Utility functions
const isJoker = (card: Card): boolean => JOKER_SUITS.includes(card.s);
const isPenaltyCard = (card: Card): boolean =>
  PENALTY_VALUES.includes(card.v) || isJoker(card);
const isSkipCard = (card: Card): boolean => SKIP_VALUES.includes(card.v);
const isAce = (card: Card): boolean => card.v === ACE_VALUE;
const isAceOfSpades = (card: Card): boolean =>
  card.v === ACE_VALUE && card.s === 'S';
const isNormalCard = (card: Card): boolean =>
  NORMAL_CARD_VALUES.includes(card.v);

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
 * Centralized card drawing helper
 */
const drawCard = (context: DrawPlayContext): DrawResult => {
  const { gameState, currentHand, actions } = context;
  
  if (gameState.deck.length === 0) {
    return {
      success: false,
      updatedDeck: gameState.deck,
      updatedHand: currentHand,
      actions: [...actions]
    };
  }

  // Always draw from deck[0] and simulate removing it
  const drawnCard = gameState.deck[0];
  const updatedDeck = gameState.deck.slice(1);
  const updatedHand = [...currentHand, drawnCard];
  const updatedActions = [...actions, { type: 'DRAW', v: drawnCard.v, s: drawnCard.s }];

  return {
    success: true,
    drawnCard,
    updatedDeck,
    updatedHand,
    actions: updatedActions
  };
};

/**
 * Centralized card playing helper
 */
const playCard = (card: Card, context: DrawPlayContext): PlayResult => {
  const { gameState, playerId, currentHand, actions } = context;
  
  const { canPlay, result } = canPlayCard(card, gameState);
  
  if (!canPlay) {
    return {
      success: false,
      updatedGameState: gameState,
      updatedHand: currentHand,
      actions: [...actions]
    };
  }

  // Remove card from hand
  const updatedHand = currentHand.filter(
    (c) => !(c.v === card.v && c.s === card.s)
  );
  
  // Add play action
  const updatedActions = [...actions, { type: 'PLAY', v: card.v, s: card.s }];
  
  // Update game state
  const updatedGameState = {
    ...gameState,
    currentCard: card,
    chosenSuit: result.type === NextActionType.CHOOSE_SUIT ? 
      selectOptimalSuit(gameState, playerId) : gameState.chosenSuit
  };

  // Update penalty count if applicable
  if (result.nextPlayerPenaltyCount !== undefined) {
    updatedGameState.activePenaltyCount = result.nextPlayerPenaltyCount;
  }

  // Determine if turn continues
  const continueTurn = result.type === NextActionType.SKIP_TURN && 
                      updatedGameState.activePenaltyCount === 0;

  return {
    success: true,
    updatedGameState,
    updatedHand,
    actions: updatedActions,
    actionResult: result,
    requiresSuitChoice: result.type === NextActionType.CHOOSE_SUIT,
    continueTurn
  };
};

/**
 * Draw cards for penalty situations
 */
const drawPenaltyCards = (context: DrawPlayContext, penaltyCount: number): DrawResult => {
  let currentContext = { ...context };
  let totalActions = [...context.actions];
  let finalHand = [...context.currentHand];
  let finalDeck = [...context.gameState.deck];

  for (let i = 0; i < penaltyCount && finalDeck.length > 0; i++) {
    const drawResult = drawCard({
      ...currentContext,
      gameState: { ...currentContext.gameState, deck: finalDeck },
      currentHand: finalHand,
      actions: []
    });

    if (!drawResult.success) break;

    totalActions.push(...drawResult.actions);
    finalHand = drawResult.updatedHand;
    finalDeck = drawResult.updatedDeck;
  }

  return {
    success: totalActions.length > context.actions.length,
    updatedDeck: finalDeck,
    updatedHand: finalHand,
    actions: totalActions
  };
};

/**
 * Try to draw and immediately play a card
 */
const drawAndTryPlay = (context: DrawPlayContext): {
  success: boolean;
  updatedContext: DrawPlayContext;
  continueTurn: boolean;
} => {
  const drawResult = drawCard(context);
  
  if (!drawResult.success || !drawResult.drawnCard) {
    return {
      success: false,
      updatedContext: context,
      continueTurn: false
    };
  }

  const updatedContext: DrawPlayContext = {
    ...context,
    gameState: { ...context.gameState, deck: drawResult.updatedDeck },
    currentHand: drawResult.updatedHand,
    actions: drawResult.actions
  };

  // Try to play the drawn card immediately
  const playResult = playCard(drawResult.drawnCard, updatedContext);
  
  if (playResult.success) {
    return {
      success: true,
      updatedContext: {
        ...updatedContext,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions
      },
      continueTurn: playResult.continueTurn || false
    };
  }

  // Card couldn't be played, but drawing succeeded
  return {
    success: true,
    updatedContext,
    continueTurn: false
  };
};

/**
 * Enhanced drawing logic using centralized helpers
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
    actions: []
  };

  let continueTurn = true;
  let drawCount = 0;

  while (continueTurn && drawCount < maxDraws && context.gameState.deck.length > 0) {
    continueTurn = false;

    // Try to play from current hand first
    const playableCard = findBestPlayableCard(
      context.currentHand,
      context.gameState,
      playerId
    );

    if (playableCard) {
      const playResult = playCard(playableCard, context);
      
      if (playResult.success) {
        context = {
          ...context,
          gameState: playResult.updatedGameState,
          currentHand: playResult.updatedHand,
          actions: playResult.actions
        };

        continueTurn = playResult.continueTurn || false;
      }
    } else {
      // No playable cards - draw and try to play
      const drawPlayResult = drawAndTryPlay(context);
      drawCount++;
      
      if (drawPlayResult.success) {
        context = drawPlayResult.updatedContext;
        continueTurn = drawPlayResult.continueTurn;
      } else {
        break;
      }
    }
  }

  return context.actions;
};

// ===== ENHANCED SKIP CHAIN ANALYSIS =====

interface SkipChainSequence {
  cards: Card[];
  totalSkips: number;
  finalState: {
    currentCard: Card;
    chosenSuit?: string;
  };
  canContinue: boolean;
  followUpOptions: Card[];
  reasoning: string;
}

/**
 * Analyzes and builds actual skip card chains using centralized play system
 */
const analyzeSkipChainWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string
): {
  maxChain: SkipChainSequence | null;
  allPossibleChains: SkipChainSequence[];
  recommendation: 'PLAY_CHAIN' | 'SAVE_FOR_LATER' | 'NO_CHAIN_POSSIBLE';
} => {
  const skipCards = hand.filter(card => isSkipCard(card));
  
  if (skipCards.length === 0) {
    return {
      maxChain: null,
      allPossibleChains: [],
      recommendation: 'NO_CHAIN_POSSIBLE'
    };
  }

  const allPossibleChains: SkipChainSequence[] = [];

  // Try building chains starting with each skip card
  for (const startCard of skipCards) {
    const chain = buildSkipChainFromCard(startCard, hand, gameState, playerId);
    if (chain && chain.cards.length > 0) {
      allPossibleChains.push(chain);
    }
  }

  // Find the longest/best chain
  const maxChain = allPossibleChains.reduce((best, current) => {
    if (!best) return current;
    
    if (current.cards.length > best.cards.length) return current;
    if (current.cards.length < best.cards.length) return best;
    
    return current.followUpOptions.length > best.followUpOptions.length ? current : best;
  }, null as SkipChainSequence | null);

  // Determine recommendation
  let recommendation: 'PLAY_CHAIN' | 'SAVE_FOR_LATER' | 'NO_CHAIN_POSSIBLE';
  
  if (!maxChain) {
    recommendation = 'NO_CHAIN_POSSIBLE';
  } else {
    const opponents = Object.values(gameState.players).filter(
      p => p !== gameState.players[playerId]
    );
    const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));
    const isLateGame = minOpponentCards <= 3 || hand.length <= 5;
    
    if (maxChain.cards.length >= 2 || (isLateGame && minOpponentCards <= 2)) {
      recommendation = 'PLAY_CHAIN';
    } else {
      recommendation = 'SAVE_FOR_LATER';
    }
  }

  return {
    maxChain,
    allPossibleChains: allPossibleChains.sort((a, b) => b.cards.length - a.cards.length),
    recommendation
  };
};

/**
 * Builds a skip chain using centralized play system
 */
const buildSkipChainFromCard = (
  startCard: Card,
  hand: Card[],
  gameState: GameState,
  playerId: string
): SkipChainSequence | null => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: []
  };

  // Try to play the starting card
  const startResult = playCard(startCard, context);
  
  if (!startResult.success || startResult.actionResult?.type !== NextActionType.SKIP_TURN) {
    return null;
  }

  const chainCards: Card[] = [startCard];
  context = {
    ...context,
    gameState: startResult.updatedGameState,
    currentHand: startResult.updatedHand,
    actions: [] // Don't accumulate actions here, just track the chain
  };

  // Recursively try to add more skip cards to the chain
  let canContinueChain = true;
  
  while (canContinueChain && context.currentHand.length > 0) {
    const nextSkipCard = findNextChainableSkip(context.currentHand, context.gameState);
    
    if (nextSkipCard) {
      const playResult = playCard(nextSkipCard, context);
      
      if (playResult.success && playResult.actionResult?.type === NextActionType.SKIP_TURN) {
        chainCards.push(nextSkipCard);
        context = {
          ...context,
          gameState: playResult.updatedGameState,
          currentHand: playResult.updatedHand
        };
      } else {
        canContinueChain = false;
      }
    } else {
      canContinueChain = false;
    }
  }

  // Find follow-up options after the chain
  const followUpOptions = context.currentHand.filter(card => {
    const { canPlay } = canPlayCard(card, context.gameState);
    return canPlay;
  });

  const reasoning = generateChainReasoning(chainCards, followUpOptions, gameState, playerId);

  return {
    cards: chainCards,
    totalSkips: chainCards.length,
    finalState: {
      currentCard: context.gameState.currentCard,
      chosenSuit: context.gameState.chosenSuit
    },
    canContinue: followUpOptions.length > 0,
    followUpOptions,
    reasoning
  };
};

/**
 * Enhanced skip chain planning using centralized system
 */
const planEnhancedSkipChain = (
  gameState: GameState,
  playerId: string
): {
  shouldExecute: boolean;
  actions: ActionCard[];
  reasoning: string;
  expectedOutcome: NextActionType;
} | null => {
  const hand = gameState.players[playerId].hand;
  const { maxChain, recommendation } = analyzeSkipChainWithGuidance(hand, gameState, playerId);

  if (!maxChain || recommendation === 'NO_CHAIN_POSSIBLE') {
    return null;
  }

  const opponents = Object.values(gameState.players).filter(
    p => p !== gameState.players[playerId]
  );
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));
  const isHighPressure = minOpponentCards <= 2;

  const shouldExecute = recommendation === 'PLAY_CHAIN' || 
                       (isHighPressure && maxChain.cards.length >= 2);

  if (!shouldExecute) {
    return null;
  }

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: []
  };

  // Execute the chain using centralized system
  for (const card of maxChain.cards) {
    const playResult = playCard(card, context);
    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions
      };
    }
  }

  // Handle follow-up after the chain
  if (maxChain.followUpOptions.length > 0) {
    const normalFollowUps = maxChain.followUpOptions.filter(card => isNormalCard(card));
    const followUpCard = normalFollowUps.length > 0 ? normalFollowUps[0] : maxChain.followUpOptions[0];
    
    const followUpResult = playCard(followUpCard, context);
    if (followUpResult.success) {
      context.actions = followUpResult.actions;
    }
  } else {
    // Must draw after the chain
    const drawResult = drawCard(context);
    if (drawResult.success) {
      context.actions = drawResult.actions;
    }
  }

  return {
    shouldExecute: true,
    actions: context.actions,
    reasoning: `Enhanced skip chain: ${maxChain.reasoning}`,
    expectedOutcome: NextActionType.SKIP_TURN
  };
};

// ===== CORE AI LOGIC (Updated to use centralized system) =====

// Core validation using rules file
const canPlayCard = (
  card: Card,
  gameState: GameState,
): { canPlay: boolean; result: any } => {
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: card,
    selectedSuit: gameState.chosenSuit,
    isPenaltyActive: gameState.activePenaltyCount > 0,
    currentPenaltyCount: gameState.activePenaltyCount,
    nextPlayerPenaltyCount: 0,
  });

  return {
    canPlay: result.valid && result.type !== NextActionType.INVALID_MOVE,
    result,
  };
};

// Enhanced card evaluation (unchanged)
const evaluateCard = (
  card: Card,
  gameState: GameState,
  playerId: string,
): number => {
  const { canPlay, result } = canPlayCard(card, gameState);

  if (!canPlay) return -1000;

  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  let score = SCORING_WEIGHTS.handReduction;

  if (isNormalCard(card)) {
    score += 100;
    const normalCardBonus = (card.v / 13) * 150;
    score += normalCardBonus;

    if (card.v >= 10) {
      score += 75;
    }

    if (phase === 'EARLY' || phase === 'MID') {
      score += 50;
      if (card.v >= 10) {
        score += 50;
      }
    }
  } else {
    score -= 50;

    if (isAce(card)) {
      if (isAceOfSpades(card) && gameState.activePenaltyCount > 0) {
        score += SCORING_WEIGHTS.aceControlValue;
      } else if (phase === 'LATE' || aiHand.length <= 3) {
        score += SCORING_WEIGHTS.aceControlValue * 0.5;
      }
    }

    if (isPenaltyCard(card) && !isAce(card)) {
      if (gameState.activePenaltyCount > 0) {
        score += SCORING_WEIGHTS.penaltyNeutralization;
      }
    }

    if (isSkipCard(card)) {
      if (minOpponentCards <= 3 || phase === 'LATE') {
        score += SCORING_WEIGHTS.skipChainPotential;
      }
    }
  }

  const actionBonus = SCORING_WEIGHTS.actionTypeBonus[result.type] || 0;
  if (isNormalCard(card)) {
    score += actionBonus;
  } else {
    score += actionBonus * 0.5;
  }

  if (!isNormalCard(card)) {
    if (result.type === NextActionType.TRANSFER_PENALTY) {
      score += (result.penaltyCards || 0) * 5;
    }

    if (result.type === NextActionType.REDUCE_PENALTY) {
      score += (result.drawCards || 0) * 3;
    }

    if (result.type === NextActionType.SKIP_TURN) {
      score += minOpponentCards <= 2
        ? SCORING_WEIGHTS.opponentDisruption * 2
        : SCORING_WEIGHTS.skipChainPotential;
    }
  }

  if (aiHand.length === 1) {
    score += SCORING_WEIGHTS.finishingPotential * 2;
  }

  if (isNormalCard(card)) {
    if (phase === 'EARLY') {
      score += SCORING_WEIGHTS.handReduction * 1.5;
      if (card.v >= 10) {
        score += 100;
      }
    } else if (phase === 'LATE') {
      score += SCORING_WEIGHTS.finishingPotential;
      if (card.v >= 10) {
        score += 50;
      }
    }
  }

  return score;
};

// Find best playable card (unchanged)
const findBestPlayableCard = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): Card | null => {
  const playableCards = hand.filter((card) => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableCards.length === 0) return null;

  const scoredCards = playableCards.map((card) => ({
    card,
    score: evaluateCard(card, gameState, playerId),
  }));

  scoredCards.sort((a, b) => b.score - a.score);
  return scoredCards[0].card;
};

/**
 * Handle penalty situations using centralized system
 */
const handlePenaltyMove = (
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  if (gameState.activePenaltyCount === 0) return null;

  const hand = gameState.players[playerId].hand;
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: []
  };

  // Check for Ace of Spades
  const aceOfSpades = hand.find((card) => isAceOfSpades(card));
  if (aceOfSpades) {
    const playResult = playCard(aceOfSpades, context);
    if (playResult.success && playResult.actionResult?.type === NextActionType.END_TURN) {
      return {
        cards: playResult.actions,
        reasoning: `Ace of Spades neutralizes ${gameState.activePenaltyCount} penalty cards`,
        confidence: 0.95,
        expectedOutcome: NextActionType.END_TURN,
      };
    }
  }

  // Find penalty cards
  const penaltyCards = hand.filter((card) => isPenaltyCard(card));
  let bestCard: Card | null = null;
  let bestResult: any = null;
  let bestScore = -1;

  for (const card of penaltyCards) {
    const { canPlay, result } = canPlayCard(card, gameState);
    if (
      canPlay &&
      (result.type === NextActionType.REDUCE_PENALTY ||
        result.type === NextActionType.TRANSFER_PENALTY)
    ) {
      const score = evaluateCard(card, gameState, playerId);
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
        bestResult = result;
      }
    }
  }

  if (bestCard && bestResult) {
    const playResult = playCard(bestCard, context);
    if (!playResult.success) return null;

    context = {
      ...context,
      gameState: playResult.updatedGameState,
      currentHand: playResult.updatedHand,
      actions: playResult.actions
    };

    if (
      bestResult.type === NextActionType.REDUCE_PENALTY &&
      bestResult.drawCards > 0
    ) {
      const drawResult = drawPenaltyCards(context, bestResult.drawCards);
      context.actions = drawResult.actions;
    }

    return {
      cards: context.actions,
      reasoning: bestResult.message,
      confidence: 0.8,
      expectedOutcome: bestResult.type,
    };
  }

  // Must draw penalty cards
  const drawResult = drawPenaltyCards(context, gameState.activePenaltyCount);

  return {
    cards: drawResult.actions,
    reasoning: `Drawing ${gameState.activePenaltyCount} penalty cards`,
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN,
  };
};

/**
 * Regular move selection using centralized system
 */
const selectRegularMove = (gameState: GameState, playerId: string): AIMove => {
  const hand = gameState.players[playerId].hand;

  // Find all playable cards
  const playableCards = hand.filter((card) => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableCards.length > 0) {
    const scoredCards = playableCards.map((card) => ({
      card,
      score: evaluateCard(card, gameState, playerId),
    }));

    // Add slight randomization
    const shouldMakeError = Math.random() < AI_CONFIG.errorRate;
    if (shouldMakeError && scoredCards.length > 1) {
      scoredCards.sort((a, b) => b.score - a.score);
      return createMoveFromCard(scoredCards[1].card, gameState, playerId);
    }

    scoredCards.sort((a, b) => b.score - a.score);
    return createMoveFromCard(scoredCards[0].card, gameState, playerId);
  }

  // No playable cards - use centralized draw and play sequence
  const drawActions = executeDrawAndPlaySequence(gameState, playerId);

  let newSuit: string | undefined;
  const lastPlayAction = drawActions
    .filter((action) => action.type === 'PLAY')
    .pop();
  if (lastPlayAction && lastPlayAction.v === ACE_VALUE) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  let expectedOutcome = NextActionType.END_TURN;
  if (newSuit) {
    expectedOutcome = NextActionType.CHOOSE_SUIT;
  } else if (
    drawActions.some(
      (action) =>
        action.type === 'PLAY' && isPenaltyCard({ v: action.v, s: action.s }),
    )
  ) {
    expectedOutcome = NextActionType.TRANSFER_PENALTY;
  }

  return {
    cards:
      drawActions.length > 0
        ? drawActions
        : [{ type: 'DRAW', v: 2, s: 'H', count: 1 }],
    newSuit,
    reasoning: 'No playable cards - drawing and playing matching cards',
    confidence: 0.5,
    expectedOutcome,
  };
};

// Helper functions (unchanged)
const findNextChainableSkip = (remainingHand: Card[], currentState: GameState): Card | null => {
  const skipCards = remainingHand.filter(card => isSkipCard(card));
  
  for (const skipCard of skipCards) {
    const { canPlay, result } = canPlayCard(skipCard, currentState);
    
    if (canPlay && result.type === NextActionType.SKIP_TURN) {
      return skipCard;
    }
  }
  
  return null;
};

const generateChainReasoning = (
  chainCards: Card[],
  followUpOptions: Card[],
  gameState: GameState,
  playerId: string
): string => {
  const chainLength = chainCards.length;
  const opponents = Object.values(gameState.players).filter(
    p => p !== gameState.players[playerId]
  );
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));

  let reasoning = `${chainLength}-card skip chain`;

  if (chainLength >= 3) {
    reasoning += ` (powerful disruption)`;
  } else if (chainLength === 2) {
    reasoning += ` (good tempo control)`;
  }

  if (minOpponentCards <= 2) {
    reasoning += ` - opponents close to winning, high disruption value`;
  } else if (minOpponentCards <= 5) {
    reasoning += ` - moderate disruption timing`;
  }

  if (followUpOptions.length > 0) {
    reasoning += `. Has ${followUpOptions.length} follow-up option${followUpOptions.length > 1 ? 's' : ''}`;
  } else {
    reasoning += `. No immediate follow-up options (will need to draw)`;
  }

  const cardDetails = chainCards.map(card => `${card.v}${card.s}`).join(' → ');
  reasoning += `. Sequence: ${cardDetails}`;

  return reasoning;
};

// Plan Ace strategy (updated to use centralized system)
const planAceStrategy = (
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const hand = gameState.players[playerId].hand;
  const aces = hand.filter((card) => isAce(card));

  if (aces.length === 0) return null;

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: []
  };

  // Prioritize Ace of Spades for penalty situations
  if (gameState.activePenaltyCount > 0) {
    const aceOfSpades = aces.find((ace) => isAceOfSpades(ace));
    if (aceOfSpades) {
      const playResult = playCard(aceOfSpades, context);
      if (playResult.success && playResult.actionResult?.type === NextActionType.END_TURN) {
        return {
          cards: playResult.actions,
          reasoning: 'Ace of Spades neutralizes penalty',
          confidence: 0.95,
          expectedOutcome: NextActionType.END_TURN,
        };
      }
    }
  }

  // Find best Ace for suit control
  let bestAce: Card | null = null;
  let bestScore = -1;

  for (const ace of aces) {
    const { canPlay, result } = canPlayCard(ace, gameState);
    if (canPlay) {
      const score = evaluateCard(ace, gameState, playerId);
      if (score > bestScore) {
        bestScore = score;
        bestAce = ace;
      }
    }
  }

  if (!bestAce) return null;

  const playResult = playCard(bestAce, context);
  if (!playResult.success) return null;

  let newSuit: string | undefined;
  if (playResult.actionResult?.type === NextActionType.CHOOSE_SUIT) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  return {
    cards: playResult.actions,
    newSuit,
    reasoning: `Ace strategy${newSuit ? ` - selecting ${newSuit}` : ''}`,
    confidence: 0.8,
    expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
  };
};

/**
 * Enhanced skip and penalty chain strategy
 * Prioritizes skip + penalty combinations according to test expectations
 */
const planSkipPenaltyCombo = (
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const hand = gameState.players[playerId].hand;
  
  // Find skip cards that can be played
  const playableSkips = hand.filter(card => {
    if (!isSkipCard(card)) return false;
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableSkips.length === 0) return null;

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: []
  };

  // Try each skip card and look for penalty follow-ups
  for (const skipCard of playableSkips) {
    const skipResult = playCard(skipCard, context);
    if (!skipResult.success) continue;

    const tempContext = {
      ...context,
      gameState: skipResult.updatedGameState,
      currentHand: skipResult.updatedHand,
      actions: skipResult.actions
    };

    // Look for penalty cards that can follow the skip
    const followUpPenalties = tempContext.currentHand.filter(card => {
      if (!isPenaltyCard(card)) return false;
      const { canPlay } = canPlayCard(card, tempContext.gameState);
      return canPlay;
    });

    if (followUpPenalties.length > 0) {
      // Play the best penalty card after the skip
      const bestPenalty = followUpPenalties.sort((a, b) => 
        evaluateCard(b, tempContext.gameState, playerId) - 
        evaluateCard(a, tempContext.gameState, playerId)
      )[0];

      const penaltyResult = playCard(bestPenalty, tempContext);
      if (penaltyResult.success) {
        const finalHandSize = penaltyResult.updatedHand.length;
        const reasoning = `Skip (${skipCard.v}) + Penalty (${bestPenalty.v}) chain. ${
          finalHandSize === 0 ? 'Last cards - no penalty effect.' : 
          'Cards remaining - penalty effect active.'
        }`;

        return {
          cards: penaltyResult.actions,
          reasoning,
          confidence: 0.9,
          expectedOutcome: finalHandSize === 0 ? NextActionType.END_TURN : NextActionType.TRANSFER_PENALTY,
        };
      }
    }

    // If no penalty follow-up, look for other cards
    const otherFollowUps = tempContext.currentHand.filter(card => {
      const { canPlay } = canPlayCard(card, tempContext.gameState);
      return canPlay;
    });

    if (otherFollowUps.length > 0) {
      const bestFollowUp = otherFollowUps.sort((a, b) => 
        evaluateCard(b, tempContext.gameState, playerId) - 
        evaluateCard(a, tempContext.gameState, playerId)
      )[0];

      const followUpResult = playCard(bestFollowUp, tempContext);
      if (followUpResult.success) {
        return {
          cards: followUpResult.actions,
          newSuit: followUpResult.requiresSuitChoice ? 
            selectOptimalSuit(tempContext.gameState, playerId) : undefined,
          reasoning: `Skip (${skipCard.v}) + ${bestFollowUp.v} combo`,
          confidence: 0.85,
          expectedOutcome: followUpResult.actionResult?.type || NextActionType.END_TURN,
        };
      }
    }
  }

  return null;
};

// Create move from selected card (updated to use centralized system)
const createMoveFromCard = (
  card: Card,
  gameState: GameState,
  playerId: string,
): AIMove => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...gameState.players[playerId].hand],
    actions: []
  };

  const playResult = playCard(card, context);
  if (!playResult.success) {
    // Fallback to drawing sequence
    return selectRegularMove(gameState, playerId);
  }

  context = {
    ...context,
    gameState: playResult.updatedGameState,
    currentHand: playResult.updatedHand,
    actions: playResult.actions
  };

  let newSuit: string | undefined;
  if (playResult.requiresSuitChoice) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  // Handle skip cards with mandatory follow-up
  if (playResult.actionResult?.type === NextActionType.SKIP_TURN) {
    // Look for another skip card first
    const nextSkipCard = context.currentHand.find((c) => {
      if (isSkipCard(c)) {
        const { canPlay } = canPlayCard(c, context.gameState);
        return canPlay;
      }
      return false;
    });

    if (nextSkipCard) {
      const secondSkipResult = playCard(nextSkipCard, context);
      if (secondSkipResult.success) {
        context = {
          ...context,
          gameState: secondSkipResult.updatedGameState,
          currentHand: secondSkipResult.updatedHand,
          actions: secondSkipResult.actions
        };

        // Try for a third card
        const thirdCard = findBestPlayableCard(
          context.currentHand,
          context.gameState,
          playerId
        );
        
        if (thirdCard) {
          const thirdResult = playCard(thirdCard, context);
          if (thirdResult.success) {
            context.actions = thirdResult.actions;
          }
        } else {
          // Must draw after two skips
          const drawResult = drawCard(context);
          if (drawResult.success) {
            context.actions = drawResult.actions;
          }
        }
      }
    } else {
      // No more skip cards, look for any other playable card
      const followUpCard = findBestPlayableCard(
        context.currentHand,
        context.gameState,
        playerId
      );
      
      if (followUpCard) {
        const followUpResult = playCard(followUpCard, context);
        if (followUpResult.success) {
          context.actions = followUpResult.actions;
        }
      } else {
        // Must draw
        const drawResult = drawCard(context);
        if (drawResult.success) {
          context.actions = drawResult.actions;
        }
      }
    }
  }

  const resultMessage = playResult.actionResult?.message || 'Card played successfully';

  return {
    cards: context.actions,
    newSuit,
    reasoning: resultMessage + (newSuit ? ` - selecting ${newSuit}` : ''),
    confidence: 0.8,
    expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
  };
};

// Optimal suit selection (unchanged)
const selectOptimalSuit = (gameState: GameState, playerId: string): string => {
  const hand = gameState.players[playerId].hand;
  const suitCounts = new Map<string, number>();

  // Count non-joker, non-ace cards by suit
  hand.forEach((card) => {
    if (!JOKER_SUITS.includes(card.s) && card.v !== ACE_VALUE) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);
    }
  });

  // Find suit with most cards
  let bestSuit = 'H';
  let maxCount = 0;

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const count = suitCounts.get(suit) || 0;
    if (count > maxCount) {
      maxCount = count;
      bestSuit = suit;
    }
  });

  return bestSuit;
};

// Game phase detection (unchanged)
const getGamePhase = (
  gameState: GameState,
  playerId: string,
): 'EARLY' | 'MID' | 'LATE' => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (aiHand.length > 10 || minOpponentCards > 10) return 'EARLY';
  if (aiHand.length <= 3 || minOpponentCards <= 3) return 'LATE';
  return 'MID';
};

// Emergency disruption for close games (updated)
const planEmergencyDisruption = (
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (minOpponentCards > 2) return null;

  // Try enhanced skip chain first
  const skipChainResult = planEnhancedSkipChain(gameState, playerId);
  if (skipChainResult && skipChainResult.shouldExecute) {
    return {
      cards: skipChainResult.actions,
      reasoning: skipChainResult.reasoning,
      confidence: 0.9,
      expectedOutcome: skipChainResult.expectedOutcome,
    };
  }

  // Try Aces for suit control
  const aceMove = planAceStrategy(gameState, playerId);
  if (aceMove) return aceMove;

  return null;
};

// Main decision engine (updated)
const makeAIDecision = (gameState: GameState, playerId: string): AIMove => {
  // 1. Handle active penalties
  const penaltyMove = handlePenaltyMove(gameState, playerId);
  if (penaltyMove) return penaltyMove;

  // 2. Emergency disruption
  const emergencyMove = planEmergencyDisruption(gameState, playerId);
  if (emergencyMove) return emergencyMove;

  // 3. Skip + penalty combinations
  const skipPenaltyMove = planSkipPenaltyCombo(gameState, playerId);
  if (skipPenaltyMove) return skipPenaltyMove;

  // 4. Regular move selection
  return selectRegularMove(gameState, playerId);
};

// Ace usage decision (unchanged)
const shouldUseAce = (gameState: GameState, playerId: string): boolean => {
  const phase = getGamePhase(gameState, playerId);
  const hand = gameState.players[playerId].hand;

  return (
    gameState.activePenaltyCount > 0 || phase === 'LATE' || hand.length <= 5
  );
};

// Create move data for game engine (unchanged)
// FIXED: Create move data for game engine with correct penalty and suit logic
const createMoveData = (
  gameState: GameState,
  aiMove: AIMove,
  playerId: string,
): MoveData => {
  const opponentId =
    Object.keys(gameState.players).find((id) => id !== playerId) || 'opponent';

  // Calculate final hand size after all moves
  const currentHand = gameState.players[playerId].hand;
  const playActions = aiMove.cards.filter((card) => card.type === 'PLAY');
  const drawActions = aiMove.cards.filter((card) => card.type === 'DRAW');
  
  const finalHandSize = currentHand.length + drawActions.length - playActions.length;
  const isGameEnding = finalHandSize <= 0;

  // Determine final effects based on whether game is ending
  let effectiveNewSuit = aiMove.newSuit;
  let newPenaltyCount = 0;

  if (isGameEnding) {
    // When game ends (hand becomes empty), no effects are applied
    effectiveNewSuit = undefined;
    newPenaltyCount = 0;
  } else if (playActions.length > 0) {
    // Game continues - check for penalty effects from last played card
    const lastPlayedCard = playActions[playActions.length - 1];
    
    // Check if the last card is a penalty card
    if (isPenaltyCard({ v: lastPlayedCard.v, s: lastPlayedCard.s })) {
      const actionResult = getNextAction({
        prevCard: gameState.currentCard,
        playedCard: { v: lastPlayedCard.v, s: lastPlayedCard.s },
        selectedSuit: aiMove.newSuit,
        isPenaltyActive: gameState.activePenaltyCount > 0,
        currentPenaltyCount: gameState.activePenaltyCount,
        nextPlayerPenaltyCount: 0,
      });

      if (actionResult.nextPlayerPenaltyCount !== undefined) {
        newPenaltyCount = actionResult.nextPlayerPenaltyCount;
      }
    }

    // Only set suit if the last played card is an Ace (15) and game isn't ending
    if (lastPlayedCard.v === ACE_VALUE && !effectiveNewSuit) {
      effectiveNewSuit = selectOptimalSuit(gameState, playerId);
    }
  }

  return {
    gameId: gameState.gameId,
    from: playerId,
    to: opponentId,
    cards: aiMove.cards,
    newSuit: effectiveNewSuit,
    activePenaltyCount: newPenaltyCount,
  };
};

// Thinking time calculation (unchanged)
const calculateThinkingTime = (gameState: GameState): number => {
  const hand = gameState.players[gameState.currentTurn]?.hand || [];
  const complexity =
    hand.length / 20 + (gameState.activePenaltyCount > 0 ? 0.5 : 0);
  const phase = getGamePhase(gameState, gameState.currentTurn);

  const baseTime = 1000;
  const complexityTime = complexity * 500;
  const phaseMultiplier = phase === 'LATE' ? 1.5 : 1;
  const randomVariation = Math.random() * 1000;

  return Math.min(
    baseTime + complexityTime * phaseMultiplier + randomVariation,
    4000,
  );
};

// Main AI function (unchanged)
export const handleAIMove = async (gameState: GameState): Promise<MoveData> => {
  const aiPlayerId = gameState.currentTurn;

  if (!gameState.players[aiPlayerId]) {
    throw new Error(`Invalid AI player ID: ${aiPlayerId}`);
  }

  // Simulate thinking time
  const thinkingTime = calculateThinkingTime(gameState);
  await new Promise((resolve) => setTimeout(resolve, thinkingTime));

  // Make AI decision using enhanced rules-based approach
  const aiMove = makeAIDecision(gameState, aiPlayerId);

  // Create and return move data
  return createMoveData(gameState, aiMove, aiPlayerId);
};

// Game assessment for debugging (unchanged)
export const getGameAssessment = (
  gameState: GameState,
): {
  phase: string;
  winProbability: number;
  threatLevel: number;
  strategy: string;
} => {
  const aiPlayerId = gameState.currentTurn;
  const aiHand = gameState.players[aiPlayerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== aiPlayerId)
    .map(([, player]) => player);

  const phase = getGamePhase(gameState, aiPlayerId);
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const aiCards = aiHand.length;

  const specialCards = aiHand.filter(
    (card) => isSkipCard(card) || isAce(card) || isPenaltyCard(card),
  ).length;

  let winProbability = 0.5;
  if (aiCards < minOpponentCards) winProbability += 0.2;
  else if (aiCards > minOpponentCards + 2) winProbability -= 0.2;

  winProbability += (specialCards / Math.max(aiCards, 1)) * 0.3;

  const threatLevel =
    minOpponentCards <= 2 ? 0.9 : minOpponentCards <= 5 ? 0.5 : 0.2;
  const strategy =
    threatLevel > 0.7
      ? 'DEFENSIVE'
      : winProbability > 0.7
      ? 'OFFENSIVE'
      : 'BALANCED';

  return {
    phase,
    winProbability: Math.max(0.1, Math.min(0.9, winProbability)),
    threatLevel,
    strategy,
  };
};

// Advanced combo analysis for compatibility with existing tests
interface ComboSequence {
  cards: Card[];
  probability: number;
  value: number;
  finishingPotential: number;
  actionTypes: NextActionType[];
}

export const analyzeAdvancedCombos = (
  hand: Card[],
  gameState: GameState,
): {
  skipChains: ComboSequence[];
  penaltyStacks: ComboSequence[];
  suitRuns: ComboSequence[];
  finishingSequences: ComboSequence[];
} => {
  const playerId = gameState.currentTurn;
  const skipChains: ComboSequence[] = [];
  const penaltyStacks: ComboSequence[] = [];
  const suitRuns: ComboSequence[] = [];
  const finishingSequences: ComboSequence[] = [];

  // Enhanced skip chain analysis using the new chaining system
  const { allPossibleChains } = analyzeSkipChainWithGuidance(hand, gameState, playerId);
  
  allPossibleChains.forEach(chain => {
    const actionTypes = chain.cards.map(() => NextActionType.SKIP_TURN);
    let totalValue = 0;
    
    chain.cards.forEach(card => {
      totalValue += evaluateCard(card, gameState, playerId);
    });

    skipChains.push({
      cards: chain.cards,
      probability: chain.cards.length >= 3 ? 0.9 : 0.8,
      value: totalValue,
      finishingPotential: chain.cards.length >= 3 ? 90 : 60,
      actionTypes,
    });
  });

  // Analyze penalty stacks
  const penaltyCards = hand.filter((card) => isPenaltyCard(card));
  if (penaltyCards.length >= 2) {
    const actionTypes: NextActionType[] = [];
    let totalValue = 0;

    const validPenalties = penaltyCards.filter((card) => {
      const { canPlay, result } = canPlayCard(card, gameState);
      if (
        canPlay &&
        (result.type === NextActionType.TRANSFER_PENALTY ||
          result.type === NextActionType.REDUCE_PENALTY)
      ) {
        actionTypes.push(result.type);
        totalValue += evaluateCard(card, gameState, playerId);
        return true;
      }
      return false;
    });

    if (validPenalties.length >= 2) {
      penaltyStacks.push({
        cards: validPenalties,
        probability: 0.7,
        value: totalValue,
        finishingPotential: 20,
        actionTypes,
      });
    }
  }

  // Analyze suit runs
  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const suitCards = hand
      .filter((card) => card.s === suit)
      .sort((a, b) => a.v - b.v);
    if (suitCards.length >= 3) {
      const actionTypes: NextActionType[] = [];
      let totalValue = 0;

      const validSuitCards = suitCards.filter((card) => {
        const { canPlay, result } = canPlayCard(card, gameState);
        if (canPlay) {
          actionTypes.push(result.type);
          totalValue += evaluateCard(card, gameState, playerId);
          return true;
        }
        return false;
      });

      if (validSuitCards.length >= 3) {
        suitRuns.push({
          cards: validSuitCards,
          probability: 0.6,
          value: totalValue,
          finishingPotential: validSuitCards.length >= 5 ? 70 : 40,
          actionTypes,
        });
      }
    }
  });

  // Analyze finishing sequences
  if (hand.length <= 5) {
    const playableCards = hand.filter((card) => {
      const { canPlay } = canPlayCard(card, gameState);
      return canPlay;
    });

    if (playableCards.length >= hand.length - 1) {
      const actionTypes = playableCards.map((card) => {
        const { result } = canPlayCard(card, gameState);
        return result.type;
      });

      finishingSequences.push({
        cards: playableCards,
        probability: 0.8,
        value: SCORING_WEIGHTS.finishingPotential * 2,
        finishingPotential: 100,
        actionTypes,
      });
    }
  }

  return {
    skipChains: skipChains.sort((a, b) => b.value - a.value),
    penaltyStacks: penaltyStacks.sort((a, b) => b.value - a.value),
    suitRuns: suitRuns.sort((a, b) => b.value - a.value),
    finishingSequences: finishingSequences.sort(
      (a, b) => b.finishingPotential - a.finishingPotential,
    ),
  };
};

// Enhanced skip chain analysis for external use
export const analyzeSkipChainsForCombo = (
  hand: Card[],
  gameState: GameState,
  playerId: string
): {
  bestChain: SkipChainSequence | null;
  totalDisruptionPower: number;
  strategicValue: number;
} => {
  const { maxChain, recommendation } = analyzeSkipChainWithGuidance(hand, gameState, playerId);
  
  if (!maxChain) {
    return {
      bestChain: null,
      totalDisruptionPower: 0,
      strategicValue: 0
    };
  }

  // Calculate disruption power based on chain length and game state
  const opponents = Object.values(gameState.players).filter(
    p => p !== gameState.players[playerId]
  );
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));
  
  let disruptionPower = maxChain.cards.length * 20; // Base 20 per skip
  
  // Bonus for disrupting players close to winning
  if (minOpponentCards <= 2) {
    disruptionPower *= 2.5;
  } else if (minOpponentCards <= 5) {
    disruptionPower *= 1.5;
  }

  // Bonus for longer chains (exponential growth)
  if (maxChain.cards.length >= 3) {
    disruptionPower *= 1.5;
  }
  if (maxChain.cards.length >= 4) {
    disruptionPower *= 2;
  }

  // Strategic value considers both disruption and hand management
  let strategicValue = disruptionPower;
  
  // Bonus if chain leaves good follow-up options
  strategicValue += maxChain.followUpOptions.length * 10;
  
  // Penalty if chain leaves no options (forced draw)
  if (maxChain.followUpOptions.length === 0) {
    strategicValue -= 30;
  }

  return {
    bestChain: maxChain,
    totalDisruptionPower: Math.round(disruptionPower),
    strategicValue: Math.round(strategicValue)
  };
};

// Export types for external use
export type { SkipChainSequence, ComboSequence, DrawResult, PlayResult, DrawPlayContext };

// Additional types that might be needed
interface MoveData {
  gameId: string;
  from: string;
  to: string;
  cards: ActionCard[];
  newSuit?: string;
  activePenaltyCount: number;
}