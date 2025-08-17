// Complete Matatu AI Implementation - Fixed Suit Selection
// Single handleMove function with corrected Ace-only suit selection

import { getNextAction } from '../../../rules/rules';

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

// AI Configuration - Maximum Difficulty
const AI_CONFIG = {
  errorRate: 0.01,
  bluffFrequency: 0.35,
  lookaheadDepth: 5,
  riskTolerance: 0.9,
  adaptationSpeed: 'FAST' as const,
  memoryRetention: 'PERFECT' as const,
};

// Scoring weights for move evaluation
const SCORING_WEIGHTS = {
  handReduction: 10,
  comboSetup: 15,
  opponentDisruption: 25,
  riskMinimization: 12,
  finishingPotential: 30,
  valueReduction: 8,
  skipChainPotential: 20,
  aceControlValue: 18, // Renamed from jokerControlValue
  penaltyNeutralization: 35, // New weight for Ace of Spades penalty neutralization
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

// Fixed: Only Aces can trigger suit selection, not jokers
const canTriggerSuitSelection = (card: Card): boolean => isAce(card);

const isMasterCard = (card: Card): boolean => isAceOfSpades(card);

const getCardValue = (card: Card): number => {
  if (isJoker(card)) return 50;
  if (card.v === ACE_VALUE) return 15;
  return card.v;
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

// Card memory and tracking functions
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
    const totalInSuit = getTotalCardsInSuit(suit);
    const playedInSuit = gameState.playedCards.filter(
      (card) => card.s === suit,
    ).length;
    const inHands = Object.values(gameState.players)
      .flatMap((p) => p.hand)
      .filter((card) => card.s === suit).length;

    cardMemory.remainingBySuit.set(suit, totalInSuit - playedInSuit - inHands);
  });

  // Update opponent possible cards
  updateOpponentPossibleCards(gameState);
};

const getTotalCardsInSuit = (suit: string): number => {
  if (JOKER_SUITS.includes(suit)) return 2; // 2 jokers per color
  return 13; // Standard suit has 13 cards
};

const updateOpponentPossibleCards = (gameState: GameState): void => {
  cardMemory.opponentPossibleCards.clear();

  // Analyze what opponents might have based on their play patterns
  Object.entries(gameState.players).forEach(([id, player]) => {
    // Add probable cards based on game state analysis
    player.hand.forEach(() => {
      SUITS.forEach((suit) => {
        for (let value = 2; value <= 15; value++) {
          const cardKey = `${value}_${suit}`;
          if (!cardMemory.playedCards.has(cardKey)) {
            cardMemory.opponentPossibleCards.add(cardKey);
          }
        }
      });
    });
  });
};

// Opponent modeling functions
const updateOpponentProfile = (gameState: GameState): void => {
  const recentCards = gameState.playedCards.slice(-5); // Last 5 moves

  recentCards.forEach((card) => {
    // Update suit preferences
    const currentPref = opponentProfile.suitPreferences.get(card.s) || 0;
    opponentProfile.suitPreferences.set(card.s, currentPref + 1);

    // Analyze special card usage timing
    if (isPenaltyCard(card) || isSkipCard(card)) {
      const phase = getGamePhase(gameState, gameState.currentTurn);
      if (phase === 'EARLY') {
        opponentProfile.specialCardTendency = 'EARLY';
      } else if (phase === 'LATE') {
        opponentProfile.specialCardTendency = 'LATE';
      }
    }
  });

  // Determine play style based on aggression
  const recentAggression = recentCards.some(
    (card) => isPenaltyCard(card) || isSkipCard(card),
  );

  if (recentAggression) {
    opponentProfile.playStyle = 'AGGRESSIVE';
  } else {
    opponentProfile.playStyle = 'DEFENSIVE';
  }
};

const canPlayCard = (
  card: Card,
  prevCard: Card,
  selectedSuit?: string,
): boolean => {
  const result = getNextAction({
    prevCard,
    playedCard: card,
    selectedSuit,
    isPenaltyActive: false,
    currentPenaltyCount: 0,
    nextPlayerPenaltyCount: 0,
  });

  return result.valid;
};

