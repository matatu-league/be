// Complete Enhanced Matatu AI Implementation with Centralized Draw/Play System
// Integrates all improvements with reusable drawing and playing helpers
// @ts-nocheck
import { getNextAction, NextActionType } from '../../rules/rules';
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

// Enhanced scoring weights with advanced strategy implementation
const SCORING_WEIGHTS = {
  handReduction: 10,
  comboSetup: 15,
  opponentDisruption: 25,
  finishingPotential: 30,
  valueReduction: 8,
  skipChainPotential: 20,
  aceControlValue: 18,
  penaltyNeutralization: 35,
  singleSkipPlay: 10,
  cuttingOnly: 15,
  cuttingSkipCombo: 30,
  cuttingPenaltySkipChain: 50,
  highValueProtection: 25,
  opponentCuttingRisk: -20,
  suitControlMemory: 15,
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
const isJoker = (card: Card): boolean => JOKER_SUITS.includes(card?.s);
const isPenaltyCard = (card: Card): boolean =>
  PENALTY_VALUES.includes(card?.v) || isJoker(card);
const isSkipCard = (card: Card): boolean => SKIP_VALUES.includes(card.v);
const isAce = (card: Card): boolean => card.v === ACE_VALUE;
const isAceOfSpades = (card: Card): boolean =>
  card.v === ACE_VALUE && card.s === 'S';
const isNormalCard = (card: Card): boolean =>
  NORMAL_CARD_VALUES.includes(card.v);
const isCuttingCard = (card: Card): boolean => card.v === 7;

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
      actions: [...actions],
    };
  }

  // Draw from the LAST card in the deck array (end of array)
  const drawnCard = gameState.deck[gameState.deck.length - 1];
  // Remove the last card from the deck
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
      actions: [...actions],
    };
  }

  const updatedHand = currentHand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  const updatedActions = [...actions, { type: 'PLAY', v: card.v, s: card.s }];

  const isAceOfSpadesPlay = isAceOfSpades(card);
  let requiresSuitChoice = result.type === NextActionType.CHOOSE_SUIT;

  if (isAceOfSpadesPlay) {
    requiresSuitChoice =
      context.currentHand.length === 1 ||
      (gameState.activePenaltyCount === 0 &&
        context.currentHand.filter((c) => c.s === 'S' && !isAce(c)).length >=
          2);
  }

  const updatedGameState = {
    ...gameState,
    currentCard: card,
    chosenSuit: requiresSuitChoice
      ? selectOptimalSuitWithMemory(gameState, playerId)
      : gameState.chosenSuit,
    activePenaltyCount: isAceOfSpadesPlay
      ? 0
      : result.nextPlayerPenaltyCount || gameState.activePenaltyCount,
  };

  const continueTurn =
    result.type === NextActionType.SKIP_TURN &&
    updatedGameState.activePenaltyCount === 0 &&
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
 * Draw cards for penalty situations
 */
const drawPenaltyCards = (
  context: DrawPlayContext,
  penaltyCount: number,
): DrawResult => {
  // Create copies to avoid mutation
  let currentContext = {
    ...context,
    gameState: { ...context.gameState },
    currentHand: [...context.currentHand],
    actions: [...context.actions],
  };
  let totalActions = [...context.actions];
  let finalHand = [...context.currentHand];
  let finalDeck = [...context.gameState.deck]; // Create copy of deck

  // This now automatically draws from the end due to updated drawCard function
  for (let i = 0; i < penaltyCount && finalDeck.length > 0; i++) {
    const drawResult = drawCard({
      ...currentContext,
      gameState: { ...currentContext.gameState, deck: finalDeck },
      currentHand: finalHand,
      actions: [],
    });

    if (!drawResult.success) break;

    totalActions.push(...drawResult.actions);
    finalHand = [...drawResult.updatedHand]; // Create new array
    finalDeck = [...drawResult.updatedDeck]; // Create new array
  }

  return {
    success: totalActions.length > context.actions.length,
    updatedDeck: finalDeck,
    updatedHand: finalHand,
    actions: totalActions,
  };
};

