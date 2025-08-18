// Complete Matatu AI Implementation - Fixed Drawing and Playing Logic
// Now properly implements draw-and-play-if-possible mechanics with suit selection for Aces

import { getNextAction, NextActionType } from '../../../rules/rules';
import {
  canPlayCardWithGuidance,
  validateMoveSequence,
  getAIActionRecommendation,
  PlayabilityResult,
} from './enhanced-card-validator';

// Types based on the documentation
interface Card {
  v: number;
  s: string;
}

interface ActionCard {
  type: 'PLAY' | 'DRAW';
  v: number;
  s: string;
  count?: number;
}

interface GameState {
  gameId: string;
  players: Record<string, PlayerState>;
  userId: string;
  currentTurn: string;
  cuttingCard?: Card;
  deck: Card[];
  playedCards: Card[];
  currentCard: Card;
  chosenSuit?: string;
  activePenaltyCount: number;
  actions: Card[];
  status: string;
}

interface PlayerState {
  hand: Card[];
  penaltyCount: number;
  isReady: boolean;
  score: number;
}

interface MoveData {
  gameId: string;
  from: string;
  to: string;
  cards: ActionCard[];
  newSuit?: string;
  activePenaltyCount: number;
}

interface CardMemory {
  playedCards: Map<string, number>;
  remainingBySuit: Map<string, number>;
  opponentPossibleCards: Set<string>;
}

interface OpponentProfile {
  playStyle: 'AGGRESSIVE' | 'DEFENSIVE' | 'BALANCED' | 'UNKNOWN';
  specialCardTendency: 'EARLY' | 'LATE' | 'BALANCED';
  bluffFrequency: number;
  averageThinkTime: number;
  suitPreferences: Map<string, number>;
}

interface ComboSequence {
  cards: Card[];
  probability: number;
  value: number;
  finishingPotential: number;
  actionTypes: NextActionType[];
}

interface AIMove {
  cards: ActionCard[];
  newSuit?: string;
  reasoning: string;
  confidence: number;
  expectedOutcome: NextActionType;
}

// Constants from documentation
const SUITS = ['H', 'D', 'S', 'C', 'R', 'B'];
const PENALTY_VALUES = [2, 3, 50];
const JOKER_SUITS = ['R', 'B'];
const RED_SUITS = ['H', 'D'];
const BLACK_SUITS = ['S', 'C'];
const SKIP_VALUES = [8, 11];
const ACE_VALUE = 15;
const JOKER_VALUE = 50;
let currentChosenSuit: string | undefined;
let remainingPenalty: number;



// Returns how much penalty this card adds
const getPenaltyValue = (card: Card) => {
  // Example: card values 50 = Draw 5, 51 = Draw 2, etc. Adjust as per your game rules
  if (card.v === 50) return 5;
  if (card.v === 51) return 2;
  if (card.v === 52) return 1;
  // Add more cases for your other penalty cards
  return 0; // non-penalty cards
};

// Checks if a card is a penalty card
// const isPenaltyCard = (card: Card) => getPenaltyValue(card) > 0;

// AI Configuration - Maximum Difficulty
const AI_CONFIG = {
  errorRate: 0.01,
  bluffFrequency: 0.35,
  lookaheadDepth: 5,
  riskTolerance: 0.9,
  adaptationSpeed: 'FAST' as const,
  memoryRetention: 'PERFECT' as const,
};