// Fixed: Ace strategy planning (not joker)
const planAceStrategy = (
  hand: Card[],
  gameState: GameState,
): { card: Card; requestSuit?: string; neutralizesPenalty: boolean } | null => {
  const aces = hand.filter((card) => isAce(card));
  if (aces.length === 0) return null;

  const isPenaltyActive = gameState.activePenaltyCount > 0;
  const aceOfSpades = aces.find(ace => isAceOfSpades(ace));
  
  // Prioritize Ace of Spades if penalty is active
  if (isPenaltyActive && aceOfSpades) {
    return { 
      card: aceOfSpades, 
      neutralizesPenalty: true,
      // No suit selection when neutralizing penalty
    };
  }

  // Choose best non-Spades Ace for suit selection (if no penalty)
  if (!isPenaltyActive) {
    const nonSpadesAces = aces.filter(ace => !isAceOfSpades(ace));
    const bestAce = nonSpadesAces.length > 0 ? nonSpadesAces[0] : aces[0];
    
    // Check if this would be the last card (no suit selection for last card)
    const remainingCards = hand.length - 1;
    if (remainingCards === 0) {
      return { 
        card: bestAce, 
        neutralizesPenalty: false,
        // No suit selection for last card
      };
    }

    // Strategic suit selection
    const requestSuit = selectOptimalSuit(hand, gameState);
    return { 
      card: bestAce, 
      requestSuit,
      neutralizesPenalty: false,
    };
  }

  // Fallback: use any available Ace
  return { 
    card: aces[0], 
    neutralizesPenalty: isPenaltyActive && isAceOfSpades(aces[0]),
  };
};

const selectOptimalSuit = (hand: Card[], gameState: GameState): string => {
  const suitCounts = new Map<string, number>();
  const suitValues = new Map<string, number>();

  // Count cards and values by suit in AI hand (excluding jokers and the Ace being played)
  hand.forEach((card) => {
    if (!JOKER_SUITS.includes(card.s) && !isAce(card)) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);
      suitValues.set(
        card.s,
        (suitValues.get(card.s) || 0) + getCardValue(card),
      );
    }
  });

  // Find dead suits for bluffing
  const deadSuits = findDeadSuits(gameState);

  // Strategic decision based on AI profile
  const shouldBluff = Math.random() < AI_CONFIG.bluffFrequency;

  if (shouldBluff && deadSuits.length > 0) {
    // Request dead suit to force opponent to draw
    return deadSuits[Math.floor(Math.random() * deadSuits.length)];
  }

  // Find AI's strongest suit (excluding Spades if we want to avoid penalties)
  let bestSuit = 'H';
  let bestScore = 0;

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const count = suitCounts.get(suit) || 0;
    const value = suitValues.get(suit) || 0;
    const score = count * 2 + value / 50; // Prioritize quantity over value

    if (score > bestScore) {
      bestScore = score;
      bestSuit = suit;
    }
  });

  return bestSuit;
};

// Fixed: Handle active penalties with proper Ace of Spades logic
const handleActivePenalty = (
  hand: Card[],
  gameState: GameState,
): { cards: ActionCard[]; newSuit?: string } | null => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;
  const currentPenalty = gameState.activePenaltyCount;

  // Try Ace of Spades first (neutralizes penalty completely)
  const aceOfSpades = hand.find(card => isAceOfSpades(card));
  if (aceOfSpades) {
    return {
      cards: [
        {
          type: 'PLAY',
          v: aceOfSpades.v,
          s: aceOfSpades.s,
        },
      ],
      // No suit selection when neutralizing penalty
    };
  }

  // Try other penalty card stacking/partial intercept
  const penaltyCards = hand.filter((card) => {
    if (!isPenaltyCard(card)) return false;

    const result = getNextAction({
      prevCard: currentCard,
      playedCard: card,
      selectedSuit: chosenSuit,
      isPenaltyActive: true,
      currentPenaltyCount: currentPenalty,
      nextPlayerPenaltyCount: 0,
    });

    return result.valid;
  });

  if (penaltyCards.length > 0) {
    // Use the best penalty card available
    const bestPenaltyCard = penaltyCards.reduce((best, card) =>
      getCardValue(card) > getCardValue(best) ? card : best,
    );
    
    const penaltyValue = getCardValue(bestPenaltyCard);
    const remainingPenalty = Math.max(0, currentPenalty - penaltyValue);
    
    const cards: ActionCard[] = [
      {
        type: 'PLAY',
        v: bestPenaltyCard.v,
        s: bestPenaltyCard.s,
      }
    ];
    
    // Add draw cards for remaining penalty
    for (let i = 0; i < remainingPenalty; i++) {
      const deckCard = gameState.deck[i] || { v: 2, s: 'H' };
      cards.push({
        type: 'DRAW',
        v: deckCard.v,
        s: deckCard.s,
      });
    }
    
    return { cards };
  }

  // Must draw all penalty cards
  const drawCards: ActionCard[] = [];
  for (let i = 0; i < currentPenalty; i++) {
    const deckCard = gameState.deck[i] || { v: 2, s: 'H' };
    drawCards.push({
      type: 'DRAW',
      v: deckCard.v,
      s: deckCard.s,
    });
  }
  
  return { cards: drawCards };
};