/**
 * Try to draw and immediately play a card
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

        continueTurn = playResult.continueTurn || false;
      }
    } else {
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
  playerId: string,
): {
  maxChain: SkipChainSequence | null;
  allPossibleChains: SkipChainSequence[];
  recommendation: 'PLAY_CHAIN' | 'SAVE_FOR_LATER' | 'NO_CHAIN_POSSIBLE';
} => {
  const skipCards = hand.filter((card) => isSkipCard(card));

  if (skipCards.length === 0) {
    return {
      maxChain: null,
      allPossibleChains: [],
      recommendation: 'NO_CHAIN_POSSIBLE',
    };
  }

  const allPossibleChains: SkipChainSequence[] = [];

  for (const startCard of skipCards) {
    const chain = buildSkipChainFromCard(startCard, hand, gameState, playerId);
    if (chain && chain.cards.length > 0) {
      allPossibleChains.push(chain);
    }
  }

  const maxChain = allPossibleChains.reduce((best, current) => {
    if (!best) return current;

    if (current.cards.length > best.cards.length) return current;
    if (current.cards.length < best.cards.length) return best;

    return current.followUpOptions.length > best.followUpOptions.length
      ? current
      : best;
  }, null as SkipChainSequence | null);

  let recommendation: 'PLAY_CHAIN' | 'SAVE_FOR_LATER' | 'NO_CHAIN_POSSIBLE';

  if (!maxChain) {
    recommendation = 'NO_CHAIN_POSSIBLE';
  } else {
    const opponents = Object.values(gameState.players).filter(
      (p) => p !== gameState.players[playerId],
    );
    const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
    const isLateGame = minOpponentCards <= 3 || hand.length <= 5;

    if (maxChain.cards.length >= 2 || (isLateGame && minOpponentCards <= 2)) {
      recommendation = 'PLAY_CHAIN';
    } else {
      recommendation = 'SAVE_FOR_LATER';
    }
  }

  return {
    maxChain,
    allPossibleChains: allPossibleChains.sort(
      (a, b) => b.cards.length - a.cards.length,
    ),
    recommendation,
  };
};

/**
 * Builds a skip chain using centralized play system
 */
const buildSkipChainFromCard = (
  startCard: Card,
  hand: Card[],
  gameState: GameState,
  playerId: string,
): SkipChainSequence | null => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  const startResult = playCard(startCard, context);

  if (
    !startResult.success ||
    startResult.actionResult?.type !== NextActionType.SKIP_TURN
  ) {
    return null;
  }

  const chainCards: Card[] = [startCard];
  context = {
    ...context,
    gameState: startResult.updatedGameState,
    currentHand: startResult.updatedHand,
    actions: [],
  };

  let canContinueChain = true;

  while (canContinueChain && context.currentHand.length > 0) {
    const nextSkipCard = findNextChainableSkip(
      context.currentHand,
      context.gameState,
    );

    if (nextSkipCard) {
      const playResult = playCard(nextSkipCard, context);

      if (
        playResult.success &&
        playResult.actionResult?.type === NextActionType.SKIP_TURN
      ) {
        chainCards.push(nextSkipCard);
        context = {
          ...context,
          gameState: playResult.updatedGameState,
          currentHand: playResult.updatedHand,
        };
      } else {
        canContinueChain = false;
      }
    } else {
      canContinueChain = false;
    }
  }

  const followUpOptions = context.currentHand.filter((card) => {
    const { canPlay } = canPlayCard(card, context.gameState);
    return canPlay;
  });

  const reasoning = generateChainReasoning(
    chainCards,
    followUpOptions,
    gameState,
    playerId,
  );

  return {
    cards: chainCards,
    totalSkips: chainCards.length,
    finalState: {
      currentCard: context.gameState.currentCard,
      chosenSuit: context.gameState.chosenSuit,
    },
    canContinue: followUpOptions.length > 0,
    followUpOptions,
    reasoning,
  };
};

/**
 * Enhanced skip chain planning using centralized system
 */