// Enhanced scoring weights based on NextAction guidance
const SCORING_WEIGHTS = {
  handReduction: 10,
  comboSetup: 15,
  opponentDisruption: 25,
  riskMinimization: 12,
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

// Global AI state (persists across moves)
let cardMemory: CardMemory = {
  playedCards: new Map(),
  remainingBySuit: new Map(),
  opponentPossibleCards: new Set(),
};

let opponentProfile: OpponentProfile = {
  playStyle: 'UNKNOWN',
  specialCardTendency: 'BALANCED',
  bluffFrequency: 0.2,
  averageThinkTime: 2000,
  suitPreferences: new Map(),
};

let moveHistory: Array<{
  gameState: GameState;
  move: MoveData;
  timestamp: number;
  reasoning: string;
}> = [];

// Utility functions
const getCardKey = (card: Card): string => `${card.v}_${card.s}`;

const isJoker = (card: Card): boolean => JOKER_SUITS.includes(card.s);

const isPenaltyCard = (card: Card): boolean =>
  PENALTY_VALUES.includes(card.v) || isJoker(card);

const isSkipCard = (card: Card): boolean => SKIP_VALUES.includes(card.v);

const isAce = (card: Card): boolean => card.v === ACE_VALUE;

const isAceOfSpades = (card: Card): boolean =>
  card.v === ACE_VALUE && card.s === 'S';

const isMasterCard = (card: Card): boolean => isAceOfSpades(card);

const getCardValue = (card: Card): number => {
  if (isJoker(card)) return 50;
  if (card.v === ACE_VALUE) return 15;
  return card.v;
};

// Enhanced drawing logic - Draw and play if possible, checking hand after continues
const drawAndPlayIfPossible = (
  gameState: GameState,
  playerId: string,
  currentCard: Card,
  chosenSuit?: string,
  maxDraws: number = 20,
): ActionCard[] => {
  const actions: ActionCard[] = [];
  let deckIndex = 0;
  let currentPlayingCard = { ...currentCard };
  currentChosenSuit = chosenSuit;
  let sim_hand = [...gameState.players[playerId].hand];
  let continueTurn = true;
  let newSuit: string | undefined;
  remainingPenalty = gameState.activePenaltyCount;

  const isHandlingPenalty = remainingPenalty > 0;
  const actualMaxDraws = isHandlingPenalty
    ? Math.min(maxDraws, remainingPenalty)
    : maxDraws;

  while (continueTurn && deckIndex < actualMaxDraws) {
    continueTurn = false;

    const sim_state = {
      ...gameState,
      currentCard: currentPlayingCard,
      chosenSuit: currentChosenSuit,
      activePenaltyCount: remainingPenalty,
      players: {
        ...gameState.players,
        [playerId]: {
          ...gameState.players[playerId],
          hand: sim_hand,
        },
      },
    };

    const playable_analyses = sim_hand
      .map((card) => ({
        card,
        guidance: canPlayCardWithGuidance(card, sim_state, playerId),
      }))
      .filter(({ guidance }) => guidance.canPlay);

    if (playable_analyses.length > 0) {
      playable_analyses.sort(
        (a, b) =>
          evaluateMoveWithGuidance(b.card, sim_state, playerId) -
          evaluateMoveWithGuidance(a.card, sim_state, playerId),
      );
      const best = playable_analyses[0];

      actions.push({ type: 'PLAY', v: best.card.v, s: best.card.s });

      // ✅ Update penalty if this card is a penalty card
      if (isPenaltyCard(best.card)) {
        remainingPenalty += getPenaltyValue(best.card); // Add penalty to activePenaltyCount
      }

      if (best.card.v === ACE_VALUE) {
        const nextAction = getNextAction({
          prevCard: currentPlayingCard,
          playedCard: best.card,
          selectedSuit: currentChosenSuit,
          isPenaltyActive: remainingPenalty > 0,
          currentPenaltyCount: remainingPenalty,
          nextPlayerPenaltyCount: 0,
        });

        if (nextAction.type === NextActionType.CHOOSE_SUIT) {
          newSuit = selectOptimalSuitForAI(gameState, playerId);
          currentChosenSuit = newSuit;
        }
      }

      // Reduce penalty if card reduces it
      if (best.guidance.nextActionType === NextActionType.REDUCE_PENALTY) {
        remainingPenalty = Math.max(
          0,
          remainingPenalty - getCardValue(best.card),
        );
      }

      sim_hand = sim_hand.filter(
        (c) => !(c.v === best.card.v && c.s === best.card.s),
      );

      currentPlayingCard = { ...best.card };

      if (!isSkipCard(best.card) && !best.guidance.willEndTurn) {
        continueTurn = false;
      } else if (
        isSkipCard(best.card) &&
        !best.guidance.willEndTurn &&
        remainingPenalty === 0
      ) {
        continueTurn = true;
      }
    } else {
      if (deckIndex >= gameState.deck.length) break;
      const drawn = gameState.deck[deckIndex++];
      actions.push({ type: 'DRAW', v: drawn.v, s: drawn.s });
      sim_hand.push(drawn);

      const guidance = canPlayCardWithGuidance(
        drawn,
        { ...sim_state, activePenaltyCount: remainingPenalty },
        playerId,
      );

      if (guidance.canPlay) {
        actions.push({ type: 'PLAY', v: drawn.v, s: drawn.s });

        if (isPenaltyCard(drawn)) {
          remainingPenalty += getPenaltyValue(drawn); // Add penalty for drawn card
        }

        sim_hand = sim_hand.filter(
          (c) => !(c.v === drawn.v && c.s === drawn.s),
        );
        currentPlayingCard = { ...drawn };

        if (drawn.v === ACE_VALUE) {
          const nextAction = getNextAction({
            prevCard: currentPlayingCard,
            playedCard: drawn,
            selectedSuit: currentChosenSuit,
            isPenaltyActive: remainingPenalty > 0,
            currentPenaltyCount: remainingPenalty,
            nextPlayerPenaltyCount: 0,
          });
          if (nextAction.type === NextActionType.CHOOSE_SUIT) {
            newSuit = selectOptimalSuitForAI(gameState, playerId);
            currentChosenSuit = newSuit;
          }
        }

        if (!isSkipCard(drawn)) {
          continueTurn = false;
        } else if (isSkipCard(drawn) && remainingPenalty === 0) {
          continueTurn = true;
        }
      }
    }
  }

  console.log(
    '============actions========================',
    actions,
    'activePenaltyCount:',
    remainingPenalty,
  );
  return actions;
};

// Enhanced penalty handling with proper draw-and-play logic
// Enhanced penalty handling with proper draw-and-play logic
// Enhanced penalty handling with proper draw-and-play logic
const handleActivePenaltyWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const currentPenalty = gameState.activePenaltyCount;

  if (currentPenalty === 0) return null;

  // 1. Check for Ace of Spades (penalty neutralizer)
  const aceOfSpades = hand.find((card) => isAceOfSpades(card));
  if (aceOfSpades) {
    const guidance = canPlayCardWithGuidance(aceOfSpades, gameState, playerId);

    if (
      guidance.canPlay &&
      guidance.nextActionType === NextActionType.END_TURN
    ) {
      return {
        cards: [{ type: 'PLAY', v: aceOfSpades.v, s: aceOfSpades.s }],
        reasoning: `Ace of Spades neutralizes ${currentPenalty} penalty cards completely`,
        confidence: 0.95,
        expectedOutcome: NextActionType.END_TURN,
      };
    }
  }

  // 2. Check for penalty cards that can reduce or transfer
  const penaltyOptions: Array<{ card: Card; guidance: PlayabilityResult }> = [];

  for (const card of hand) {
    if (isPenaltyCard(card)) {
      const guidance = canPlayCardWithGuidance(card, gameState, playerId);
      if (
        guidance.canPlay &&
        (guidance.nextActionType === NextActionType.REDUCE_PENALTY ||
          guidance.nextActionType === NextActionType.TRANSFER_PENALTY)
      ) {
        penaltyOptions.push({ card, guidance });
      }
    }
  }

  // Sort by strategic value
  penaltyOptions.sort(
    (a, b) => b.guidance.strategicValue - a.guidance.strategicValue,
  );

  if (penaltyOptions.length > 0) {
    const bestOption = penaltyOptions[0];
    const { card, guidance } = bestOption;

    const cards: ActionCard[] = [{ type: 'PLAY', v: card.v, s: card.s }];

    // Handle drawing remaining penalty cards if needed
    if (guidance.nextActionType === NextActionType.REDUCE_PENALTY) {
      const remainingPenalty = guidance.penaltyCardsToReduce || 0;

      if (remainingPenalty > 0) {
        // Draw exactly the remaining penalty amount
        for (
          let i = 0;
          i < remainingPenalty && i < gameState.deck.length;
          i++
        ) {
          const drawnCard = gameState.deck[i];
          cards.push({ type: 'DRAW', v: drawnCard.v, s: drawnCard.s });

          // Check if drawn card can be played immediately
          const drawGuidance = canPlayCardWithGuidance(
            drawnCard,
            {
              ...gameState,
              currentCard: card, // After playing the penalty card
              activePenaltyCount: remainingPenalty - i - 1,
            },
            playerId,
          );

          if (drawGuidance.canPlay) {
            cards.push({ type: 'PLAY', v: drawnCard.v, s: drawnCard.s });
          }
        }
      }
    }

    return {
      cards,
      reasoning: guidance.message,
      confidence: 0.8,
      expectedOutcome: guidance.nextActionType,
    };
  }

  // 3. Must draw all penalty cards - FIXED to draw exact penalty amount and play any matching
  const drawActions: ActionCard[] = [];

  // Draw exactly the penalty amount
  for (let i = 0; i < currentPenalty && i < gameState.deck.length; i++) {
    const drawnCard = gameState.deck[i];
    drawActions.push({ type: 'DRAW', v: drawnCard.v, s: drawnCard.s });
  }

  return {
    cards: drawActions,
    reasoning: `No penalty cards available, drawing ${currentPenalty} cards from deck`,
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN,
  };
};