// Combo detection and planning
const detectCombos = (hand: Card[], gameState: GameState): ComboSequence[] => {
  const combos: ComboSequence[] = [];
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  // Skip chain detection
  const skipCards = hand.filter((card) => isSkipCard(card));
  if (skipCards.length >= 2) {
    const skipCombo = analyzeSkipChain(skipCards, currentCard, chosenSuit);
    if (skipCombo) combos.push(skipCombo);
  }

  // Suit run detection
  SUITS.forEach((suit) => {
    const suitCards = hand
      .filter((card) => card.s === suit)
      .sort((a, b) => a.v - b.v);
    if (suitCards.length >= 3) {
      const suitCombo = analyzeSuitRun(suitCards, currentCard, chosenSuit);
      if (suitCombo) combos.push(suitCombo);
    }
  });

  // Value run detection
  const valueGroups = new Map<number, Card[]>();
  hand.forEach((card) => {
    if (!valueGroups.has(card.v)) valueGroups.set(card.v, []);
    valueGroups.get(card.v)!.push(card);
  });

  valueGroups.forEach((cards, value) => {
    if (cards.length >= 2) {
      const valueCombo = analyzeValueRun(cards, currentCard, chosenSuit);
      if (valueCombo) combos.push(valueCombo);
    }
  });

  // Penalty stack combinations
  const penaltyCards = hand.filter((card) => isPenaltyCard(card));
  if (penaltyCards.length >= 2) {
    const penaltyCombo = analyzePenaltyStack(
      penaltyCards,
      currentCard,
      chosenSuit,
    );
    if (penaltyCombo) combos.push(penaltyCombo);
  }

  return combos.sort((a, b) => b.value - a.value);
};

const analyzeSkipChain = (
  skipCards: Card[],
  currentCard: Card,
  chosenSuit?: string,
): ComboSequence | null => {
  const validSkips = skipCards.filter((card) =>
    canPlayCard(card, currentCard, chosenSuit),
  );
  if (validSkips.length < 2) return null;

  const probability = calculateChainProbability(
    validSkips,
    currentCard,
    chosenSuit,
  );
  const value = validSkips.length * SCORING_WEIGHTS.skipChainPotential;
  const finishingPotential = validSkips.length >= 3 ? 100 : 50;

  return {
    cards: validSkips,
    probability,
    value,
    finishingPotential,
  };
};

const analyzeSuitRun = (
  suitCards: Card[],
  currentCard: Card,
  chosenSuit?: string,
): ComboSequence | null => {
  const playableCards = suitCards.filter((card) =>
    canPlayCard(card, currentCard, chosenSuit),
  );
  if (playableCards.length < 3) return null;

  const probability = calculateChainProbability(
    playableCards,
    currentCard,
    chosenSuit,
  );
  const value = playableCards.length * SCORING_WEIGHTS.comboSetup;
  const finishingPotential = playableCards.length >= 4 ? 80 : 40;

  return {
    cards: playableCards,
    probability,
    value,
    finishingPotential,
  };
};

const analyzeValueRun = (
  valueCards: Card[],
  currentCard: Card,
  chosenSuit?: string,
): ComboSequence | null => {
  const playableCards = valueCards.filter((card) =>
    canPlayCard(card, currentCard, chosenSuit),
  );
  if (playableCards.length < 2) return null;

  const probability = calculateChainProbability(
    playableCards,
    currentCard,
    chosenSuit,
  );
  const value = playableCards.length * SCORING_WEIGHTS.comboSetup;
  const finishingPotential = playableCards.length >= 3 ? 60 : 30;

  return {
    cards: playableCards,
    probability,
    value,
    finishingPotential,
  };
};

const analyzePenaltyStack = (
  penaltyCards: Card[],
  currentCard: Card,
  chosenSuit?: string,
): ComboSequence | null => {
  const playableCards = penaltyCards.filter((card) =>
    canPlayCard(card, currentCard, chosenSuit),
  );
  if (playableCards.length < 2) return null;

  const probability = calculateChainProbability(
    playableCards,
    currentCard,
    chosenSuit,
  );
  const value = playableCards.length * SCORING_WEIGHTS.opponentDisruption;
  const finishingPotential = 20; // Defensive combo

  return {
    cards: playableCards,
    probability,
    value,
    finishingPotential,
  };
};