const planEnhancedSkipChain = (
  gameState: GameState,
  playerId: string,
): {
  shouldExecute: boolean;
  actions: ActionCard[];
  reasoning: string;
  expectedOutcome: NextActionType;
} | null => {
  const hand = gameState.players[playerId].hand;
  const { maxChain, recommendation } = analyzeSkipChainWithGuidance(
    hand,
    gameState,
    playerId,
  );

  if (!maxChain || recommendation === 'NO_CHAIN_POSSIBLE') {
    return null;
  }

  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const isHighPressure = minOpponentCards <= 2;

  const shouldExecute =
    recommendation === 'PLAY_CHAIN' ||
    (isHighPressure && maxChain.cards.length >= 2);

  if (!shouldExecute) {
    return null;
  }

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  for (const card of maxChain.cards) {
    const playResult = playCard(card, context);
    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      };
    }
  }

  if (maxChain.followUpOptions.length > 0) {
    const normalFollowUps = maxChain.followUpOptions.filter((card) =>
      isNormalCard(card),
    );
    const followUpCard =
      normalFollowUps.length > 0
        ? normalFollowUps[0]
        : maxChain.followUpOptions[0];

    const followUpResult = playCard(followUpCard, context);
    if (followUpResult.success) {
      context.actions = followUpResult.actions;
    }
  } else {
    const drawResult = drawCard(context);
    if (drawResult.success) {
      context.actions = drawResult.actions;
    }
  }

  return {
    shouldExecute: true,
    actions: context.actions,
    reasoning: `Enhanced skip chain: ${maxChain.reasoning}`,
    expectedOutcome: NextActionType.SKIP_TURN,
  };
};

// ===== CORE AI LOGIC =====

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

// Enhanced card evaluation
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
      if (isAceOfSpades(card)) {
        if (gameState.activePenaltyCount > 0) {
          score +=
            SCORING_WEIGHTS.aceControlValue +
            SCORING_WEIGHTS.penaltyNeutralization;
        } else if (
          aiHand.length === 1 ||
          aiHand.filter((c) => c.s === 'S' && !isAce(c)).length >= 2
        ) {
          score += SCORING_WEIGHTS.aceControlValue * 1.5;
        }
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
      score +=
        minOpponentCards <= 2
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

// Find best playable card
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
 * Weighted risk model for better decision making
 */
const calculateRiskFactor = (
  gameState: GameState,
  playerId: string,
): number => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const aiCards = gameState.players[playerId].hand.length;

  let riskFactor = 0.5;

  if (minOpponentCards <= 2) {
    riskFactor = 0.9;
  } else if (minOpponentCards <= 5) {
    riskFactor = 0.7;
  }

  if (aiCards <= 3) {
    riskFactor = Math.max(riskFactor, 0.6);
  }

  return riskFactor;
};

const getOpponentState = (gameState: GameState, playerId: string) => {
  return {
    suitRequests: new Map<string, number>(),
  };
};

interface CuttingCombo {
  type: string;
  cards: Card[];
}

const analyzeCuttingComboChains = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
) => {
  const allCombos: CuttingCombo[] = [];

  const cuttingCards = hand.filter(isCuttingCard);

  for (const cut of cuttingCards) {
    allCombos.push({ type: 'CUTTING', cards: [cut] });

    const sameSkip = hand.find(
      (c) => isSkipCard(c) && c.s === cut.s && c !== cut,
    );
    if (sameSkip) {
      allCombos.push({ type: 'CUTTING_SKIP', cards: [cut, sameSkip] });
    }

    const samePenalty = hand.find(
      (c) => isPenaltyCard(c) && c.s === cut.s && c !== cut && c !== sameSkip,
    );
    if (samePenalty && sameSkip) {
      allCombos.push({
        type: 'PENALTY_CUT_SKIP',
        cards: [samePenalty, cut, sameSkip],
      });
    }
  }

  return { allCombos };
};

/**
 * Enhanced penalty handling with Ace of Spades restrictions
 */