// Enhanced combo detection with NextAction analysis
const detectCombosWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): ComboSequence[] => {
  const combos: ComboSequence[] = [];

  // Skip chain detection
  const skipCards = hand.filter((card) => isSkipCard(card));
  if (skipCards.length >= 2) {
    const skipCombo = analyzeSkipChainWithGuidance(
      skipCards,
      gameState,
      playerId,
    );
    if (skipCombo) combos.push(skipCombo);
  }

  // Penalty stack detection
  const penaltyCards = hand.filter((card) => isPenaltyCard(card));
  if (penaltyCards.length >= 2) {
    const penaltyCombo = analyzePenaltyStackWithGuidance(
      penaltyCards,
      gameState,
      playerId,
    );
    if (penaltyCombo) combos.push(penaltyCombo);
  }

  // Suit run detection
  SUITS.forEach((suit) => {
    const suitCards = hand
      .filter((card) => card.s === suit)
      .sort((a, b) => a.v - b.v);
    if (suitCards.length >= 3) {
      const suitCombo = analyzeSuitRunWithGuidance(
        suitCards,
        gameState,
        playerId,
      );
      if (suitCombo) combos.push(suitCombo);
    }
  });

  return combos.sort((a, b) => b.value - a.value);
};

const analyzeSkipChainWithGuidance = (
  skipCards: Card[],
  gameState: GameState,
  playerId: string,
): ComboSequence | null => {
  const actionTypes: NextActionType[] = [];
  const validSkips: Card[] = [];
  let totalValue = 0;

  for (const card of skipCards) {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    if (
      guidance.canPlay &&
      guidance.nextActionType === NextActionType.SKIP_TURN
    ) {
      validSkips.push(card);
      actionTypes.push(guidance.nextActionType);
      totalValue += guidance.strategicValue;
    }
  }

  if (validSkips.length < 2) return null;

  const probability = calculateChainProbabilityWithGuidance(
    validSkips,
    gameState,
    playerId,
  );
  const finishingPotential = validSkips.length >= 3 ? 100 : 50;

  return {
    cards: validSkips,
    probability,
    value: totalValue,
    finishingPotential,
    actionTypes,
  };
};

const analyzePenaltyStackWithGuidance = (
  penaltyCards: Card[],
  gameState: GameState,
  playerId: string,
): ComboSequence | null => {
  const actionTypes: NextActionType[] = [];
  const validPenalties: Card[] = [];
  let totalValue = 0;

  for (const card of penaltyCards) {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    if (
      guidance.canPlay &&
      (guidance.nextActionType === NextActionType.TRANSFER_PENALTY ||
        guidance.nextActionType === NextActionType.REDUCE_PENALTY)
    ) {
      validPenalties.push(card);
      actionTypes.push(guidance.nextActionType);
      totalValue += guidance.strategicValue;
    }
  }

  if (validPenalties.length < 2) return null;

  const probability = calculateChainProbabilityWithGuidance(
    validPenalties,
    gameState,
    playerId,
  );
  const finishingPotential = 20; // Defensive combo

  return {
    cards: validPenalties,
    probability,
    value: totalValue,
    finishingPotential,
    actionTypes,
  };
};

const analyzeSuitRunWithGuidance = (
  suitCards: Card[],
  gameState: GameState,
  playerId: string,
): ComboSequence | null => {
  const actionTypes: NextActionType[] = [];
  const validCards: Card[] = [];
  let totalValue = 0;

  for (const card of suitCards) {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    if (guidance.canPlay) {
      validCards.push(card);
      actionTypes.push(guidance.nextActionType);
      totalValue += guidance.strategicValue;
    }
  }

  if (validCards.length < 3) return null;

  const probability = calculateChainProbabilityWithGuidance(
    validCards,
    gameState,
    playerId,
  );
  const finishingPotential = validCards.length >= 4 ? 80 : 40;

  return {
    cards: validCards,
    probability,
    value: totalValue,
    finishingPotential,
    actionTypes,
  };
};

const calculateChainProbabilityWithGuidance = (
  cards: Card[],
  gameState: GameState,
  playerId: string,
): number => {
  if (cards.length === 0) return 0;

  let probability = 1;
  for (const card of cards) {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    if (!guidance.canPlay) {
      probability *= 0.1; // Heavy penalty for invalid moves
    } else {
      // Bonus for beneficial action types
      const actionBonus =
        SCORING_WEIGHTS.actionTypeBonus[guidance.nextActionType] || 0;
      probability *= Math.min(1.0, 0.8 + actionBonus / 100);
    }
  }

  return probability;
};

// Enhanced move evaluation with NextAction guidance
const evaluateMoveWithGuidance = (
  card: Card,
  gameState: GameState,
  playerId: string,
): number => {
  const guidance = canPlayCardWithGuidance(card, gameState, playerId);

  if (!guidance.canPlay) return -1000; // Invalid moves get heavily penalized

  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);

  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  let score = guidance.strategicValue; // Start with the guidance strategic value

  // Base value for playing vs drawing
  score += SCORING_WEIGHTS.handReduction;

  // Action type bonus
  score += SCORING_WEIGHTS.actionTypeBonus[guidance.nextActionType] || 0;

  // Specific bonuses based on guidance flags
  if (guidance.willTransferPenalty) {
    score += guidance.penaltyCardsToTransfer * 5;
  }

  if (guidance.willReducePenalty) {
    const reductionValue =
      gameState.activePenaltyCount - guidance.penaltyCardsToReduce;
    score += reductionValue * 3;
  }

  if (guidance.requiresSuitChoice && !guidance.isLastCard) {
    score += SCORING_WEIGHTS.aceControlValue;

    // Bonus for dead suit manipulation potential
    const deadSuits = findDeadSuits(gameState);
    if (deadSuits.length > 0) {
      score += SCORING_WEIGHTS.aceControlValue * 0.8;
    }
  }

  if (guidance.willSkipNextTurn) {
    // High value if opponent is close to winning
    if (minOpponentCards <= 2) {
      score += SCORING_WEIGHTS.opponentDisruption * 2;
    } else {
      score += SCORING_WEIGHTS.skipChainPotential;
    }
  }

  // Finishing potential
  if (guidance.isLastCard) {
    score += SCORING_WEIGHTS.finishingPotential * 2;
  }

  // Phase-specific adjustments
  if (phase === 'EARLY') {
    score += SCORING_WEIGHTS.handReduction * 1.5;
    score += SCORING_WEIGHTS.valueReduction * 1.5;
  } else if (phase === 'LATE') {
    score += SCORING_WEIGHTS.finishingPotential * 2;
    score += SCORING_WEIGHTS.opponentDisruption * 2;
  }

  // Risk assessment
  const riskPenalty = assessCardRisk(card, gameState);
  score -= riskPenalty * SCORING_WEIGHTS.riskMinimization;

  return score;
};