const calculateChainProbability = (
  cards: Card[],
  currentCard: Card,
  chosenSuit?: string,
): number => {
  if (cards.length === 0) return 0;

  // Simulate playing each card in sequence
  let prevCard = currentCard;
  let probability = 1;

  for (const card of cards) {
    const result = getNextAction({
      prevCard,
      playedCard: card,
      selectedSuit: chosenSuit,
      isPenaltyActive: false,
      currentPenaltyCount: 0,
      nextPlayerPenaltyCount: 0,
    });

    if (!result.valid) {
      probability *= 0.1; // Heavy penalty for invalid moves
    }

    prevCard = card;
  }

  return probability;
};

// Strategic evaluation functions
const evaluateMove = (
  card: Card,
  gameState: GameState,
  playerId: string,
): number => {
  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);

  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  let score = 0;

  // Base value for playing vs drawing
  score += SCORING_WEIGHTS.handReduction;

  // Hand value reduction bonus
  const cardValue = getCardValue(card);
  score += (cardValue / 15) * SCORING_WEIGHTS.valueReduction;

  // Combo setup evaluation
  const combos = detectCombos(aiHand, gameState);
  const enablesCombo = combos.some((combo) =>
    combo.cards.some((c) => getCardKey(c) === getCardKey(card)),
  );
  if (enablesCombo) {
    score += SCORING_WEIGHTS.comboSetup;
  }

  // Opponent disruption evaluation
  if (minOpponentCards <= 2) {
    if (isSkipCard(card)) {
      score += SCORING_WEIGHTS.opponentDisruption * 2;
    }
    if (isPenaltyCard(card)) {
      score += SCORING_WEIGHTS.opponentDisruption * 1.5;
    }
  }

  // Skip chain potential
  const skipCards = aiHand.filter((c) => isSkipCard(c));
  if (isSkipCard(card) && skipCards.length >= 2) {
    score += SCORING_WEIGHTS.skipChainPotential;
  }

  // Ace control value and penalty neutralization
  if (isAce(card)) {
    score += SCORING_WEIGHTS.aceControlValue;
    
    // Bonus for penalty neutralization with Ace of Spades
    if (isAceOfSpades(card) && gameState.activePenaltyCount > 0) {
      score += SCORING_WEIGHTS.penaltyNeutralization;
    }

    // Bonus for dead suit manipulation
    const deadSuits = findDeadSuits(gameState);
    if (deadSuits.length > 0 && !isAceOfSpades(card)) {
      score += SCORING_WEIGHTS.aceControlValue * 0.5;
    }
  }

  // Finishing potential
  if (aiHand.length <= 3) {
    score += SCORING_WEIGHTS.finishingPotential;

    // Extra bonus for skip chains in endgame
    if (isSkipCard(card) && aiHand.length <= 2) {
      score += SCORING_WEIGHTS.finishingPotential * 2;
    }
  }

  // Risk assessment
  const riskPenalty = assessCardRisk(card, gameState);
  score -= riskPenalty * SCORING_WEIGHTS.riskMinimization;

  // Phase-specific adjustments
  if (phase === 'EARLY') {
    score += SCORING_WEIGHTS.handReduction * 1.5;
    score += SCORING_WEIGHTS.valueReduction * 1.5;
  } else if (phase === 'LATE') {
    score += SCORING_WEIGHTS.finishingPotential * 2;
    score += SCORING_WEIGHTS.opponentDisruption * 2;
  }

  return score;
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

  // Special card waste risk
  if (isSkipCard(card) || isAce(card)) {
    const aiHand = gameState.players[gameState.currentTurn]?.hand || [];
    const opponents = Object.values(gameState.players).filter(
      (p) => p !== gameState.players[gameState.currentTurn],
    );
    const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

    if (minOpponentCards > 5 && aiHand.length > 5) {
      risk += 1; // Wasting special cards early
    }
  }

  return risk;
};

const findDeadSuits = (gameState: GameState): string[] => {
  const deadSuits: string[] = [];

  SUITS.forEach((suit) => {
    const remaining = cardMemory.remainingBySuit.get(suit) || 0;
    const totalSuit = getTotalCardsInSuit(suit);

    // Consider suit dead if less than 20% remains
    if (remaining / totalSuit < 0.2) {
      deadSuits.push(suit);
    }
  });

  return deadSuits;
};