const handlePenaltyMove = (
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  if (gameState.activePenaltyCount === 0) return null;

  const hand = gameState.players[playerId].hand;
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  const aceOfSpades = hand.find((card) => isAceOfSpades(card));
  if (aceOfSpades) {
    let shouldUseAce = false;
    let reasoning = `Ace of Spades neutralizes ${gameState.activePenaltyCount} penalty cards`;

    if (hand.length === 1) {
      shouldUseAce = true;
      reasoning = 'Playing Ace of Spades as last card';
    } else if (minOpponentCards > 1 && gameState.activePenaltyCount >= 4) {
      shouldUseAce = true;
      reasoning = `Ace of Spades condenses large penalty chain (${gameState.activePenaltyCount} cards)`;
    }

    if (shouldUseAce) {
      const playResult = playCard(aceOfSpades, context);
      if (
        playResult.success &&
        playResult.actionResult?.type === NextActionType.END_TURN
      ) {
        let newSuit: string | undefined;
        if (playResult.requiresSuitChoice) {
          newSuit = selectOptimalSuitWithMemory(gameState, playerId);
        }
        return {
          cards: playResult.actions,
          newSuit,
          reasoning,
          confidence: 0.95,
          expectedOutcome: NextActionType.END_TURN,
        };
      }
    }
  }

  const penaltyCards = hand.filter(
    (card) => isPenaltyCard(card) && !isAce(card),
  );
  let bestCard: Card | null = null;
  let bestResult: any = null;
  let bestScore = -1;
  let bestCombo: Card[] = [];

  for (const card of penaltyCards) {
    const { canPlay, result } = canPlayCard(card, gameState);
    if (
      canPlay &&
      (result.type === NextActionType.REDUCE_PENALTY ||
        result.type === NextActionType.TRANSFER_PENALTY)
    ) {
      let score = evaluateCard(card, gameState, playerId);

      const sameSuitCutting = hand.find(
        (c) => c.s === card.s && isCuttingCard(c),
      );
      const sameSuitSkip = hand.find((c) => c.s === card.s && isSkipCard(c));

      if (sameSuitCutting) {
        score += 100;
        if (sameSuitSkip) {
          score += 200;
          bestCombo = [card, sameSuitCutting, sameSuitSkip];
        } else {
          bestCombo = [card, sameSuitCutting];
        }
      }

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
      actions: playResult.actions,
    };

    if (bestCombo.length > 1) {
      for (let i = 1; i < bestCombo.length; i++) {
        const comboResult = playCard(bestCombo[i], context);
        if (comboResult.success) {
          context = {
            ...context,
            gameState: comboResult.updatedGameState,
            currentHand: comboResult.updatedHand,
            actions: comboResult.actions,
          };
        }
      }
    }

    if (
      bestResult.type === NextActionType.REDUCE_PENALTY &&
      bestResult.drawCards > 0
    ) {
      const drawResult = drawPenaltyCards(context, bestResult.drawCards);
      context.actions = drawResult.actions;
    }

    return {
      cards: context.actions,
      reasoning:
        bestCombo.length > 1
          ? `Penalty combo: ${bestCombo.map((c) => `${c.v}${c.s}`).join(' → ')}`
          : bestResult.message,
      confidence: 0.85,
      expectedOutcome: bestResult.type,
    };
  }

  const drawResult = drawPenaltyCards(context, gameState.activePenaltyCount);

  return {
    cards: drawResult.actions,
    reasoning: `Drawing ${gameState.activePenaltyCount} penalty cards - planning recovery`,
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN,
  };
};

/**
 * Regular move selection using centralized system
 */