// Enhanced Ace strategy with NextAction guidance
const planAceStrategyWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const aces = hand.filter((card) => isAce(card));
  if (aces.length === 0) return null;

  const isPenaltyActive = gameState.activePenaltyCount > 0;
  const aceOfSpades = aces.find((ace) => isAceOfSpades(ace));

  // Check Ace of Spades for penalty neutralization
  if (isPenaltyActive && aceOfSpades) {
    const guidance = canPlayCardWithGuidance(aceOfSpades, gameState, playerId);

    if (
      guidance.canPlay &&
      guidance.nextActionType === NextActionType.END_TURN
    ) {
      return {
        cards: [{ type: 'PLAY', v: aceOfSpades.v, s: aceOfSpades.s }],
        reasoning: 'Ace of Spades neutralizes active penalty completely',
        confidence: 0.95,
        expectedOutcome: NextActionType.END_TURN,
      };
    }
  }

  // Find best Ace for suit selection (if no penalty active)
  if (!isPenaltyActive) {
    for (const ace of aces) {
      const guidance = canPlayCardWithGuidance(ace, gameState, playerId);

      if (
        guidance.canPlay &&
        guidance.nextActionType === NextActionType.CHOOSE_SUIT
      ) {
        let newSuit: string | undefined;

        if (guidance.requiresSuitChoice) {
          newSuit = selectOptimalSuitForAI(gameState, playerId);
        }

        return {
          cards: [{ type: 'PLAY', v: ace.v, s: ace.s }],
          newSuit,
          reasoning: `Ace for strategic suit control${
            newSuit ? ` requesting ${newSuit}` : ''
          }`,
          confidence: 0.85,
          expectedOutcome: NextActionType.CHOOSE_SUIT,
        };
      }
    }
  }

  // Fallback: use any Ace that can be played
  for (const ace of aces) {
    const guidance = canPlayCardWithGuidance(ace, gameState, playerId);
    if (guidance.canPlay) {
      let newSuit: string | undefined;
      if (guidance.requiresSuitChoice && !guidance.isLastCard) {
        newSuit = selectOptimalSuitForAI(gameState, playerId);
      }
      return {
        cards: [{ type: 'PLAY', v: ace.v, s: ace.s }],
        newSuit,
        reasoning:
          'Ace for hand value reduction' +
          (newSuit ? `, requesting ${newSuit}` : ''),
        confidence: 0.7,
        expectedOutcome: guidance.nextActionType,
      };
    }
  }

  return null;
};

// Enhanced skip chain planning with proper draw-and-play follow-up
const planSkipChainWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const skipCards = hand.filter((card) => isSkipCard(card));
  if (skipCards.length === 0) return null;

  // Find the best skip card to play
  let bestSkipCard: Card | null = null;
  let bestGuidance: PlayabilityResult | null = null;
  let bestScore = -1;

  for (const skipCard of skipCards) {
    const guidance = canPlayCardWithGuidance(skipCard, gameState, playerId);
    if (
      guidance.canPlay &&
      guidance.nextActionType === NextActionType.SKIP_TURN
    ) {
      const score = evaluateMoveWithGuidance(skipCard, gameState, playerId);
      if (score > bestScore) {
        bestScore = score;
        bestSkipCard = skipCard;
        bestGuidance = guidance;
      }
    }
  }

  if (!bestSkipCard || !bestGuidance) return null;

  const cards: ActionCard[] = [
    { type: 'PLAY', v: bestSkipCard.v, s: bestSkipCard.s },
  ];

  // After playing skip card, check if AI can continue playing or must draw
  const remainingHand = hand.filter(
    (card) => !(card.v === bestSkipCard.v && card.s === bestSkipCard.s),
  );

  // Simulate the game state after playing the skip card
  const simulatedState = {
    ...gameState,
    currentCard: bestSkipCard,
    chosenSuit: undefined,
    players: {
      ...gameState.players,
      [playerId]: {
        ...gameState.players[playerId],
        hand: remainingHand,
      },
    },
  };

  // Check what can be played after the skip
  const playableAfterSkip = remainingHand.filter((card) => {
    const guidance = canPlayCardWithGuidance(card, simulatedState, playerId);
    return guidance.canPlay;
  });

  if (playableAfterSkip.length === 0) {
    // No cards can be played after skip, use draw-and-play logic
    const drawActions = drawAndPlayIfPossible(
      simulatedState,
      playerId,
      bestSkipCard,
    );
    cards.push(...drawActions);

    return {
      cards,
      reasoning: `Skip card (${bestSkipCard.v} of ${bestSkipCard.s}) to disrupt opponent, then draw and play matching cards`,
      confidence: 0.85,
      expectedOutcome: NextActionType.SKIP_TURN,
    };
  } else {
    // AI can continue playing - find the best follow-up card
    const scoredCards = playableAfterSkip.map((card) => ({
      card,
      score: evaluateMoveWithGuidance(card, simulatedState, playerId),
    }));

    scoredCards.sort((a, b) => b.score - a.score);
    const bestFollowUp = scoredCards[0].card;

    cards.push({ type: 'PLAY', v: bestFollowUp.v, s: bestFollowUp.s });

    return {
      cards,
      reasoning: `Skip card (${bestSkipCard.v} of ${bestSkipCard.s}) to disrupt opponent, then continue with ${bestFollowUp.v} of ${bestFollowUp.s}`,
      confidence: 0.85,
      expectedOutcome: NextActionType.SKIP_TURN,
    };
  }
};