// Advanced strategy functions
const planSkipChain = (
  hand: Card[],
  gameState: GameState,
): ActionCard[] | null => {
  const skipCards = hand.filter((card) => isSkipCard(card));
  if (skipCards.length < 2) return null;

  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  // Find valid skip chain sequence
  const validChain: Card[] = [];
  let testCard = currentCard;

  for (const skipCard of skipCards) {
    if (canPlayCard(skipCard, testCard, chosenSuit)) {
      validChain.push(skipCard);
      testCard = skipCard;
    }
  }

  if (validChain.length >= 2) {
    return validChain.map((card) => ({
      type: 'PLAY' as const,
      v: card.v,
      s: card.s,
    }));
  }

  return null;
};

const planEmergencyDisruption = (
  hand: Card[],
  gameState: GameState,
): { cards: ActionCard[]; newSuit?: string } | null => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  // Prioritize skip cards
  const skipCards = hand.filter(
    (card) => isSkipCard(card) && canPlayCard(card, currentCard, chosenSuit),
  );

  if (skipCards.length > 0) {
    // Use all available skip cards
    const cards = skipCards.map((card) => ({
      type: 'PLAY' as const,
      v: card.v,
      s: card.s,
    }));
    return { cards };
  }

  // Use penalty cards
  const penaltyCards = hand.filter(
    (card) => isPenaltyCard(card) && canPlayCard(card, currentCard, chosenSuit),
  );

  if (penaltyCards.length > 0) {
    const bestPenalty = penaltyCards.reduce((best, card) =>
      getCardValue(card) > getCardValue(best) ? card : best,
    );

    return {
      cards: [
        {
          type: 'PLAY',
          v: bestPenalty.v,
          s: bestPenalty.s,
        },
      ],
    };
  }

  // Fixed: Use Ace for suit control (not joker)
  const aces = hand.filter((card) => isAce(card));

  if (aces.length > 0) {
    const suitChanger = aces[0];
    const deadSuits = findDeadSuits(gameState);
    const requestSuit = deadSuits.length > 0 ? deadSuits[0] : 'S';

    // Check if this would be the last card (no suit selection for last card)
    const remainingCards = hand.length - 1;
    const newSuit = remainingCards === 0 ? undefined : requestSuit;

    return {
      cards: [
        {
          type: 'PLAY',
          v: suitChanger.v,
          s: suitChanger.s,
        },
      ],
      newSuit,
    };
  }

  return null;
};

const planFinishingSequence = (
  hand: Card[],
  gameState: GameState,
): { cards: ActionCard[]; newSuit?: string } | null => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  // Try to find a sequence that empties the hand
  const playableCards = hand.filter((card) =>
    canPlayCard(card, currentCard, chosenSuit),
  );

  if (playableCards.length === 0) return null;

  // For single card situations, just play it if possible
  if (hand.length === 1 && playableCards.length === 1) {
    const card = playableCards[0];
    let newSuit: string | undefined = undefined;
    
    // Fixed: Only Aces can trigger suit selection, and not when it's the last card
    if (isAce(card)) {
      // No suit selection for last card
      newSuit = undefined;
    }
    
    return {
      cards: [{
        type: 'PLAY',
        v: card.v,
        s: card.s,
      }],
      newSuit,
    };
  }

  // Rest of the original logic for multi-card sequences...
  const skipCards = playableCards.filter((card) => isSkipCard(card));
  if (skipCards.length >= hand.length - 1) {
    // Can finish with skip chain
    const finishingCards = [...skipCards];

    // Add final non-skip card if possible
    const nonSkipCards = hand.filter((card) => !isSkipCard(card));
    if (nonSkipCards.length === 1) {
      const finalCard = nonSkipCards[0];
      if (skipCards.length > 0) {
        const lastSkip = skipCards[skipCards.length - 1];
        if (canPlayCard(finalCard, lastSkip)) {
          finishingCards.push(finalCard);
        }
      }
    }

    return {
      cards: finishingCards.map((card) => ({
        type: 'PLAY' as const,
        v: card.v,
        s: card.s,
      })),
    };
  }

  // Try optimal card ordering for finish
  const optimalSequence = calculateOptimalFinishingOrder(hand, gameState);
  if (optimalSequence.length >= 1) {
    const firstCard = optimalSequence[0];
    let newSuit: string | undefined = undefined;
    
    // Fixed: Check if Ace and not last card for suit selection
    if (isAce(firstCard) && hand.length > 1) {
      newSuit = selectOptimalSuit(hand, gameState);
    }
    
    return {
      cards: [{
        type: 'PLAY' as const,
        v: firstCard.v,
        s: firstCard.s,
      }],
      newSuit,
    };
  }

  return null;
};