const selectRegularMove = (gameState: GameState, playerId: string): AIMove => {
  const hand = gameState.players[playerId].hand;

  const playableCards = hand.filter((card) => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableCards.length > 0) {
    const scoredCards = playableCards.map((card) => ({
      card,
      score: evaluateCard(card, gameState, playerId),
    }));

    const shouldMakeError = Math.random() < AI_CONFIG.errorRate;
    if (shouldMakeError && scoredCards.length > 1) {
      scoredCards.sort((a, b) => b.score - a.score);
      return createMoveFromCard(scoredCards[1].card, gameState, playerId);
    }

    scoredCards.sort((a, b) => b.score - a.score);
    return createMoveFromCard(scoredCards[0].card, gameState, playerId);
  }

  const drawActions = executeDrawAndPlaySequence(gameState, playerId);

  let newSuit: string | undefined;
  const lastPlayAction = drawActions
    .filter((action) => action.type === 'PLAY')
    .pop();

  if (
    lastPlayAction &&
    lastPlayAction.v === ACE_VALUE &&
    gameState.activePenaltyCount === 0
  ) {
    newSuit = selectOptimalSuitWithMemory(gameState, playerId);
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

// Helper functions
const findNextChainableSkip = (
  remainingHand: Card[],
  currentState: GameState,
): Card | null => {
  const skipCards = remainingHand.filter((card) => isSkipCard(card));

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
  playerId: string,
): string => {
  const chainLength = chainCards.length;
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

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
    reasoning += `. Has ${followUpOptions.length} follow-up option${
      followUpOptions.length > 1 ? 's' : ''
    }`;
  } else {
    reasoning += `. No immediate follow-up options (will need to draw)`;
  }

  const cardDetails = chainCards
    .map((card) => `${card.v}${card.s}`)
    .join(' → ');
  reasoning += `. Sequence: ${cardDetails}`;

  return reasoning;
};

// Plan Ace strategy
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
    actions: [],
  };

  const aceOfSpades = aces.find((ace) => isAceOfSpades(ace));
  if (aceOfSpades) {
    const { canPlay, result } = canPlayCard(aceOfSpades, gameState);
    if (canPlay) {
      const spadeCount = hand.filter((c) => c.s === 'S' && !isAce(c)).length;
      const isLastCard = hand.length === 1;
      const mostAcesPlayed =
        gameState.playedCards?.filter((c) => c.v === ACE_VALUE).length >= 3;

      if (
        isLastCard ||
        (gameState.activePenaltyCount > 0 &&
          gameState.activePenaltyCount >= 4) ||
        (gameState.activePenaltyCount === 0 &&
          mostAcesPlayed &&
          spadeCount >= 2)
      ) {
        const playResult = playCard(aceOfSpades, context);
        if (playResult.success) {
          let newSuit: string | undefined;
          if (
            playResult.requiresSuitChoice &&
            gameState.activePenaltyCount === 0
          ) {
            newSuit = selectOptimalSuitWithMemory(gameState, playerId);
          }
          if (playResult.requiresSuitChoice) {
            newSuit = selectOptimalSuitWithMemory(gameState, playerId);
          }
          return {
            cards: playResult.actions,
            newSuit,
            reasoning: isLastCard
              ? 'Playing Ace of Spades as last card'
              : gameState.activePenaltyCount > 0
              ? `Ace of Spades neutralizes ${gameState.activePenaltyCount} penalty cards`
              : 'Ace of Spades for suit control with multiple spades',
            confidence: 0.95,
            expectedOutcome:
              playResult.actionResult?.type || NextActionType.END_TURN,
          };
        }
      }
    }
  }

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
    newSuit = selectOptimalSuitWithMemory(gameState, playerId);
  }

  return {
    cards: playResult.actions,
    newSuit,
    reasoning: `Ace strategy${newSuit ? ` - selecting ${newSuit}` : ''}`,
    confidence: 0.8,
    expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
  };
};

const createMoveFromCard = (
  card: Card,
  gameState: GameState,
  playerId: string,
): AIMove => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...gameState.players[playerId].hand],
    actions: [],
  };

  const playResult = playCard(card, context);
  if (!playResult.success) {
    return selectRegularMove(gameState, playerId);
  }

  context = {
    ...context,
    gameState: playResult.updatedGameState,
    currentHand: playResult.updatedHand,
    actions: playResult.actions,
  };

  let newSuit: string | undefined;
  if (playResult.requiresSuitChoice) {
    newSuit = selectOptimalSuitWithMemory(gameState, playerId);
  }

  // Handle skip card chains and follow-up plays
  if (playResult.actionResult?.type === NextActionType.SKIP_TURN) {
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
          actions: secondSkipResult.actions,
        };
      }
    }

    // Look for follow-up cards (including penalty cards)
    const followUpCard = findBestPlayableCard(
      context.currentHand,
      context.gameState,
      playerId,
    );

    if (followUpCard) {
      const followUpResult = playCard(followUpCard, context);
      if (followUpResult.success) {
        context = {
          ...context,
          gameState: followUpResult.updatedGameState,
          currentHand: followUpResult.updatedHand,
          actions: followUpResult.actions,
        };

        // Update newSuit if the follow-up card requires it
        if (followUpResult.requiresSuitChoice) {
          newSuit = selectOptimalSuitWithMemory(context.gameState, playerId);
        }
      }
    } else if (context.currentHand.length > 0) {
      const drawResult = drawCard(context);
      if (drawResult.success) {
        context.actions = drawResult.actions;
      }
    }
  }

  const resultMessage =
    playResult.actionResult?.message || 'Card played successfully';

  return {
    cards: context.actions,
    newSuit,
    reasoning: resultMessage + (newSuit ? ` - selecting ${newSuit}` : ''),
    confidence: 0.8,
    expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
  };
};

/**
 * Enhanced suit selection with opponent weakness memory
 */