// Enhanced finishing sequence planning with NextAction guidance
const planFinishingSequenceWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  if (hand.length > 3) return null; // Only for endgame

  // Get AI recommendation for best move
  const playableCards = hand.filter((card) => {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    return guidance.canPlay;
  });

  if (playableCards.length === 0) return null;

  const recommendation = getAIActionRecommendation(
    playableCards,
    gameState,
    playerId,
  );

  if (!recommendation.recommendedCard) return null;

  const card = recommendation.recommendedCard;
  const guidance = canPlayCardWithGuidance(card, gameState, playerId);

  let newSuit: string | undefined;
  if (guidance.requiresSuitChoice && !guidance.isLastCard) {
    newSuit = selectOptimalSuitForAI(gameState, playerId);
  }

  return {
    cards: [{ type: 'PLAY', v: card.v, s: card.s }],
    newSuit,
    reasoning: recommendation.recommendedSuit
      ? `${recommendation.reasoning}, selecting ${newSuit} as optimal suit`
      : recommendation.reasoning,
    confidence: 0.85,
    expectedOutcome: guidance.nextActionType,
  };
};

// Enhanced emergency disruption with proper follow-up logic
const planEmergencyDisruptionWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  // Only trigger emergency if opponent is very close to winning
  if (minOpponentCards > 2) return null;

  // Prioritize skip cards for emergency disruption
  const skipCards = hand.filter((card) => isSkipCard(card));
  if (skipCards.length > 0) {
    const skipMove = planSkipChainWithGuidance(hand, gameState, playerId);
    if (skipMove) return skipMove;
  }

  // Look for other disruptive cards
  const disruptiveCards = hand.filter((card) => {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    return (
      guidance.canPlay &&
      (guidance.willTransferPenalty || guidance.requiresSuitChoice)
    );
  });

  if (disruptiveCards.length === 0) return null;

  // Sort by disruption potential
  const scoredCards = disruptiveCards.map((card) => ({
    card,
    guidance: canPlayCardWithGuidance(card, gameState, playerId),
    score: evaluateMoveWithGuidance(card, gameState, playerId),
  }));

  scoredCards.sort((a, b) => b.score - a.score);
  const bestCard = scoredCards[0];

  let newSuit: string | undefined;
  if (bestCard.guidance.requiresSuitChoice && !bestCard.guidance.isLastCard) {
    const deadSuits = findDeadSuits(gameState);
    newSuit =
      deadSuits.length > 0
        ? deadSuits[0]
        : selectOptimalSuitForAI(gameState, playerId);
  }

  return {
    cards: [{ type: 'PLAY', v: bestCard.card.v, s: bestCard.card.s }],
    newSuit,
    reasoning:
      `Emergency disruption: ${bestCard.guidance.message}` +
      (newSuit ? `, selecting ${newSuit}` : ''),
    confidence: 0.8,
    expectedOutcome: bestCard.guidance.nextActionType,
  };
};

// Enhanced regular move selection with proper draw-and-play logic
const selectBestRegularMoveWithGuidance = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): AIMove | null => {
  const playableCards = hand.filter((card) => {
    const guidance = canPlayCardWithGuidance(card, gameState, playerId);
    return guidance.canPlay;
  });

  if (playableCards.length > 0) {
    // Score each playable card using enhanced evaluation
    const scoredCards = playableCards.map((card) => ({
      card,
      guidance: canPlayCardWithGuidance(card, gameState, playerId),
      score: evaluateMoveWithGuidance(card, gameState, playerId),
    }));

    // Add controlled randomization (1% error rate)
    const shouldMakeError = Math.random() < AI_CONFIG.errorRate;
    if (shouldMakeError && scoredCards.length > 1) {
      scoredCards.sort((a, b) => b.score - a.score);
      const secondBest = scoredCards[1];
      return createMoveFromCard(secondBest, gameState, playerId, hand);
    }

    // Select best move
    const bestMove = scoredCards.reduce((best, current) =>
      current.score > best.score ? current : best,
    );

    return createMoveFromCard(bestMove, gameState, playerId, hand);
  }

  // No playable cards - use draw-and-play logic
  const drawActions = drawAndPlayIfPossible(
    gameState,
    playerId,
    gameState.currentCard,
    gameState.chosenSuit,
  );

  let newSuit: string | undefined;
  if (
    drawActions.length > 0 &&
    drawActions[drawActions.length - 1].type === 'PLAY'
  ) {
    const lastPlayed = drawActions[drawActions.length - 1];
    if (
      lastPlayed.v === ACE_VALUE &&
      gameState.players[playerId].hand.length > 1
    ) {
      newSuit =
        (drawActions as any).newSuit ||
        selectOptimalSuitForAI(gameState, playerId);
    }
  }

  return {
    cards:
      drawActions.length > 0
        ? drawActions
        : [
            {
              type: 'DRAW',
              v: 2, // Fallback if deck is empty (shouldn't happen)
              s: 'H',
              count: 1,
            },
          ],
    newSuit,
    reasoning:
      'No valid plays available, drawing cards and playing any that match' +
      (newSuit ? `, selecting ${newSuit}` : ''),
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN,
  };
};

// Helper function to create a move from a selected card, with proper draw-and-play handling
const createMoveFromCard = (
  moveData: { card: Card; guidance: PlayabilityResult; score: number },
  gameState: GameState,
  playerId: string,
  fullHand: Card[],
): AIMove => {
  const { card, guidance } = moveData;

  // Check if this is a skip card
  if (guidance.nextActionType === NextActionType.SKIP_TURN) {
    // Handle skip card with proper follow-up logic
    const cards: ActionCard[] = [{ type: 'PLAY', v: card.v, s: card.s }];

    // Simulate state after playing skip card
    const remainingHand = fullHand.filter(
      (handCard) => !(handCard.v === card.v && handCard.s === card.s),
    );

    const simulatedState = {
      ...gameState,
      currentCard: card, // Current card becomes the skip card
      chosenSuit: undefined,
      players: {
        ...gameState.players,
        [playerId]: {
          ...gameState.players[playerId],
          hand: remainingHand,
        },
      },
    };

    // Check what can be played after the skip
    const playableAfterSkip = remainingHand.filter((handCard) => {
      const afterGuidance = canPlayCardWithGuidance(
        handCard,
        simulatedState,
        playerId,
      );
      return afterGuidance.canPlay;
    });

    if (playableAfterSkip.length === 0) {
      // Must draw after skip - use draw-and-play logic
      const drawActions = drawAndPlayIfPossible(simulatedState, playerId, card);

      cards.push(...drawActions);

      return {
        cards,
        reasoning: `Skip card (${card.v} of ${card.s}), then draw and play matching cards`,
        confidence: 0.8,
        expectedOutcome: NextActionType.SKIP_TURN,
      };
    } else {
      // Can continue playing
      const scoredFollowUps = playableAfterSkip.map((followCard) => ({
        card: followCard,
        score: evaluateMoveWithGuidance(followCard, simulatedState, playerId),
      }));

      scoredFollowUps.sort((a, b) => b.score - a.score);
      const bestFollowUp = scoredFollowUps[0].card;

      cards.push({ type: 'PLAY', v: bestFollowUp.v, s: bestFollowUp.s });

      return {
        cards,
        reasoning: `Skip card (${card.v} of ${card.s}), then continue with ${bestFollowUp.v} of ${bestFollowUp.s}`,
        confidence: 0.8,
        expectedOutcome: NextActionType.SKIP_TURN,
      };
    }
  }

  // Regular non-skip card
  let newSuit: string | undefined;
  if (guidance.requiresSuitChoice && !guidance.isLastCard) {
    newSuit = selectOptimalSuitForAI(gameState, playerId);
  }

  return {
    cards: [{ type: 'PLAY', v: card.v, s: card.s }],
    newSuit,
    reasoning: guidance.message + (newSuit ? `, selecting ${newSuit}` : ''),
    confidence: 0.8,
    expectedOutcome: guidance.nextActionType,
  };
};