const calculateOptimalFinishingOrder = (
  hand: Card[],
  gameState: GameState,
): Card[] => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  // Simple greedy approach for now - can be enhanced with dynamic programming
  const sequence: Card[] = [];
  let remainingCards = [...hand];
  let lastPlayed = currentCard;

  while (remainingCards.length > 0) {
    const playableCards = remainingCards.filter((card) =>
      canPlayCard(
        card,
        lastPlayed,
        sequence.length === 0 ? chosenSuit : undefined,
      ),
    );

    if (playableCards.length === 0) break;

    // Select best card based on strategy
    const bestCard = playableCards.reduce((best, card) => {
      const score = evaluateMove(card, gameState, gameState.currentTurn);
      const bestScore = evaluateMove(best, gameState, gameState.currentTurn);
      return score > bestScore ? card : best;
    });

    sequence.push(bestCard);
    remainingCards = remainingCards.filter(
      (card) => getCardKey(card) !== getCardKey(bestCard),
    );
    lastPlayed = bestCard;
  }

  return sequence;
};

const shouldExecuteSkipChain = (
  gameState: GameState,
  playerId: string,
): boolean => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const phase = getGamePhase(gameState, playerId);

  // Execute skip chains in endgame or when opponent is threatening
  return phase === 'LATE' || minOpponentCards <= 2;
};

// Fixed: Check if should use Ace (not joker)
const shouldUseAce = (gameState: GameState, playerId: string): boolean => {
  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const deadSuits = findDeadSuits(gameState);
  const isPenaltyActive = gameState.activePenaltyCount > 0;

  // Use Ace of Spades immediately if penalty is active
  if (isPenaltyActive) return true;

  // Use Ace if we can exploit dead suits or in endgame
  return deadSuits.length > 0 || phase === 'LATE' || aiHand.length <= 5;
};

const selectBestRegularMove = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): ActionCard | null => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  const playableCards = hand.filter((card) =>
    canPlayCard(card, currentCard, chosenSuit),
  );

  if (playableCards.length === 0) return null;

  // Score each playable card
  const scoredCards = playableCards.map((card) => ({
    card,
    score: evaluateMove(card, gameState, playerId),
  }));

  // Add controlled randomization (1% error rate)
  const shouldMakeError = Math.random() < AI_CONFIG.errorRate;
  if (shouldMakeError && scoredCards.length > 1) {
    // Occasionally pick second-best move
    scoredCards.sort((a, b) => b.score - a.score);
    const secondBest = scoredCards[1];
    return {
      type: 'PLAY',
      v: secondBest.card.v,
      s: secondBest.card.s,
    };
  }

  // Select best move
  const bestMove = scoredCards.reduce((best, current) =>
    current.score > best.score ? current : best,
  );

  return {
    type: 'PLAY',
    v: bestMove.card.v,
    s: bestMove.card.s,
  };
};

const createMoveData = (
  gameState: GameState,
  cards: ActionCard[],
  playerId: string,
  newSuit?: string,
): MoveData => {
  // Find opponent ID (assuming 2-player game)
  const opponentId =
    Object.keys(gameState.players).find((id) => id !== playerId) || 'opponent';

  return {
    gameId: gameState.gameId,
    from: playerId,
    to: cards[0]?.type === 'DRAW' ? 'deck' : opponentId,
    cards,
    newSuit,
    activePenaltyCount: gameState.activePenaltyCount,
  };
};

// Advanced psychological timing
const calculateThinkingTime = (
  gameState: GameState,
  moveComplexity: number,
): number => {
  const baseTime = 1000; // 1 second base
  const complexityMultiplier = moveComplexity * 500; // Up to 2.5 seconds for complex moves
  const randomVariation = Math.random() * 1000; // Up to 1 second random

  const phase = getGamePhase(gameState, gameState.currentTurn);
  const phaseMultiplier = phase === 'LATE' ? 1.5 : 1;

  return Math.min(
    baseTime + complexityMultiplier * phaseMultiplier + randomVariation,
    4000, // Maximum 4 seconds
  );
};

const getMoveComplexity = (hand: Card[], gameState: GameState): number => {
  let complexity = 0;

  // More cards = more complexity
  complexity += hand.length / 20;

  // Special cards add complexity
  const specialCards = hand.filter(
    (card) =>
      isSkipCard(card) || isAce(card) || isPenaltyCard(card),
  );
  complexity += specialCards.length / 10;

  // Active penalties add complexity
  if (gameState.activePenaltyCount > 0) {
    complexity += 0.5;
  }

  // Endgame adds complexity
  const phase = getGamePhase(gameState, gameState.currentTurn);
  if (phase === 'LATE') {
    complexity += 0.3;
  }

  return Math.min(complexity, 1); // Cap at 1.0
};