const selectOptimalSuitWithMemory = (
  gameState: GameState,
  playerId: string,
): string => {
  const hand = gameState.players[playerId].hand;
  const opponentState = getOpponentState(gameState, playerId);
  const riskFactor = calculateRiskFactor(gameState, playerId);

  const suitCounts = new Map<string, number>();
  const suitStrengths = new Map<string, number>();

  hand.forEach((card) => {
    if (!JOKER_SUITS.includes(card.s) && card.v !== ACE_VALUE) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);

      let strength = 1;
      if (isCuttingCard(card)) strength += 2;
      if (isSkipCard(card)) strength += 1.5;
      if (isPenaltyCard(card)) strength += 1;

      suitStrengths.set(card.s, (suitStrengths.get(card.s) || 0) + strength);
    }
  });

  let bestSuit = 'H';
  let maxScore = 0;

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const count = suitCounts.get(suit) || 0;
    const strength = suitStrengths.get(suit) || 0;
    const requestCount = opponentState.suitRequests.get(suit) || 0;

    let suitScore = count * 10 + strength * 5;

    if (requestCount >= 2) {
      suitScore -= 15;
    }

    if (riskFactor >= 0.7) {
      const hasCutting = hand.some(
        (card) => card.s === suit && isCuttingCard(card),
      );
      if (hasCutting) {
        suitScore += 20;
      }
    }

    if (suitScore > maxScore) {
      maxScore = suitScore;
      bestSuit = suit;
    }
  });

  opponentState.suitRequests.set(
    bestSuit,
    (opponentState.suitRequests.get(bestSuit) || 0) + 1,
  );

  return bestSuit;
};

// Game phase detection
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

// Emergency disruption for close games
const planEmergencyDisruption = (
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (minOpponentCards > 2) return null;

  const skipChainResult = planEnhancedSkipChain(gameState, playerId);
  if (skipChainResult && skipChainResult.shouldExecute) {
    return {
      cards: skipChainResult.actions,
      reasoning: skipChainResult.reasoning,
      confidence: 0.9,
      expectedOutcome: skipChainResult.expectedOutcome,
    };
  }

  const aceMove = planAceStrategy(gameState, playerId);
  if (aceMove) return aceMove;

  return null;
};

// Main decision engine
const makeAIDecision = (gameState: GameState, playerId: string): AIMove => {
  const penaltyMove = handlePenaltyMove(gameState, playerId);
  if (penaltyMove) return penaltyMove;

  const emergencyMove = planEmergencyDisruption(gameState, playerId);
  if (emergencyMove) return emergencyMove;

  const skipChainResult = planEnhancedSkipChain(gameState, playerId);
  if (skipChainResult && skipChainResult.shouldExecute) {
    return {
      cards: skipChainResult.actions,
      reasoning: skipChainResult.reasoning,
      confidence: 0.85,
      expectedOutcome: skipChainResult.expectedOutcome,
    };
  }

  const aceMove = planAceStrategy(gameState, playerId);
  if (aceMove && shouldUseAce(gameState, playerId)) return aceMove;

  return selectRegularMove(gameState, playerId);
};

// Ace usage decision
const shouldUseAce = (gameState: GameState, playerId: string): boolean => {
  const phase = getGamePhase(gameState, playerId);
  const hand = gameState.players[playerId].hand;
  const aceOfSpades = hand.find((card) => isAceOfSpades(card));
  const mostAcesPlayed =
    gameState.playedCards?.filter((c) => c.v === ACE_VALUE).length >= 3;
  const spadeCount = hand.filter((c) => c.s === 'S' && !isAce(c)).length;

  return (
    gameState.activePenaltyCount > 0 ||
    phase === 'LATE' ||
    hand.length <= 5 ||
    (aceOfSpades && (hand.length === 1 || (mostAcesPlayed && spadeCount >= 2)))
  );
};