const getGamePhase = (
  gameState: GameState,
  playerId: string,
): 'EARLY' | 'MID' | 'LATE' => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponentHands = Object.values(gameState.players)
    .filter((p) => p !== gameState.players[playerId])
    .map((p) => p.hand.length);

  const minOpponentCards = Math.min(...opponentHands);

  if (aiHand.length > 10 || minOpponentCards > 10) return 'EARLY';
  if (aiHand.length <= 3 || minOpponentCards <= 3) return 'LATE';
  return 'MID';
};

// Helper functions
const selectOptimalSuitForAI = (
  gameState: GameState,
  playerId: string,
): string => {
  const playerHand = gameState.players[playerId]?.hand || [];
  const suitCounts = new Map<string, number>();
  const suitValues = new Map<string, number>();

  // Count cards and values by suit (excluding jokers and aces)
  playerHand.forEach((card) => {
    if (!JOKER_SUITS.includes(card.s) && card.v !== ACE_VALUE) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);
      suitValues.set(card.s, (suitValues.get(card.s) || 0) + card.v);
    }
  });

  // Check for dead suits to exploit
  const deadSuits = findDeadSuits(gameState);
  const shouldBluff = Math.random() < AI_CONFIG.bluffFrequency;

  if (shouldBluff && deadSuits.length > 0) {
    return deadSuits[Math.floor(Math.random() * deadSuits.length)];
  }

  // Find AI's strongest suit
  let bestSuit = 'H';
  let bestScore = 0;

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const count = suitCounts.get(suit) || 0;
    const value = suitValues.get(suit) || 0;
    const score = count * 3 + value / 50; // Prioritize quantity over value

    if (score > bestScore) {
      bestScore = score;
      bestSuit = suit;
    }
  });

  return bestSuit;
};

const findDeadSuits = (gameState: GameState): string[] => {
  const deadSuits: string[] = [];

  SUITS.forEach((suit) => {
    if (JOKER_SUITS.includes(suit)) return; // Skip joker suits

    const remaining = cardMemory.remainingBySuit.get(suit) || 0;
    const totalSuit = 13; // Standard suit has 13 cards

    // Consider suit dead if less than 20% remains
    if (remaining / totalSuit < 0.2) {
      deadSuits.push(suit);
    }
  });

  return deadSuits;
};

const assessCardRisk = (card: Card, gameState: GameState): number => {
  let risk = 0;

  // High value card risk
  const cardValue = getCardValue(card);
  if (cardValue >= 10) {
    risk += cardValue / 15;
  }

  // Cutting card risk
  if (
    gameState.cuttingCard &&
    getCardKey(card) === getCardKey(gameState.cuttingCard)
  ) {
    const remainingDeck = gameState.deck.length;
    if (remainingDeck < 10) {
      risk += 2; // High risk with small deck
    } else {
      risk += 0.5; // Moderate risk
    }
  }

  return risk;
};

const updateCardMemory = (gameState: GameState): void => {
  cardMemory.playedCards.clear();
  cardMemory.remainingBySuit.clear();

  // Count played cards
  gameState.playedCards.forEach((card) => {
    const key = getCardKey(card);
    cardMemory.playedCards.set(key, (cardMemory.playedCards.get(key) || 0) + 1);
  });

  // Calculate remaining cards by suit
  SUITS.forEach((suit) => {
    const totalInSuit = JOKER_SUITS.includes(suit) ? 2 : 13;
    const playedInSuit = gameState.playedCards.filter(
      (card) => card.s === suit,
    ).length;
    const inHands = Object.values(gameState.players)
      .flatMap((p) => p.hand)
      .filter((card) => card.s === suit).length;

    cardMemory.remainingBySuit.set(suit, totalInSuit - playedInSuit - inHands);
  });
};

const updateOpponentProfile = (gameState: GameState): void => {
  const recentCards = gameState.playedCards.slice(-5);

  recentCards.forEach((card) => {
    const currentPref = opponentProfile.suitPreferences.get(card.s) || 0;
    opponentProfile.suitPreferences.set(card.s, currentPref + 1);

    if (isPenaltyCard(card) || isSkipCard(card)) {
      const phase = getGamePhase(gameState, gameState.currentTurn);
      if (phase === 'EARLY') {
        opponentProfile.specialCardTendency = 'EARLY';
      } else if (phase === 'LATE') {
        opponentProfile.specialCardTendency = 'LATE';
      }
    }
  });
};

const createMoveData = (
  gameState: GameState,
  aiMove: AIMove,
  playerId: string,
): MoveData => {
  const opponentId =
    Object.keys(gameState.players).find((id) => id !== playerId) || 'opponent';

  return {
    gameId: gameState.gameId,
    from: playerId,
    to: opponentId,
    cards: aiMove.cards,
    newSuit: aiMove.newSuit || currentChosenSuit,
    activePenaltyCount: calculateNewPenaltyCount(aiMove, gameState) || remainingPenalty || 0,
  };
};

const calculateNewPenaltyCount = (
  aiMove: AIMove,
  gameState: GameState,
): number => {
  // For penalty transfers, the penalty count should come from the AI move's reasoning
  if (aiMove.expectedOutcome === NextActionType.TRANSFER_PENALTY) {
    // Maintain current count for transfers
    return gameState.activePenaltyCount;
  }

  if (aiMove.expectedOutcome === NextActionType.REDUCE_PENALTY) {
    const drawCards = aiMove.cards.filter(
      (card) => card.type === 'DRAW',
    ).length;
    return Math.max(0, gameState.activePenaltyCount - drawCards);
  }

  if (aiMove.expectedOutcome === NextActionType.END_TURN) {
    return 0; // Turn ends, penalty cleared
  }

  // For all other cases, maintain the current penalty count
  return gameState.activePenaltyCount;
};