const generateMoveReasoning = (
  move: MoveData,
  gameState: GameState,
): string => {
  const playCards = move.cards.filter((c) => c.type === 'PLAY');

  if (playCards.length === 0) {
    return 'No valid plays available, drawing cards';
  }

  if (playCards.length > 1) {
    const hasSkips = playCards.some((c) => isSkipCard({ v: c.v, s: c.s }));
    const hasPenalties = playCards.some((c) =>
      isPenaltyCard({ v: c.v, s: c.s }),
    );

    if (hasSkips) {
      return 'Executing skip chain for turn control and finishing potential';
    }
    if (hasPenalties) {
      return 'Stacking penalty cards for defensive/offensive advantage';
    }
    return 'Playing combo sequence for hand optimization';
  }

  const card = playCards[0];
  const cardObj = { v: card.v, s: card.s };

  if (isSkipCard(cardObj)) {
    const opponents = Object.values(gameState.players).filter(
      (p) => p !== gameState.players[gameState.currentTurn],
    );
    const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

    if (minOpponentCards <= 2) {
      return "Skip card to disrupt opponent's finishing attempt";
    }
    return 'Skip card for tempo control';
  }

  if (isAce(cardObj)) {
    if (isAceOfSpades(cardObj) && gameState.activePenaltyCount > 0) {
      return 'Ace of Spades to neutralize active penalty';
    }
    
    const deadSuits = findDeadSuits(gameState);
    if (move.newSuit && deadSuits.includes(move.newSuit)) {
      return 'Ace with dead suit request to force opponent drawing';
    }
    
    if (move.newSuit) {
      return 'Ace for strategic suit control';
    }
    
    return 'Ace for hand value reduction';
  }

  if (isPenaltyCard(cardObj)) {
    return 'Penalty card for opponent disruption';
  }

  return 'Optimal regular card play for hand value reduction';
};

// Main decision making function
const makeMove = (gameState: GameState, playerId: string): MoveData => {
  // Update internal models
  updateCardMemory(gameState);
  updateOpponentProfile(gameState);

  const aiHand = gameState.players[playerId]?.hand || [];
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;
  const isPenaltyActive = gameState.activePenaltyCount > 0;

  // Check for emergency situations
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  // Emergency disruption if opponent is about to win
  if (minOpponentCards <= 1) {
    const emergencyMove = planEmergencyDisruption(aiHand, gameState);
    if (emergencyMove) {
      return createMoveData(
        gameState,
        emergencyMove.cards,
        playerId,
        emergencyMove.newSuit,
      );
    }
  }

  // Handle active penalties
  if (isPenaltyActive) {
    const penaltyMove = handleActivePenalty(aiHand, gameState);
    if (penaltyMove) {
      return createMoveData(
        gameState,
        penaltyMove.cards,
        playerId,
        penaltyMove.newSuit,
      );
    }
  }

  // Plan optimal move based on game phase and strategy
  const phase = getGamePhase(gameState, playerId);

  if (phase === 'LATE' && aiHand.length <= 3) {
    // Endgame finishing strategy
    const finishingMove = planFinishingSequence(aiHand, gameState);
    if (finishingMove) {
      return createMoveData(
        gameState,
        finishingMove.cards,
        playerId,
        finishingMove.newSuit,
      );
    }
  }

  // Check for skip chain opportunities
  const skipChain = planSkipChain(aiHand, gameState);
  if (skipChain && shouldExecuteSkipChain(gameState, playerId)) {
    return createMoveData(gameState, skipChain, playerId);
  }

  // Fixed: Check for Ace strategy (not joker)
  const aceStrategy = planAceStrategy(aiHand, gameState);
  if (aceStrategy && shouldUseAce(gameState, playerId)) {
    const cards: ActionCard[] = [
      {
        type: 'PLAY',
        v: aceStrategy.card.v,
        s: aceStrategy.card.s,
      },
    ];
    return createMoveData(
      gameState,
      cards,
      playerId,
      aceStrategy.requestSuit,
    );
  }

  // Regular move selection
  const bestMove = selectBestRegularMove(aiHand, gameState, playerId);
  if (bestMove) {
    let newSuit: string | undefined = undefined;
    
    // Fixed: Only Aces can trigger suit selection, and not when it's the last card
    if (isAce({ v: bestMove.v, s: bestMove.s })) {
      const remainingCards = aiHand.length - 1;
      if (remainingCards > 0 && !isAceOfSpades({ v: bestMove.v, s: bestMove.s })) {
        newSuit = selectOptimalSuit(aiHand, gameState);
      }
      // Note: Ace of Spades during penalty doesn't trigger suit selection
      // Note: Last card Ace doesn't trigger suit selection
    }
    
    return createMoveData(gameState, [bestMove], playerId, newSuit);
  }

  // Fallback: draw cards
  return createMoveData(
    gameState,
    [
      {
        type: 'DRAW',
        v: currentCard.v,
        s: currentCard.s,
        count: 1,
      },
    ],
    playerId,
  );
};