const createMoveData = (
  gameState: GameState,
  aiMove: AIMove,
  playerId: string,
): MoveData => {
  const opponentId =
    Object.keys(gameState.players).find((id) => id !== playerId) || 'opponent';

  const currentHand = gameState.players[playerId].hand;
  const drawActions = aiMove.cards.filter((card) => card.type === 'DRAW');
  const playActions = aiMove.cards.filter((card) => card.type === 'PLAY');
  const finalHandSize =
    currentHand.length + drawActions.length - playActions.length;
  const isGameEnding = finalHandSize <= 0;

  let newPenaltyCount = gameState.activePenaltyCount;
  let effectiveNewSuit = aiMove.newSuit;
  let simulatedCurrentCard = gameState.currentCard;
  let simulatedChosenSuit = gameState.chosenSuit;

  if (isGameEnding) {
    newPenaltyCount = 0;
    effectiveNewSuit = undefined;
  } 
  // CORRECTED CONDITION: Only reset penalty when AI serves penalty (draws only, no plays)
  else if (playActions.length === 0 && drawActions.length > 0 && gameState.activePenaltyCount > 0) {
    // AI is serving the penalty by drawing cards only (no card plays)
    newPenaltyCount = 0;
  }
  else if (playActions.length > 0) {
    // Simulate playing each card in sequence to get the final state
    for (const playAction of playActions) {
      const playedCard = { v: playAction.v, s: playAction.s };

      const actionResult = getNextAction({
        prevCard: simulatedCurrentCard,
        playedCard,
        selectedSuit: simulatedChosenSuit,
        isPenaltyActive: newPenaltyCount > 0,
        currentPenaltyCount: newPenaltyCount,
        nextPlayerPenaltyCount: 0,
      });

      // Update the simulated state for the next iteration
      simulatedCurrentCard = playedCard;

      // Handle penalty updates based on the action result
      if (actionResult.nextPlayerPenaltyCount !== undefined) {
        newPenaltyCount = actionResult.nextPlayerPenaltyCount;
      }

      // Handle suit selection for Aces - separate responsibilities
      if (playedCard.v === 15) {
        if (isAceOfSpades(playedCard)) {
          // Ace of Spades: either condenses penalties OR allows suit choice (never both)
          if (gameState.activePenaltyCount > 0) {
            // Condensing penalties - no suit choice
            effectiveNewSuit = undefined;
            newPenaltyCount = 0; // Ace of Spades resets penalties
          } else {
            // No penalties to condense - normal Ace behavior (suit choice)
            simulatedChosenSuit = selectOptimalSuitWithMemory(
              gameState,
              playerId,
            );
            effectiveNewSuit = simulatedChosenSuit;
          }
        } else {
          // Regular Ace - always allows suit choice when no penalties
          if (newPenaltyCount === 0) {
            simulatedChosenSuit = selectOptimalSuitWithMemory(
              gameState,
              playerId,
            );
            effectiveNewSuit = simulatedChosenSuit;
          }
        }
      }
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

// Thinking time calculation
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

// Main AI function
export const handleAIMove = async (gameState: GameState): Promise<MoveData> => {
  const aiPlayerId = gameState.currentTurn;

  // if (!gameState.players[aiPlayerId]) {
  //   throw new Error(`Invalid AI player ID: ${aiPlayerId}`);
  // }

  const thinkingTime = calculateThinkingTime(gameState);
  await new Promise((resolve) => setTimeout(resolve, thinkingTime));

  const aiMove = makeAIDecision(gameState, aiPlayerId);

  return createMoveData(gameState, aiMove, aiPlayerId);
};

// Enhanced game assessment with strategic insights
export const getAdvancedGameAssessment = (
  gameState: GameState,
): {
  phase: string;
  winProbability: number;
  threatLevel: number;
  strategy: string;
  riskFactor: number;
  comboOpportunities: number;
  opponentWeaknesses: string[];
  recommendedActions: string[];
} => {
  const aiPlayerId = gameState.currentTurn;
  const aiHand = gameState.players[aiPlayerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== aiPlayerId)
    .map(([, player]) => player);

  const phase = getGamePhase(gameState, aiPlayerId);
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const aiCards = aiHand.length;
  const riskFactor = calculateRiskFactor(gameState, aiPlayerId);

  const specialCards = aiHand.filter(
    (card) =>
      isSkipCard(card) ||
      isAce(card) ||
      isPenaltyCard(card) ||
      isCuttingCard(card),
  ).length;

  const cuttingCards = aiHand.filter((c) => isCuttingCard(c)).length;
  const { allCombos } = analyzeCuttingComboChains(
    aiHand,
    gameState,
    aiPlayerId,
  );

  let winProbability = 0.5;
  if (aiCards < minOpponentCards) winProbability += 0.25;
  else if (aiCards > minOpponentCards + 3) winProbability -= 0.25;

  winProbability += (specialCards / Math.max(aiCards, 1)) * 0.35;

  if (allCombos.length > 0) {
    winProbability += 0.15;
  }

  const threatLevel = riskFactor;
  let strategy: string;

  if (threatLevel > 0.8) {
    strategy = 'EMERGENCY_DEFENSE';
  } else if (threatLevel > 0.6) {
    strategy = 'DEFENSIVE';
  } else if (winProbability > 0.7) {
    strategy = 'AGGRESSIVE_OFFENSE';
  } else if (allCombos.length > 0) {
    strategy = 'COMBO_FOCUSED';
  } else {
    strategy = 'BALANCED';
  }

  const opponentState = getOpponentState(gameState, aiPlayerId);
  const opponentWeaknesses: string[] = [];

  if (minOpponentCards <= 2) {
    opponentWeaknesses.push('Low card count - vulnerable to disruption');
  }

  const overRequestedSuits = Array.from(opponentState.suitRequests.entries())
    .filter(([, count]) => count >= 2)
    .map(([suit]) => suit);

  if (overRequestedSuits.length > 0) {
    opponentWeaknesses.push(
      `Over-requesting suits: ${overRequestedSuits.join(
        ', ',
      )} - likely fishing`,
    );
  }

  const recommendedActions: string[] = [];

  if (allCombos.length > 0) {
    recommendedActions.push(`Execute ${allCombos[0].type.toLowerCase()} combo`);
  }

  if (cuttingCards > 0 && minOpponentCards >= 4) {
    recommendedActions.push('Consider cutting strategy');
  }

  if (riskFactor >= 0.7) {
    recommendedActions.push('Prioritize disruption over value reduction');
  }

  if (phase === 'LATE' && aiCards <= 3) {
    recommendedActions.push('Focus on finishing sequences');
  }

  return {
    phase,
    winProbability: Math.max(0.1, Math.min(0.9, winProbability)),
    threatLevel,
    strategy,
    riskFactor,
    comboOpportunities: allCombos.length,
    opponentWeaknesses,
    recommendedActions,
  };
};

// Maintain backward compatibility
export const getGameAssessment = (gameState: GameState) => {
  const advanced = getAdvancedGameAssessment(gameState);
  return {
    phase: advanced.phase,
    winProbability: advanced.winProbability,
    threatLevel: advanced.threatLevel,
    strategy: advanced.strategy,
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

  const { allPossibleChains } = analyzeSkipChainWithGuidance(
    hand,
    gameState,
    playerId,
  );

  allPossibleChains.forEach((chain) => {
    const actionTypes = chain.cards.map(() => NextActionType.SKIP_TURN);
    let totalValue = 0;

    chain.cards.forEach((card) => {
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
  playerId: string,
): {
  bestChain: SkipChainSequence | null;
  totalDisruptionPower: number;
  strategicValue: number;
} => {
  const { maxChain, recommendation } = analyzeSkipChainWithGuidance(
    hand,
    gameState,
    playerId,
  );

  if (!maxChain) {
    return {
      bestChain: null,
      totalDisruptionPower: 0,
      strategicValue: 0,
    };
  }

  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  let disruptionPower = maxChain.cards.length * 20;

  if (minOpponentCards <= 2) {
    disruptionPower *= 2.5;
  } else if (minOpponentCards <= 5) {
    disruptionPower *= 1.5;
  }

  if (maxChain.cards.length >= 3) {
    disruptionPower *= 1.5;
  }
  if (maxChain.cards.length >= 4) {
    disruptionPower *= 2;
  }

  let strategicValue = disruptionPower;

  strategicValue += maxChain.followUpOptions.length * 10;

  if (maxChain.followUpOptions.length === 0) {
    strategicValue -= 30;
  }

  return {
    bestChain: maxChain,
    totalDisruptionPower: Math.round(disruptionPower),
    strategicValue: Math.round(strategicValue),
  };
};

// Export types for external use
export type {
  SkipChainSequence,
  ComboSequence,
  DrawResult,
  PlayResult,
  DrawPlayContext,
};

// Additional types that might be needed
interface MoveData {
  gameId: string;
  from: string;
  to: string;
  cards: ActionCard[];
  newSuit?: string;
  activePenaltyCount: number;
}