// Updated shouldExecuteSkipChain to be more aggressive when opponent is close to winning
const shouldExecuteSkipChain = (
  gameState: GameState,
  playerId: string,
): boolean => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const phase = getGamePhase(gameState, playerId);

  // Always execute skip chains if opponent has 2 or fewer cards
  if (minOpponentCards <= 2) return true;

  // Execute in late game
  if (phase === 'LATE') return true;

  // Execute if opponent has significantly fewer cards
  const aiCards = gameState.players[playerId]?.hand.length || 0;
  if (minOpponentCards < aiCards - 3) return true;

  return false;
};

// Validation function to ensure move follows NextAction requirements
const validateAIMove = (
  aiMove: AIMove,
  gameState: GameState,
  playerId: string,
): boolean => {
  if (aiMove.cards.length === 0) return false;

  let currentState = { ...gameState };

  for (let i = 0; i < aiMove.cards.length; i++) {
    const actionCard = aiMove.cards[i];

    if (actionCard.type === 'PLAY') {
      const card = { v: actionCard.v, s: actionCard.s };
      const guidance = canPlayCardWithGuidance(card, currentState, playerId);

      if (!guidance.canPlay) {
        console.warn(
          `Invalid play detected: ${card.v} of ${card.s}`,
          guidance.message,
        );
        return false;
      }

      // Update state for next card validation
      currentState.currentCard = card;
      if (guidance.requiresSuitChoice && aiMove.newSuit) {
        currentState.chosenSuit = aiMove.newSuit;
      }

      // If this card requires ending turn, no more actions should follow
      if (guidance.willEndTurn && i < aiMove.cards.length - 1) {
        console.warn(
          `Card ends turn but more actions follow: ${card.v} of ${card.s}`,
        );
        return false;
      }
    }
    // DRAW actions don't need validation as they're always valid
  }

  return true;
};

// Main decision function with enhanced draw-and-play logic
const makeDecisionWithGuidance = (
  gameState: GameState,
  playerId: string,
): AIMove => {
  // Update internal models
  updateCardMemory(gameState);
  updateOpponentProfile(gameState);

  const aiHand = gameState.players[playerId]?.hand || [];
  const isPenaltyActive = gameState.activePenaltyCount > 0;

  // 1. Handle active penalties first
  if (isPenaltyActive) {
    const penaltyMove = handleActivePenaltyWithGuidance(
      aiHand,
      gameState,
      playerId,
    );
    if (penaltyMove) return penaltyMove;
  }

  // 2. Emergency disruption if opponent about to win (prioritize skip cards)
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  if (minOpponentCards <= 2) {
    const emergencyMove = planEmergencyDisruptionWithGuidance(
      aiHand,
      gameState,
      playerId,
    );
    if (emergencyMove) return emergencyMove;
  }

  const phase = getGamePhase(gameState, playerId);

  // 3. Endgame finishing strategy
  if (phase === 'LATE' && aiHand.length <= 3) {
    const finishingMove = planFinishingSequenceWithGuidance(
      aiHand,
      gameState,
      playerId,
    );
    if (finishingMove) return finishingMove;
  }

  // 4. Check for skip chain opportunities
  if (shouldExecuteSkipChain(gameState, playerId)) {
    const skipChain = planSkipChainWithGuidance(aiHand, gameState, playerId);
    if (skipChain) return skipChain;
  }

  // 5. Ace strategy
  const aceStrategy = planAceStrategyWithGuidance(aiHand, gameState, playerId);
  if (aceStrategy && shouldUseAce(gameState, playerId)) {
    return aceStrategy;
  }

  // 6. Regular move selection (includes draw-and-play logic)
  const regularMove = selectBestRegularMoveWithGuidance(
    aiHand,
    gameState,
    playerId,
  );
  if (regularMove) return regularMove;

  // 7. Final fallback (shouldn't reach here with proper draw-and-play logic)
  return {
    cards: [
      {
        type: 'DRAW',
        v: 2,
        s: 'H',
        count: 1,
      },
    ],
    reasoning:
      'Emergency fallback - this should not happen with proper draw-and-play logic',
    confidence: 0.1,
    expectedOutcome: NextActionType.END_TURN,
  };
};

const shouldUseAce = (gameState: GameState, playerId: string): boolean => {
  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const deadSuits = findDeadSuits(gameState);
  const isPenaltyActive = gameState.activePenaltyCount > 0;

  return (
    isPenaltyActive ||
    deadSuits.length > 0 ||
    phase === 'LATE' ||
    aiHand.length <= 5
  );
};

// Main AI function with validation and enhanced draw-and-play logic
export const handleAIMove = async (gameState: GameState): Promise<MoveData> => {
  const aiPlayerId = gameState.currentTurn;

  if (!gameState.players[aiPlayerId]) {
    throw new Error(`Invalid AI player ID: ${aiPlayerId}`);
  }

  const aiHand = gameState.players[aiPlayerId].hand;
  const complexity = getMoveComplexity(aiHand, gameState);
  const thinkingTime = calculateThinkingTime(gameState, complexity);

  // Simulate thinking time
  await new Promise((resolve) => setTimeout(resolve, thinkingTime));

  let aiMove = makeDecisionWithGuidance(gameState, aiPlayerId);

  // Validate the move
  if (!validateAIMove(aiMove, gameState, aiPlayerId)) {
    console.warn('AI move failed validation, falling back to draw-and-play');

    // Fallback to draw-and-play logic
    const drawActions = drawAndPlayIfPossible(
      gameState,
      aiPlayerId,
      gameState.currentCard,
      gameState.chosenSuit,
    );

    let newSuit: string | undefined;
    if (
      drawActions.length > 0 &&
      drawActions[drawActions.length - 1].type === 'PLAY'
    ) {
      const lastPlayed = drawActions[drawActions.length - 1];
      const simHand = [...gameState.players[aiPlayerId].hand];
      if (lastPlayed.v === ACE_VALUE && simHand.length > 1) {
        newSuit =
          (drawActions as any).newSuit ||
          selectOptimalSuitForAI(gameState, aiPlayerId);
      }
    }

    aiMove = {
      cards:
        drawActions.length > 0
          ? drawActions
          : [
              {
                type: 'DRAW',
                v: 2, // Emergency fallback
                s: 'H',
                count: 1,
              },
            ],
      newSuit,
      reasoning:
        'Fallback: drawing cards and playing any that match' +
        (newSuit ? `, selecting ${newSuit}` : ''),
      confidence: 0.3,
      expectedOutcome: newSuit
        ? NextActionType.CHOOSE_SUIT
        : NextActionType.END_TURN,
    };
  }

  const moveData = createMoveData(gameState, aiMove, aiPlayerId);

  const { moveTimeout, waitTimeout, ...cleanGame } = gameState;

  // Log move for debugging
  moveHistory.push({
    gameState: JSON.parse(JSON.stringify(cleanGame)),
    move: moveData,
    timestamp: Date.now(),
    reasoning: aiMove.reasoning,
  });

  currentChosenSuit = undefined;
  return moveData;
};