/**
 * Main AI function - handles a single move decision
 *
 * @param gameState - Current game state
 * @returns Promise<MoveData> - The AI's move decision
 */
export const handleMove = async (gameState: GameState): Promise<MoveData> => {
  // Determine AI player ID - assumes the AI is the user whose turn it is
  const aiPlayerId = gameState.currentTurn;

  // Validate that it's actually the AI's turn
  if (!gameState.players[aiPlayerId]) {
    throw new Error(`Invalid AI player ID: ${aiPlayerId}`);
  }

  const aiHand = gameState.players[aiPlayerId].hand;
  const complexity = getMoveComplexity(aiHand, gameState);
  const thinkingTime = calculateThinkingTime(gameState, complexity);

  // Simulate thinking time for human-like behavior
  await new Promise((resolve) => setTimeout(resolve, thinkingTime));

  const move = makeMove(gameState, aiPlayerId);

  // Log move for debugging and learning
  moveHistory.push({
    gameState: JSON.parse(JSON.stringify(gameState)),
    move,
    timestamp: Date.now(),
    reasoning: generateMoveReasoning(move, gameState),
  });

  return move;
};

// Optional: Reset AI state for new games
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

// Optional: Get AI assessment of current game state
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

// Advanced combo analyzer for complex sequences
export const analyzeAdvancedCombos = (
  hand: Card[],
  gameState: GameState,
): {
  skipChains: ComboSequence[];
  penaltyStacks: ComboSequence[];
  suitRuns: ComboSequence[];
  finishingSequences: ComboSequence[];
} => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;

  const skipChains: ComboSequence[] = [];
  const penaltyStacks: ComboSequence[] = [];
  const suitRuns: ComboSequence[] = [];
  const finishingSequences: ComboSequence[] = [];

  // Analyze skip chains
  const skipCards = hand.filter((card) => isSkipCard(card));
  for (let i = 2; i <= skipCards.length; i++) {
    const chain = skipCards.slice(0, i);
    const probability = calculateChainProbability(
      chain,
      currentCard,
      chosenSuit,
    );
    if (probability > 0.5) {
      skipChains.push({
        cards: chain,
        probability,
        value: i * SCORING_WEIGHTS.skipChainPotential,
        finishingPotential: i >= 3 ? 90 : 60,
      });
    }
  }

  // Analyze penalty stacks
  const penaltyCards = hand.filter((card) => isPenaltyCard(card));
  for (let i = 2; i <= penaltyCards.length; i++) {
    const stack = penaltyCards.slice(0, i);
    const probability = calculateChainProbability(
      stack,
      currentCard,
      chosenSuit,
    );
    if (probability > 0.3) {
      penaltyStacks.push({
        cards: stack,
        probability,
        value: i * SCORING_WEIGHTS.opponentDisruption,
        finishingPotential: 20,
      });
    }
  }

  // Analyze suit runs
  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const suitCards = hand
      .filter((card) => card.s === suit)
      .sort((a, b) => a.v - b.v);

    if (suitCards.length >= 3) {
      const probability = calculateChainProbability(
        suitCards,
        currentCard,
        chosenSuit,
      );
      if (probability > 0.4) {
        suitRuns.push({
          cards: suitCards,
          probability,
          value: suitCards.length * SCORING_WEIGHTS.comboSetup,
          finishingPotential: suitCards.length >= 5 ? 70 : 40,
        });
      }
    }
  });

  // Analyze finishing sequences (when hand size <= 5)
  if (hand.length <= 5) {
    const finishingSeq = calculateOptimalFinishingOrder(hand, gameState);
    if (finishingSeq.length >= hand.length - 1) {
      finishingSequences.push({
        cards: finishingSeq,
        probability: 0.8,
        value: SCORING_WEIGHTS.finishingPotential * 2,
        finishingPotential: 100,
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