const getMoveComplexity = (hand: Card[], gameState: GameState): number => {
  let complexity = 0;

  complexity += hand.length / 20;

  const specialCards = hand.filter(
    (card) => isSkipCard(card) || isAce(card) || isPenaltyCard(card),
  );
  complexity += specialCards.length / 10;

  if (gameState.activePenaltyCount > 0) {
    complexity += 0.5;
  }

  const phase = getGamePhase(gameState, gameState.currentTurn);
  if (phase === 'LATE') {
    complexity += 0.3;
  }

  return Math.min(complexity, 1);
};

const calculateThinkingTime = (
  gameState: GameState,
  moveComplexity: number,
): number => {
  const baseTime = 1000;
  const complexityMultiplier = moveComplexity * 500;
  const randomVariation = Math.random() * 1000;

  const phase = getGamePhase(gameState, gameState.currentTurn);
  const phaseMultiplier = phase === 'LATE' ? 1.5 : 1;

  return Math.min(
    baseTime + complexityMultiplier * phaseMultiplier + randomVariation,
    4000,
  );
};

// Reset function for new games
export const resetAI = (): void => {
  cardMemory = {
    playedCards: new Map(),
    remainingBySuit: new Map(),
    opponentPossibleCards: new Set(),
  };

  opponentProfile = {
    playStyle: 'UNKNOWN',
    specialCardTendency: 'BALANCED',
    bluffFrequency: 0.2,
    averageThinkTime: 2000,
    suitPreferences: new Map(),
  };

  moveHistory = [];
};

// Get AI assessment of current game state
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

  // Calculate win probability based on hand sizes and special cards
  const specialCards = aiHand.filter(
    (card) => isSkipCard(card) || isAce(card),
  ).length;

  let winProbability = 0.5; // Base 50%

  if (aiCards < minOpponentCards) {
    winProbability += 0.2; // Ahead bonus
  } else if (aiCards > minOpponentCards + 2) {
    winProbability -= 0.2; // Behind penalty
  }

  winProbability += (specialCards / Math.max(aiCards, 1)) * 0.3; // Special card bonus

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

// Advanced combo analyzer for complex sequences - Enhanced with NextAction guidance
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

  // Analyze skip chains with NextAction guidance
  const skipCards = hand.filter((card) => isSkipCard(card));
  for (let i = 2; i <= skipCards.length; i++) {
    const chain = skipCards.slice(0, i);
    const actionTypes: NextActionType[] = [];

    // Check if all cards in chain can be played with SKIP_TURN action
    const allValid = chain.every((card) => {
      const guidance = canPlayCardWithGuidance(card, gameState, playerId);
      if (
        guidance.canPlay &&
        guidance.nextActionType === NextActionType.SKIP_TURN
      ) {
        actionTypes.push(guidance.nextActionType);
        return true;
      }
      return false;
    });

    if (allValid) {
      const probability = calculateChainProbabilityWithGuidance(
        chain,
        gameState,
        playerId,
      );
      if (probability > 0.5) {
        skipChains.push({
          cards: chain,
          probability,
          value: i * SCORING_WEIGHTS.skipChainPotential,
          finishingPotential: i >= 3 ? 90 : 60,
          actionTypes,
        });
      }
    }
  }

  // Analyze penalty stacks with NextAction guidance
  const penaltyCards = hand.filter((card) => isPenaltyCard(card));
  for (let i = 2; i <= penaltyCards.length; i++) {
    const stack = penaltyCards.slice(0, i);
    const actionTypes: NextActionType[] = [];

    const allValid = stack.every((card) => {
      const guidance = canPlayCardWithGuidance(card, gameState, playerId);
      if (
        guidance.canPlay &&
        (guidance.nextActionType === NextActionType.TRANSFER_PENALTY ||
          guidance.nextActionType === NextActionType.REDUCE_PENALTY)
      ) {
        actionTypes.push(guidance.nextActionType);
        return true;
      }
      return false;
    });

    if (allValid) {
      const probability = calculateChainProbabilityWithGuidance(
        stack,
        gameState,
        playerId,
      );
      if (probability > 0.3) {
        penaltyStacks.push({
          cards: stack,
          probability,
          value: i * SCORING_WEIGHTS.opponentDisruption,
          finishingPotential: 20,
          actionTypes,
        });
      }
    }
  }

  // Analyze suit runs with NextAction guidance
  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const suitCards = hand
      .filter((card) => card.s === suit)
      .sort((a, b) => a.v - b.v);

    if (suitCards.length >= 3) {
      const actionTypes: NextActionType[] = [];

      const allValid = suitCards.every((card) => {
        const guidance = canPlayCardWithGuidance(card, gameState, playerId);
        if (guidance.canPlay) {
          actionTypes.push(guidance.nextActionType);
          return true;
        }
        return false;
      });

      if (allValid) {
        const probability = calculateChainProbabilityWithGuidance(
          suitCards,
          gameState,
          playerId,
        );
        if (probability > 0.4) {
          suitRuns.push({
            cards: suitCards,
            probability,
            value: suitCards.length * SCORING_WEIGHTS.comboSetup,
            finishingPotential: suitCards.length >= 5 ? 70 : 40,
            actionTypes,
          });
        }
      }
    }
  });

  // Analyze finishing sequences (when hand size <= 5) with NextAction guidance
  if (hand.length <= 5) {
    const playableCards = hand.filter((card) => {
      const guidance = canPlayCardWithGuidance(card, gameState, playerId);
      return guidance.canPlay;
    });

    if (playableCards.length >= hand.length - 1) {
      // Try to find a sequence that can finish the game
      const sequenceValidation = validateMoveSequence(
        playableCards,
        gameState,
        playerId,
      );

      if (sequenceValidation.isValid) {
        const actionTypes = sequenceValidation.sequence.map(
          (result) => result.nextActionType,
        );

        finishingSequences.push({
          cards: playableCards,
          probability: 0.8,
          value: SCORING_WEIGHTS.finishingPotential * 2,
          finishingPotential: 100,
          actionTypes,
        });
      }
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
