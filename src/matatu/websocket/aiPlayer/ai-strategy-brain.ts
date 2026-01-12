// Advanced AI Strategy Brain - Maximum Difficulty Implementation
// Enhanced with: Condensing Rules, Suspicion Detection, Optional Skip Logic, Strategic Reservation
// @ts-nocheck
import { getNextAction, NextActionType } from '../../rules/rules';
import { Card, GameState } from '../types';

// ===== CONFIGURATION =====

export const AI_CONFIG = {
  errorRate: 0.01,
  bluffFrequency: 0.35,
  lookaheadDepth: 5,
  riskTolerance: 0.9,
  adaptationSpeed: 'FAST',
  memoryRetention: 'PERFECT',
  suspicionThreshold: 0.65,
};

export const SCORING_WEIGHTS = {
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
  opponentBlockingBonus: 40,
  emergencyDisruptionBonus: 50,
  surpriseFinishBonus: 60,
  suspicionPenalty: -150,
  vulnerableCardPenalty: -100,
  reservationPenalty: -300,
  unleashBonus: 200,
  actionTypeBonus: {
    [NextActionType.CHOOSE_SUIT]: 15,
    [NextActionType.TRANSFER_PENALTY]: 30,
    [NextActionType.REDUCE_PENALTY]: 20,
    [NextActionType.SKIP_TURN]: 25,
    [NextActionType.END_TURN]: 5,
    [NextActionType.INVALID_MOVE]: -100,
  },
};

// ===== CARD TYPE HELPERS =====

const PENALTY_VALUES = [2, 3, 50];
const JOKER_SUITS = ['R', 'B'];
const SKIP_VALUES = [8, 11];
const ACE_VALUE = 15;
const CUTTING_VALUE = 7;
const NORMAL_CARD_VALUES = [3, 4, 5, 6, 9, 10, 12, 13];
const RED_SUITS = ['H', 'D'];
const BLACK_SUITS = ['S', 'C'];

export const isJoker = (card: Card): boolean => JOKER_SUITS.includes(card?.s);
export const isPenaltyCard = (card: Card): boolean =>
  PENALTY_VALUES.includes(card?.v) || isJoker(card);
export const isSkipCard = (card: Card): boolean => SKIP_VALUES.includes(card.v);
export const isAce = (card: Card): boolean => card.v === ACE_VALUE;
export const isAceOfSpades = (card: Card): boolean =>
  card.v === ACE_VALUE && card.s === 'S';
export const isNormalCard = (card: Card): boolean =>
  NORMAL_CARD_VALUES.includes(card.v);
export const isCuttingCard = (card: Card): boolean => card.v === CUTTING_VALUE;

// ===== CARD MEMORY SYSTEM =====

interface CardMemory {
  playedCards: Map<string, number>;
  remainingBySuit: Map<string, number>;
  opponentPossibleCards: Set<string>;
  opponentPassedSuits: Map<string, number>;
  opponentRequestedSuits: Map<string, number>;
  sevenTracking: Map<string, boolean>;
  skipCardsSeen: number;
  acesSeen: number;
  jokersSeen: number;
  opponentCuttingSuspicion: Map<string, number>;
  opponentPenaltyPlaysInSuit: Map<string, number>;
  opponentAvoidedHighCards: Map<string, number>;
  lastOpponentSuitRequest: string | null;
}

const gameMemory = new Map<string, CardMemory>();

const initializeMemory = (gameId: string): CardMemory => {
  if (!gameMemory.has(gameId)) {
    gameMemory.set(gameId, {
      playedCards: new Map(),
      remainingBySuit: new Map([
        ['H', 13],
        ['D', 13],
        ['S', 13],
        ['C', 13],
      ]),
      opponentPossibleCards: new Set(),
      opponentPassedSuits: new Map(),
      opponentRequestedSuits: new Map(),
      sevenTracking: new Map([
        ['H', false],
        ['D', false],
        ['S', false],
        ['C', false],
      ]),
      skipCardsSeen: 0,
      acesSeen: 0,
      jokersSeen: 0,
      opponentCuttingSuspicion: new Map([
        ['H', 0],
        ['D', 0],
        ['S', 0],
        ['C', 0],
      ]),
      opponentPenaltyPlaysInSuit: new Map([
        ['H', 0],
        ['D', 0],
        ['S', 0],
        ['C', 0],
      ]),
      opponentAvoidedHighCards: new Map([
        ['H', 0],
        ['D', 0],
        ['S', 0],
        ['C', 0],
      ]),
      lastOpponentSuitRequest: null,
    });
  }
  return gameMemory.get(gameId)!;
};

const updateCardMemory = (gameState: GameState, card: Card): void => {
  const memory = initializeMemory(gameState.gameId);
  const cardKey = `${card.v}-${card.s}`;

  memory.playedCards.set(cardKey, (memory.playedCards.get(cardKey) || 0) + 1);

  if (!JOKER_SUITS.includes(card.s)) {
    memory.remainingBySuit.set(
      card.s,
      Math.max(0, (memory.remainingBySuit.get(card.s) || 0) - 1),
    );
  }

  if (isCuttingCard(card)) {
    memory.sevenTracking.set(card.s, true);
  }

  if (isSkipCard(card)) memory.skipCardsSeen++;
  if (isAce(card)) memory.acesSeen++;
  if (isJoker(card)) memory.jokersSeen++;
};

// ===== OPPONENT SUSPICION SYSTEM =====

const updateOpponentSuspicion = (
  gameState: GameState,
  playerId: string,
  opponentCard: Card,
): void => {
  const memory = initializeMemory(gameState.gameId);
  const suit = opponentCard.s;

  if (isPenaltyCard(opponentCard) && !JOKER_SUITS.includes(suit)) {
    const currentSuspicion = memory.opponentCuttingSuspicion.get(suit) || 0;
    memory.opponentCuttingSuspicion.set(
      suit,
      Math.min(1.0, currentSuspicion + 0.3),
    );
    memory.opponentPenaltyPlaysInSuit.set(
      suit,
      (memory.opponentPenaltyPlaysInSuit.get(suit) || 0) + 1,
    );
  }

  if (isAce(opponentCard) || isJoker(opponentCard)) {
    const requestCount = memory.opponentRequestedSuits.get(suit) || 0;
    if (requestCount >= 2) {
      const currentSuspicion = memory.opponentCuttingSuspicion.get(suit) || 0;
      memory.opponentCuttingSuspicion.set(
        suit,
        Math.min(1.0, currentSuspicion + 0.25),
      );
    }
  }

  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  if (currentSuit && suit !== currentSuit && opponentCard.v < 10) {
    const avoidCount = memory.opponentAvoidedHighCards.get(currentSuit) || 0;
    memory.opponentAvoidedHighCards.set(currentSuit, avoidCount + 1);

    if (avoidCount >= 2) {
      const currentSuspicion =
        memory.opponentCuttingSuspicion.get(currentSuit) || 0;
      memory.opponentCuttingSuspicion.set(
        currentSuit,
        Math.min(1.0, currentSuspicion + 0.15),
      );
    }
  }
};

const getSuspicionLevel = (gameState: GameState, suit: string): number => {
  const memory = initializeMemory(gameState.gameId);
  const baseSuspicion = memory.opponentCuttingSuspicion.get(suit) || 0;

  if (memory.sevenTracking.get(suit)) return 0;

  const penaltyPlays = memory.opponentPenaltyPlaysInSuit.get(suit) || 0;
  const suspicionBonus = Math.min(0.3, penaltyPlays * 0.15);

  return Math.min(1.0, baseSuspicion + suspicionBonus);
};

const shouldSkipDueToSuspicion = (
  card: Card,
  gameState: GameState,
  playerId: string,
): boolean => {
  if (!card || JOKER_SUITS.includes(card.s)) return false;

  const suspicionLevel = getSuspicionLevel(gameState, card.s);

  if (suspicionLevel < AI_CONFIG.suspicionThreshold) return false;

  const isVulnerableValue = card.v >= 4 && card.v <= 10;

  if (isVulnerableValue && suspicionLevel >= 0.7) {
    const hand = gameState.players[playerId].hand;
    const saferCards = hand.filter((c) => {
      if (JOKER_SUITS.includes(c.s)) return false;
      const { canPlay } = canPlayCard(c, gameState);
      const cSuspicion = getSuspicionLevel(gameState, c.s);
      return canPlay && cSuspicion < 0.5;
    });

    return saferCards.length > 0;
  }

  return false;
};

// ===== CONDENSING RULES =====

const isFinishingPhase = (gameState: GameState, playerId: string): boolean => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  return aiHand.length <= 2 || (aiHand.length <= 3 && minOpponentCards >= 4);
};

const shouldAllowCondensing = (
  gameState: GameState,
  playerId: string,
  isRequestingSuit: boolean = false,
): boolean => {
  if (!isFinishingPhase(gameState, playerId)) return false;

  const aiHand = gameState.players[playerId]?.hand || [];
  if (!isRequestingSuit && aiHand.length > 2) return false;

  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  if (minOpponentCards <= 3) return false;

  return true;
};

const calculateDeadSuitProbability = (
  gameState: GameState,
  suit: string,
): number => {
  const memory = initializeMemory(gameState.gameId);
  const remaining = memory.remainingBySuit.get(suit) || 0;

  if (remaining <= 2) return 0.85;
  if (remaining <= 4) return 0.6;
  if (remaining <= 6) return 0.35;
  return 0.1;
};

const estimateOpponentHasSeven = (
  gameState: GameState,
  playerId: string,
  suit: string,
): number => {
  const memory = initializeMemory(gameState.gameId);

  if (memory.sevenTracking.get(suit)) return 0;

  const suspicionLevel = getSuspicionLevel(gameState, suit);
  if (suspicionLevel >= 0.7) return suspicionLevel;

  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);

  const totalOpponentCards = opponents.reduce(
    (sum, p) => sum + p.hand.length,
    0,
  );
  const aiCards = gameState.players[playerId].hand.length;
  const deckSize = gameState.deck?.length || 0;
  const totalCards = totalOpponentCards + aiCards + deckSize;

  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (minOpponentCards <= 2) {
    const requestCount = memory.opponentRequestedSuits.get(suit) || 0;
    if (requestCount >= 2) return 0.75;
  }

  return Math.min(0.5, totalOpponentCards / totalCards);
};

// ===== OPPONENT MODELING =====

interface OpponentProfile {
  playStyle: 'AGGRESSIVE' | 'DEFENSIVE' | 'BALANCED' | 'UNKNOWN';
  specialCardTendency: 'EARLY' | 'LATE' | 'BALANCED';
  bluffFrequency: number;
  suitPreferences: Map<string, number>;
  skipBehavior: 'HOARDS' | 'USES_EARLY' | 'STRATEGIC';
  cuttingPattern: 'AGGRESSIVE' | 'CAUTIOUS' | 'NEVER';
  averageHandSize: number[];
}

const opponentProfiles = new Map<string, OpponentProfile>();

const updateOpponentProfile = (
  gameState: GameState,
  playerId: string,
  opponentId: string,
): void => {
  if (!opponentProfiles.has(opponentId)) {
    opponentProfiles.set(opponentId, {
      playStyle: 'UNKNOWN',
      specialCardTendency: 'BALANCED',
      bluffFrequency: 0.2,
      suitPreferences: new Map(),
      skipBehavior: 'STRATEGIC',
      cuttingPattern: 'CAUTIOUS',
      averageHandSize: [],
    });
  }

  const profile = opponentProfiles.get(opponentId)!;
  const opponent = gameState.players[opponentId];

  if (opponent) {
    profile.averageHandSize.push(opponent.hand.length);
    if (profile.averageHandSize.length > 10) {
      profile.averageHandSize.shift();
    }
  }
};

// ===== GAME STATE ANALYSIS =====

export type GamePhase = 'EARLY' | 'MID' | 'LATE';

export const getGamePhase = (
  gameState: GameState,
  playerId: string,
): GamePhase => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (aiHand.length > 10 || minOpponentCards > 10) return 'EARLY';
  if (aiHand.length <= 3 || minOpponentCards <= 3) return 'LATE';
  return 'MID';
};

export const calculateRiskFactor = (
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
    riskFactor = 0.95;
  } else if (minOpponentCards <= 3) {
    riskFactor = 0.85;
  } else if (minOpponentCards <= 5) {
    riskFactor = 0.7;
  }

  if (aiCards <= 3) {
    riskFactor = Math.max(riskFactor, 0.75);
  }

  if (gameState.activePenaltyCount >= 5) {
    riskFactor = Math.min(1.0, riskFactor + 0.1);
  }

  return riskFactor;
};

const isSafeToCondense = (gameState: GameState, playerId: string): boolean => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const phase = getGamePhase(gameState, playerId);

  if (phase === 'LATE') return false;
  if (minOpponentCards <= 4) return false;
  if (gameState.activePenaltyCount <= 3) return false;

  if (minOpponentCards >= 5 && gameState.activePenaltyCount >= 5) {
    return true;
  }

  return false;
};

// ===== CARD VALIDATION =====

export const canPlayCard = (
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

// ===== ADVANCED CARD EVALUATION =====

const calculateHandPoints = (hand: Card[]): number => {
  return hand.reduce((total, card) => {
    if (isJoker(card)) return total + 50;
    if (isAceOfSpades(card)) return total + 60;
    if (card.v === 3) return total + 30;
    if (card.v === 2) return total + 20;
    return total + card.v;
  }, 0);
};

const shouldAvoidCutting = (
  gameState: GameState,
  playerId: string,
  card: Card,
): boolean => {
  if (!isCuttingCard(card)) return false;

  const aiHand = gameState.players[playerId].hand;
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (minOpponentCards < aiHand.length) return true;

  const hasJoker = aiHand.some(isJoker);
  const hasAceOfSpades = aiHand.some(isAceOfSpades);
  if (hasJoker || hasAceOfSpades) return true;

  const aiPoints = calculateHandPoints(aiHand);
  const estimatedOpponentPoints = minOpponentCards * 8;

  if (aiPoints > estimatedOpponentPoints * 1.2) return true;

  const cuttingRisk = estimateOpponentHasSeven(gameState, playerId, card.s);
  if (cuttingRisk > 0.6) return true;

  return false;
};

// ===== STRATEGIC RESERVATION SYSTEM =====

const shouldReserveCard = (
  card: Card,
  gameState: GameState,
  playerId: string,
): { reserve: boolean; reason: string; urgency: number } => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  const phase = getGamePhase(gameState, playerId);

  if (minOpponentCards <= 3) {
    return {
      reserve: false,
      reason: 'Opponent close to finishing - use strong cards NOW',
      urgency: 100,
    };
  }

  if (phase === 'LATE' && aiHand.length > 3) {
    return {
      reserve: false,
      reason: 'Late game - no time for patience',
      urgency: 80,
    };
  }

  const isStrongCard = isSkipCard(card) || (card.v >= 10 && isNormalCard(card));

  if (!isStrongCard) {
    return { reserve: false, reason: 'Not a strategic card', urgency: 0 };
  }

  const sameSuitCards = aiHand.filter((c) => c.s === card.s && c !== card);
  const hasFinishingPotential = sameSuitCards.some(
    (c) => isSkipCard(c) || (c.v >= 8 && isNormalCard(c)),
  );

  if (!hasFinishingPotential) {
    return { reserve: false, reason: 'No combo potential', urgency: 20 };
  }

  const isFavorableSuit = BLACK_SUITS.includes(card.s);
  const isCurrentSuit = card.s === currentSuit;

  if (isCurrentSuit && isFavorableSuit && aiHand.length > 4) {
    return {
      reserve: true,
      reason: `Reserving ${card.v}${card.s} for surprise finish - waiting for forced suit change or finishing phase`,
      urgency: 60,
    };
  }

  if (isFavorableSuit && isCurrentSuit && aiHand.length <= 3) {
    return {
      reserve: false,
      reason: 'Perfect opportunity to unleash reserved cards for finish',
      urgency: 95,
    };
  }

  return { reserve: false, reason: 'Standard play timing', urgency: 40 };
};

const hasReservedFinishingCombo = (
  gameState: GameState,
  playerId: string,
): { hasCombo: boolean; cards: Card[]; suit: string } => {
  const aiHand = gameState.players[playerId]?.hand || [];

  for (const suit of BLACK_SUITS) {
    const suitCards = aiHand.filter((c) => c.s === suit);
    const strongCards = suitCards.filter(
      (c) => isSkipCard(c) || (c.v >= 8 && isNormalCard(c)),
    );

    if (strongCards.length >= 2) {
      return {
        hasCombo: true,
        cards: strongCards,
        suit: suit,
      };
    }
  }

  return { hasCombo: false, cards: [], suit: '' };
};

export const evaluateCard = (
  card: Card,
  gameState: GameState,
  playerId: string,
): number => {
  const { canPlay, result } = canPlayCard(card, gameState);

  if (!canPlay) return -1000;

  if (shouldSkipDueToSuspicion(card, gameState, playerId)) {
    return -800;
  }

  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const riskFactor = calculateRiskFactor(gameState, playerId);

  const reservationAnalysis = shouldReserveCard(card, gameState, playerId);

  let score = SCORING_WEIGHTS.handReduction;

  if (reservationAnalysis.reserve) {
    score += SCORING_WEIGHTS.reservationPenalty;
  } else if (reservationAnalysis.urgency >= 90) {
    score += SCORING_WEIGHTS.unleashBonus;
  }

  if (!JOKER_SUITS.includes(card.s)) {
    const suspicionLevel = getSuspicionLevel(gameState, card.s);
    if (suspicionLevel >= AI_CONFIG.suspicionThreshold) {
      score += SCORING_WEIGHTS.suspicionPenalty * suspicionLevel;
    }

    const distanceFrom7 = Math.abs(card.v - 7);
    if (distanceFrom7 <= 3 && suspicionLevel >= 0.5) {
      score += SCORING_WEIGHTS.vulnerableCardPenalty * (1 - distanceFrom7 / 3);
    }
  }

  if (isCuttingCard(card)) {
    if (shouldAvoidCutting(gameState, playerId, card)) {
      score -= 500;
    } else {
      const aiPoints = calculateHandPoints(aiHand);
      const estimatedOpponentPoints = minOpponentCards * 8;

      if (aiPoints < estimatedOpponentPoints * 0.7) {
        score += SCORING_WEIGHTS.cuttingOnly * 2;
      } else {
        score += SCORING_WEIGHTS.cuttingOnly;
      }
    }
  }

  if (isNormalCard(card)) {
    score += 100;

    const normalCardBonus = (card.v / 13) * 150;
    score += normalCardBonus;

    if (card.v >= 10) {
      score += 75;
      if (phase === 'EARLY' || phase === 'MID') {
        score += 100;

        const { hasCombo, suit } = hasReservedFinishingCombo(
          gameState,
          playerId,
        );
        if (hasCombo && card.s === suit && !reservationAnalysis.reserve) {
          score += 50;
        }
      }
    }

    if (card.v >= 4 && card.v <= 6) {
      if (phase === 'LATE') {
        score += 50;
      }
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
      const isRequestingSuit = true;

      if (isAceOfSpades(card)) {
        if (gameState.activePenaltyCount > 0) {
          if (isSafeToCondense(gameState, playerId)) {
            if (shouldAllowCondensing(gameState, playerId, isRequestingSuit)) {
              score +=
                SCORING_WEIGHTS.aceControlValue +
                SCORING_WEIGHTS.penaltyNeutralization +
                50;
            } else {
              score +=
                SCORING_WEIGHTS.aceControlValue +
                SCORING_WEIGHTS.penaltyNeutralization;
            }
          } else {
            score -= 200;
          }
        } else if (aiHand.length === 1) {
          score += SCORING_WEIGHTS.aceControlValue * 2;
        } else {
          const spadeCount = aiHand.filter(
            (c) => c.s === 'S' && !isAce(c),
          ).length;
          if (spadeCount >= 2 && phase === 'LATE') {
            score += SCORING_WEIGHTS.aceControlValue;
          } else {
            score -= 50;
          }
        }
      } else {
        if (phase === 'LATE' || aiHand.length <= 3 || riskFactor >= 0.8) {
          score += SCORING_WEIGHTS.aceControlValue * 0.8;
        } else {
          score -= 30;
        }
      }
    }

    if (isPenaltyCard(card) && !isAce(card)) {
      if (gameState.activePenaltyCount > 0) {
        score += SCORING_WEIGHTS.penaltyNeutralization;
        if (result.type === NextActionType.TRANSFER_PENALTY) {
          score += 50;
        }
      } else {
        if (minOpponentCards >= 4) {
          score += 30;
        }
      }
    }

    if (isSkipCard(card)) {
      const { hasCombo, suit } = hasReservedFinishingCombo(gameState, playerId);

      if (minOpponentCards <= 2) {
        score += SCORING_WEIGHTS.emergencyDisruptionBonus;
      } else if (minOpponentCards <= 3) {
        score += SCORING_WEIGHTS.opponentBlockingBonus;
      }

      if (phase === 'LATE' && aiHand.length <= 4) {
        score += SCORING_WEIGHTS.skipChainPotential;
      } else if (minOpponentCards > 3 && phase !== 'LATE') {
        if (hasCombo && card.s === suit) {
          score -= 100;
        } else {
          score -= 40;
        }
      }

      const memory = initializeMemory(gameState.gameId);
      const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
      const requestCount = memory.opponentRequestedSuits.get(currentSuit) || 0;
      if (requestCount >= 1 && minOpponentCards <= 4) {
        score += 60;
      }

      if (
        hasCombo &&
        card.s === suit &&
        aiHand.length > 4 &&
        minOpponentCards > 4
      ) {
        score -= 250;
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
      if (minOpponentCards <= 2) {
        score += SCORING_WEIGHTS.opponentDisruption * 2;
      } else {
        score += SCORING_WEIGHTS.skipChainPotential * 0.5;
      }
    }
  }

  if (isFinishingPhase(gameState, playerId)) {
    score += SCORING_WEIGHTS.finishingPotential * 1.5;
  }

  if (aiHand.length === 1) {
    score += SCORING_WEIGHTS.finishingPotential * 2;
  } else if (aiHand.length === 2) {
    score += SCORING_WEIGHTS.finishingPotential;
  }

  if (phase === 'EARLY') {
    if (isNormalCard(card) && card.v >= 10) {
      score += 100;
    }
  } else if (phase === 'LATE') {
    if (isSkipCard(card) || isAce(card)) {
      score += SCORING_WEIGHTS.finishingPotential * 0.5;
    }
  }

  if (riskFactor >= 0.85) {
    if (isSkipCard(card) || isPenaltyCard(card)) {
      score += 100;
    }
  }

  return score;
};

// ===== COMBO ANALYSIS =====

export interface ComboOpportunity {
  type:
    | 'CUTTING'
    | 'CUTTING_SKIP'
    | 'PENALTY_CUT_SKIP'
    | 'SKIP_CHAIN'
    | 'PENALTY_STACK';
  cards: Card[];
  score: number;
  reasoning: string;
  priority: number;
}

export const findCombos = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): ComboOpportunity[] => {
  const combos: ComboOpportunity[] = [];
  const cuttingCards = hand.filter(isCuttingCard);
  const skipCards = hand.filter(isSkipCard);
  const penaltyCards = hand.filter((c) => isPenaltyCard(c) && !isAce(c));

  if (skipCards.length >= 2) {
    const skipsBySuit = new Map<string, Card[]>();
    skipCards.forEach((skip) => {
      if (!skipsBySuit.has(skip.s)) {
        skipsBySuit.set(skip.s, []);
      }
      skipsBySuit.get(skip.s)!.push(skip);
    });

    skipsBySuit.forEach((skips, suit) => {
      if (skips.length >= 2) {
        const suspicion = getSuspicionLevel(gameState, suit);
        const priority = suspicion >= 0.7 ? 65 : 85;

        combos.push({
          type: 'SKIP_CHAIN',
          cards: skips,
          score: SCORING_WEIGHTS.skipChainPotential * skips.length,
          reasoning: `${skips.length}-card skip chain in ${suit}${
            suspicion >= 0.7 ? ' (CAUTION: High cutting suspicion)' : ''
          }`,
          priority,
        });
      }
    });
  }

  for (const cut of cuttingCards) {
    if (shouldAvoidCutting(gameState, playerId, cut)) continue;

    combos.push({
      type: 'CUTTING',
      cards: [cut],
      score: SCORING_WEIGHTS.cuttingOnly,
      reasoning: 'Single cutting card',
      priority: 60,
    });

    const sameSkip = skipCards.find((c) => c.s === cut.s);
    if (sameSkip) {
      combos.push({
        type: 'CUTTING_SKIP',
        cards: [cut, sameSkip],
        score: SCORING_WEIGHTS.cuttingSkipCombo,
        reasoning: 'Cutting followed by skip',
        priority: 75,
      });

      const samePenalty = penaltyCards.find((c) => c.s === cut.s);
      if (samePenalty) {
        combos.push({
          type: 'PENALTY_CUT_SKIP',
          cards: [samePenalty, cut, sameSkip],
          score: SCORING_WEIGHTS.cuttingPenaltySkipChain,
          reasoning: 'Penalty + cutting + skip chain',
          priority: 90,
        });
      }
    }
  }

  if (penaltyCards.length >= 2) {
    const penaltyBySuit = new Map<string, Card[]>();
    penaltyCards.forEach((p) => {
      if (!penaltyBySuit.has(p.s)) {
        penaltyBySuit.set(p.s, []);
      }
      penaltyBySuit.get(p.s)!.push(p);
    });

    penaltyBySuit.forEach((penalties, suit) => {
      if (penalties.length >= 2) {
        const totalPenalty = penalties.reduce((sum, p) => {
          if (isJoker(p)) return sum + 5;
          if (p.v === 3) return sum + 3;
          if (p.v === 2) return sum + 2;
          return sum;
        }, 0);

        combos.push({
          type: 'PENALTY_STACK',
          cards: penalties,
          score: totalPenalty * 15,
          reasoning: `Penalty stack of ${totalPenalty} cards in ${suit}`,
          priority: 70,
        });
      }
    });
  }

  return combos.sort((a, b) => b.priority - a.priority);
};

// ===== BEST CARD FINDER =====

export const findBestPlayableCard = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): Card | null => {
  const playableCards = hand.filter((card) => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableCards.length === 0) return null;

  gameState.playedCards?.forEach((card) => updateCardMemory(gameState, card));

  const {
    hasCombo,
    cards: comboCards,
    suit: comboSuit,
  } = hasReservedFinishingCombo(gameState, playerId);
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;

  if (hasCombo && comboSuit === currentSuit && hand.length <= 3) {
    const comboCard = comboCards.find((c) => playableCards.includes(c));
    if (comboCard) {
      return comboCard;
    }
  }

  if (hasCombo && minOpponentCards <= 3) {
    const urgentComboCard = comboCards.find((c) => playableCards.includes(c));
    if (urgentComboCard) {
      return urgentComboCard;
    }
  }

  const scoredCards = playableCards.map((card) => {
    const score = evaluateCard(card, gameState, playerId);
    const reservation = shouldReserveCard(card, gameState, playerId);

    return {
      card,
      score,
      isReserved: reservation.reserve,
      reservationReason: reservation.reason,
    };
  });

  scoredCards.sort((a, b) => b.score - a.score);

  const reservedCards = scoredCards.filter((sc) => sc.isReserved);

  if (Math.random() < AI_CONFIG.errorRate) {
    const topCards = scoredCards.slice(0, Math.min(3, scoredCards.length));
    return topCards[Math.floor(Math.random() * topCards.length)].card;
  }

  return scoredCards[0].card;
};

// ===== LATE GAME DEFENSE STRATEGY =====

export const shouldUseLateGameDefense = (
  gameState: GameState,
  playerId: string,
): Card | null => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const phase = getGamePhase(gameState, playerId);
  const memory = initializeMemory(gameState.gameId);
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  const opponentRequestedSuit =
    memory.opponentRequestedSuits.get(currentSuit) >= 1;

  if (minOpponentCards <= 2 && phase === 'LATE') {
    const hand = gameState.players[playerId].hand;

    if (opponentRequestedSuit) {
      const aces = hand.filter(
        (c) => isAce(c) && canPlayCard(c, gameState).canPlay,
      );
      if (aces.length > 0) {
        return aces[0];
      }
    }

    const penalties = hand.filter(
      (c) =>
        (isPenaltyCard(c) || isAceOfSpades(c)) &&
        canPlayCard(c, gameState).canPlay,
    );
    if (penalties.length > 0) {
      return penalties[0];
    }

    const skips = hand.filter(
      (c) => isSkipCard(c) && canPlayCard(c, gameState).canPlay,
    );
    if (skips.length > 0) {
      return skips[0];
    }

    if (skips.length === 1 && hand.length > 2) {
      return null;
    }
  }

  return null;
};

// ===== STRATEGIC DECISIONS =====

export interface StrategyDecision {
  strategy:
    | 'PENALTY'
    | 'EMERGENCY'
    | 'SKIP_CHAIN'
    | 'ACE'
    | 'COMBO'
    | 'REGULAR'
    | 'DRAW'
    | 'LATE_DEFENSE'
    | 'SUSPICIOUS_SKIP';
  priority: number;
  reasoning: string;
  cardToPlay?: Card;
  shouldDraw?: boolean;
  suspicionLevel?: number;
}

export const shouldHandlePenalty = (
  gameState: GameState,
  playerId: string,
): StrategyDecision | null => {
  if (gameState.activePenaltyCount === 0) return null;

  const hand = gameState.players[playerId].hand;
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  const aceOfSpades = hand.find((card) => isAceOfSpades(card));
  if (aceOfSpades) {
    const { canPlay } = canPlayCard(aceOfSpades, gameState);
    if (canPlay) {
      if (hand.length === 1) {
        return {
          strategy: 'PENALTY',
          priority: 100,
          reasoning: 'Ace of Spades as last card',
          cardToPlay: aceOfSpades,
        };
      }

      if (isSafeToCondense(gameState, playerId)) {
        const isRequestingSuit = true;
        if (shouldAllowCondensing(gameState, playerId, isRequestingSuit)) {
          return {
            strategy: 'PENALTY',
            priority: 95,
            reasoning: `Condensing ${gameState.activePenaltyCount} penalties with Ace of Spades (finishing phase, opponent has ${minOpponentCards} cards)`,
            cardToPlay: aceOfSpades,
          };
        } else {
          return {
            strategy: 'PENALTY',
            priority: 90,
            reasoning: `Ace of Spades condenses ${gameState.activePenaltyCount} penalties (opponent has ${minOpponentCards} cards) - not in finishing phase, saving condense`,
            cardToPlay: aceOfSpades,
          };
        }
      }
    }
  }

  const penaltyCards = hand.filter(
    (card) => isPenaltyCard(card) && !isAce(card),
  );

  let bestPenaltyCard: Card | null = null;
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
        bestPenaltyCard = card;
      }
    }
  }

  if (bestPenaltyCard) {
    return {
      strategy: 'PENALTY',
      priority: 85,
      reasoning: 'Transfer or reduce penalty with 2/3/Joker',
      cardToPlay: bestPenaltyCard,
    };
  }

  return {
    strategy: 'PENALTY',
    priority: 50,
    reasoning: `Drawing ${gameState.activePenaltyCount} penalty cards (no safe condensing option)`,
    shouldDraw: true,
  };
};

export const shouldUseEmergencyDisruption = (
  gameState: GameState,
  playerId: string,
): StrategyDecision | null => {
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (minOpponentCards > 2) return null;

  const hand = gameState.players[playerId].hand;

  const skips = hand.filter(
    (c) => isSkipCard(c) && canPlayCard(c, gameState).canPlay,
  );
  if (skips.length > 0) {
    return {
      strategy: 'EMERGENCY',
      priority: 95,
      reasoning: `Opponent has ${minOpponentCards} cards - emergency skip`,
      cardToPlay: skips[0],
    };
  }

  const penalties = hand.filter(
    (c) => isPenaltyCard(c) && canPlayCard(c, gameState).canPlay,
  );
  if (penalties.length > 0) {
    return {
      strategy: 'EMERGENCY',
      priority: 90,
      reasoning: `Opponent has ${minOpponentCards} cards - emergency penalty`,
      cardToPlay: penalties[0],
    };
  }

  const aces = hand.filter(
    (c) => isAce(c) && canPlayCard(c, gameState).canPlay,
  );
  if (aces.length > 0) {
    return {
      strategy: 'EMERGENCY',
      priority: 85,
      reasoning: `Opponent has ${minOpponentCards} cards - change suit`,
      cardToPlay: aces[0],
    };
  }

  return {
    strategy: 'EMERGENCY',
    priority: 90,
    reasoning: `Opponent has ${minOpponentCards} cards - emergency disruption needed`,
  };
};

export const shouldUseSkipChain = (
  gameState: GameState,
  playerId: string,
): StrategyDecision | null => {
  const hand = gameState.players[playerId].hand;
  const skipCards = hand.filter((card) => isSkipCard(card));

  if (skipCards.length === 0) return null;

  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const phase = getGamePhase(gameState, playerId);

  const playableSkip = skipCards.find((card) => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (!playableSkip) return null;

  const suspicion = getSuspicionLevel(gameState, playableSkip.s);
  if (suspicion >= AI_CONFIG.suspicionThreshold) {
    const saferSkip = skipCards.find((s) => {
      const { canPlay } = canPlayCard(s, gameState);
      const sSuspicion = getSuspicionLevel(gameState, s.s);
      return canPlay && sSuspicion < AI_CONFIG.suspicionThreshold;
    });

    if (saferSkip) {
      return {
        strategy: 'SKIP_CHAIN',
        priority: 75,
        reasoning: `Using safer skip card (avoiding ${
          playableSkip.s
        } due to cutting suspicion: ${(suspicion * 100).toFixed(0)}%)`,
        cardToPlay: saferSkip,
        suspicionLevel: suspicion,
      };
    }
  }

  if (skipCards.length >= 2) {
    return {
      strategy: 'SKIP_CHAIN',
      priority: 80,
      reasoning: `${skipCards.length} skip cards available for chain`,
      cardToPlay: playableSkip,
    };
  }

  if ((phase === 'LATE' || minOpponentCards <= 3) && skipCards.length >= 1) {
    return {
      strategy: 'SKIP_CHAIN',
      priority: 75,
      reasoning: 'Strategic skip timing for late game',
      cardToPlay: playableSkip,
    };
  }

  if (minOpponentCards > 3 && phase !== 'LATE') {
    return null;
  }

  return {
    strategy: 'SKIP_CHAIN',
    priority: 65,
    reasoning: 'Skip card available',
    cardToPlay: playableSkip,
  };
};

export const shouldUseAce = (
  gameState: GameState,
  playerId: string,
): StrategyDecision | null => {
  const hand = gameState.players[playerId].hand;
  const aces = hand.filter((card) => isAce(card));

  if (aces.length === 0) return null;

  const phase = getGamePhase(gameState, playerId);
  const aceOfSpades = aces.find((ace) => isAceOfSpades(ace));
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  if (aceOfSpades) {
    const { canPlay } = canPlayCard(aceOfSpades, gameState);
    if (canPlay) {
      if (gameState.activePenaltyCount > 0) {
        return null;
      }

      if (hand.length === 1) {
        return {
          strategy: 'ACE',
          priority: 100,
          reasoning: 'Ace of Spades as last card',
          cardToPlay: aceOfSpades,
        };
      }

      const spadeCount = hand.filter((c) => c.s === 'S' && !isAce(c)).length;

      if ((phase === 'LATE' || hand.length <= 4) && spadeCount >= 2) {
        return {
          strategy: 'ACE',
          priority: 75,
          reasoning: 'Ace of Spades with multiple spades for suit control',
          cardToPlay: aceOfSpades,
        };
      }
    }
  }

  if (phase === 'LATE' || hand.length <= 5 || minOpponentCards <= 3) {
    const playableAce = aces.find((ace) => {
      const { canPlay } = canPlayCard(ace, gameState);
      return canPlay && !isAceOfSpades(ace);
    });

    if (playableAce) {
      return {
        strategy: 'ACE',
        priority: 70,
        reasoning: 'Ace for late game suit control',
        cardToPlay: playableAce,
      };
    }
  }

  return null;
};

export const shouldExecuteCombo = (
  gameState: GameState,
  playerId: string,
): StrategyDecision | null => {
  const combos = findCombos(
    gameState.players[playerId].hand,
    gameState,
    playerId,
  );

  if (combos.length === 0) return null;

  const bestCombo = combos[0];

  if (bestCombo.priority >= 75) {
    const firstCard = bestCombo.cards[0];
    const { canPlay } = canPlayCard(firstCard, gameState);

    if (canPlay) {
      return {
        strategy: 'COMBO',
        priority: bestCombo.priority,
        reasoning: bestCombo.reasoning,
        cardToPlay: firstCard,
      };
    }
  }

  return null;
};

export const shouldOptionallySkipCard = (
  gameState: GameState,
  playerId: string,
): StrategyDecision | null => {
  const hand = gameState.players[playerId].hand;
  const playableCards = hand.filter((c) => canPlayCard(c, gameState).canPlay);

  if (playableCards.length === 0) return null;

  const vulnerableCards = playableCards.filter((card) => {
    if (JOKER_SUITS.includes(card.s)) return false;

    const suspicion = getSuspicionLevel(gameState, card.s);
    const isVulnerable = card.v >= 4 && card.v <= 10;

    return isVulnerable && suspicion >= AI_CONFIG.suspicionThreshold;
  });

  if (vulnerableCards.length === 0) return null;

  const safeCards = playableCards.filter((c) => !vulnerableCards.includes(c));

  if (safeCards.length > 0) {
    const bestSafe = safeCards.reduce((best, card) => {
      const score = evaluateCard(card, gameState, playerId);
      const bestScore = evaluateCard(best, gameState, playerId);
      return score > bestScore ? card : best;
    });

    const worstVulnerable = vulnerableCards[0];
    const suspicion = getSuspicionLevel(gameState, worstVulnerable.s);

    return {
      strategy: 'SUSPICIOUS_SKIP',
      priority: 80,
      reasoning: `Skipping vulnerable ${worstVulnerable.v} of ${
        worstVulnerable.s
      } (cutting suspicion: ${(suspicion * 100).toFixed(
        0,
      )}%) - playing safer alternative`,
      cardToPlay: bestSafe,
      suspicionLevel: suspicion,
    };
  }

  return null;
};

// ===== SUIT SELECTION STRATEGY =====

export const selectOptimalSuit = (
  gameState: GameState,
  playerId: string,
): string => {
  const hand = gameState.players[playerId].hand;
  const memory = initializeMemory(gameState.gameId);
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  const suitCounts = new Map<string, number>();
  const suitStrengths = new Map<string, number>();
  const suitHasSkip = new Map<string, boolean>();
  const suitHasSeven = new Map<string, boolean>();

  hand.forEach((card) => {
    if (!JOKER_SUITS.includes(card.s) && card.v !== ACE_VALUE) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);

      let strength = 1;
      if (isCuttingCard(card)) {
        strength += 2;
        suitHasSeven.set(card.s, true);
      }
      if (isSkipCard(card)) {
        strength += 1.5;
        suitHasSkip.set(card.s, true);
      }
      if (isPenaltyCard(card)) strength += 1;
      if (card.v >= 10) strength += 0.5;

      suitStrengths.set(card.s, (suitStrengths.get(card.s) || 0) + strength);
    }
  });

  let bestSuit = 'H';
  let maxScore = 0;

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const count = suitCounts.get(suit) || 0;
    const strength = suitStrengths.get(suit) || 0;
    const requestCount = memory.opponentRequestedSuits.get(suit) || 0;
    const deadSuitProb = calculateDeadSuitProbability(gameState, suit);
    const suspicion = getSuspicionLevel(gameState, suit);

    let suitScore = count * 10 + strength * 5;

    if (suspicion >= 0.7) {
      suitScore -= 40;
    } else if (suspicion >= 0.5) {
      suitScore -= 20;
    }

    if (requestCount >= 2) {
      suitScore -= 30;
    } else if (requestCount >= 1 && minOpponentCards <= 3) {
      suitScore -= 20;
    }

    if (suitHasSkip.get(suit)) {
      suitScore += 15;
    }

    if (deadSuitProb > 0.6) {
      suitScore += 25;
    }

    if (
      suitHasSeven.get(suit) &&
      !shouldAvoidCutting(
        gameState,
        playerId,
        hand.find((c) => c.s === suit && isCuttingCard(c))!,
      )
    ) {
      const handPoints = calculateHandPoints(hand);
      if (handPoints < 60) {
        suitScore += 30;
      }
    }

    if (count >= 3) {
      suitScore += 20;
    }

    if (suitScore > maxScore) {
      maxScore = suitScore;
      bestSuit = suit;
    }
  });

  memory.opponentRequestedSuits.set(
    bestSuit,
    (memory.opponentRequestedSuits.get(bestSuit) || 0) + 1,
  );

  return bestSuit;
};

// ===== MAIN DECISION LOGIC =====

export const makeStrategicDecision = (
  gameState: GameState,
  playerId: string,
): StrategyDecision => {
  const phase = getGamePhase(gameState, playerId);
  const opponents = Object.values(gameState.players).filter(
    (p) => p !== gameState.players[playerId],
  );
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  Object.keys(gameState.players).forEach((oppId) => {
    if (oppId !== playerId) {
      updateOpponentProfile(gameState, playerId, oppId);
    }
  });

  const {
    hasCombo,
    cards: comboCards,
    suit: comboSuit,
  } = hasReservedFinishingCombo(gameState, playerId);
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  const hand = gameState.players[playerId].hand;

  if (
    hasCombo &&
    comboSuit === currentSuit &&
    hand.length <= 3 &&
    minOpponentCards >= 4
  ) {
    const unleashCard = comboCards.find(
      (c) => canPlayCard(c, gameState).canPlay,
    );
    if (unleashCard) {
      return {
        strategy: 'COMBO',
        priority: 98,
        reasoning: `🎯 UNLEASHING reserved ${comboSuit} combo - perfect finishing opportunity (SR-02)`,
        cardToPlay: unleashCard,
      };
    }
  }

  if (hasCombo && minOpponentCards <= 3) {
    const defensiveCard = comboCards.find(
      (c) => canPlayCard(c, gameState).canPlay,
    );
    if (defensiveCard) {
      return {
        strategy: 'COMBO',
        priority: 96,
        reasoning: `🚨 Deploying reserved card defensively - opponent at ${minOpponentCards} cards (SR-03)`,
        cardToPlay: defensiveCard,
      };
    }
  }

  const lateDefenseCard = shouldUseLateGameDefense(gameState, playerId);
  if (lateDefenseCard) {
    return {
      strategy: 'LATE_DEFENSE',
      priority: 100,
      reasoning: 'Late game defense - opponent close to winning',
      cardToPlay: lateDefenseCard,
    };
  }

  const penaltyDecision = shouldHandlePenalty(gameState, playerId);
  if (penaltyDecision) return penaltyDecision;

  const emergencyDecision = shouldUseEmergencyDisruption(gameState, playerId);
  if (emergencyDecision && emergencyDecision.priority >= 90)
    return emergencyDecision;

  const optionalSkipDecision = shouldOptionallySkipCard(gameState, playerId);
  if (optionalSkipDecision) return optionalSkipDecision;

  const comboDecision = shouldExecuteCombo(gameState, playerId);
  if (comboDecision && comboDecision.priority >= 85) return comboDecision;

  const skipDecision = shouldUseSkipChain(gameState, playerId);
  if (skipDecision && skipDecision.priority >= 75) return skipDecision;

  const aceDecision = shouldUseAce(gameState, playerId);
  if (aceDecision && aceDecision.priority >= 75) return aceDecision;

  const bestCard = findBestPlayableCard(hand, gameState, playerId);

  if (bestCard) {
    const reservationCheck = shouldReserveCard(bestCard, gameState, playerId);

    if (reservationCheck.reserve && reservationCheck.urgency < 70) {
      const alternativeCards = hand.filter((c) => {
        if (c === bestCard) return false;
        const { canPlay } = canPlayCard(c, gameState);
        if (!canPlay) return false;

        const altReservation = shouldReserveCard(c, gameState, playerId);
        return !altReservation.reserve;
      });

      if (alternativeCards.length > 0) {
        const bestAlternative = alternativeCards.reduce((best, card) => {
          const score = evaluateCard(card, gameState, playerId);
          const bestScore = evaluateCard(best, gameState, playerId);
          return score > bestScore ? card : best;
        });

        return {
          strategy: 'REGULAR',
          priority: 50,
          reasoning: `💎 Patience: Playing alternative card, reserving ${bestCard.v}${bestCard.s} - ${reservationCheck.reason}`,
          cardToPlay: bestAlternative,
        };
      }
    }

    return {
      strategy: 'REGULAR',
      priority: 50,
      reasoning:
        reservationCheck.urgency >= 90
          ? `⚡ ${reservationCheck.reason}`
          : 'Standard card play',
      cardToPlay: bestCard,
    };
  }

  return {
    strategy: 'DRAW',
    priority: 10,
    reasoning: 'No playable cards available',
    shouldDraw: true,
  };
};

// ===== GAME ASSESSMENT =====

export interface GameAssessment {
  phase: GamePhase;
  winProbability: number;
  threatLevel: number;
  strategy: string;
  riskFactor: number;
  comboOpportunities: number;
  opponentWeaknesses: string[];
  recommendedActions: string[];
  handPoints: number;
  opponentEstimatedPoints: number;
  cuttingOpportunity: boolean;
  condensingSafe: boolean;
  suspicionLevels: Map<string, number>;
  finishingPhase: boolean;
  reservedCombo: { hasCombo: boolean; cards: number; suit: string };
  patienceScore: number;
}

export const assessGameState = (
  gameState: GameState,
  playerId: string,
): GameAssessment => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);

  const phase = getGamePhase(gameState, playerId);
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));
  const aiCards = aiHand.length;
  const riskFactor = calculateRiskFactor(gameState, playerId);
  const memory = initializeMemory(gameState.gameId);

  const specialCards = aiHand.filter(
    (card) =>
      isSkipCard(card) ||
      isAce(card) ||
      isPenaltyCard(card) ||
      isCuttingCard(card),
  ).length;

  const combos = findCombos(aiHand, gameState, playerId);
  const handPoints = calculateHandPoints(aiHand);
  const opponentEstimatedPoints = minOpponentCards * 8;
  const condensingSafe = isSafeToCondense(gameState, playerId);
  const finishingPhase = isFinishingPhase(gameState, playerId);

  const suspicionLevels = new Map<string, number>();
  ['H', 'D', 'S', 'C'].forEach((suit) => {
    suspicionLevels.set(suit, getSuspicionLevel(gameState, suit));
  });

  const {
    hasCombo,
    cards: reservedCards,
    suit: reservedSuit,
  } = hasReservedFinishingCombo(gameState, playerId);

  let winProbability = 0.5;

  if (aiCards < minOpponentCards) winProbability += 0.25;
  else if (aiCards > minOpponentCards + 3) winProbability -= 0.25;

  winProbability += (specialCards / Math.max(aiCards, 1)) * 0.35;

  if (combos.length > 0) {
    winProbability += 0.15;
  }

  if (handPoints < opponentEstimatedPoints * 0.7) {
    winProbability += 0.1;
  }

  if (hasCombo && finishingPhase) {
    winProbability += 0.2;
  }

  const threatLevel = riskFactor;
  let strategy: string;

  if (threatLevel > 0.8) {
    strategy = 'EMERGENCY_DEFENSE';
  } else if (threatLevel > 0.6) {
    strategy = 'DEFENSIVE';
  } else if (winProbability > 0.7) {
    strategy = 'AGGRESSIVE_OFFENSE';
  } else if (hasCombo && !finishingPhase) {
    strategy = 'PATIENT_RESERVATION';
  } else if (combos.length > 0) {
    strategy = 'COMBO_FOCUSED';
  } else {
    strategy = 'BALANCED';
  }

  const opponentWeaknesses: string[] = [];

  if (minOpponentCards <= 2) {
    opponentWeaknesses.push('Low card count - vulnerable to disruption');
  }

  const overRequestedSuits = Array.from(memory.opponentRequestedSuits.entries())
    .filter(([, count]) => count >= 2)
    .map(([suit]) => suit);

  if (overRequestedSuits.length > 0) {
    opponentWeaknesses.push(
      `Over-requesting suits: ${overRequestedSuits.join(
        ', ',
      )} - likely fishing for cut`,
    );
  }

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const deadProb = calculateDeadSuitProbability(gameState, suit);
    if (deadProb > 0.7) {
      opponentWeaknesses.push(
        `${suit} suit likely exhausted (${(deadProb * 100).toFixed(0)}%)`,
      );
    }
  });

  const recommendedActions: string[] = [];

  if (hasCombo) {
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    if (currentSuit === reservedSuit && aiCards <= 3) {
      recommendedActions.push(
        `🎯 PERFECT TIMING: Unleash reserved ${reservedSuit} combo (${reservedCards.length} cards) for finish!`,
      );
    } else if (minOpponentCards > 4 && aiCards > 4) {
      recommendedActions.push(
        `💎 PATIENCE: Holding ${reservedSuit} combo (${reservedCards.length} cards) for better opportunity`,
      );
    } else if (minOpponentCards <= 3) {
      recommendedActions.push(
        `🚨 URGENT: Deploy reserved ${reservedSuit} combo defensively - opponent at ${minOpponentCards} cards!`,
      );
    }
  }

  if (combos.length > 0) {
    recommendedActions.push(`Execute ${combos[0].type.toLowerCase()} combo`);
  }

  const cuttingCards = aiHand.filter(isCuttingCard);
  const cuttingOpportunity = cuttingCards.some(
    (c) => !shouldAvoidCutting(gameState, playerId, c),
  );

  if (cuttingOpportunity && handPoints < opponentEstimatedPoints) {
    recommendedActions.push(
      `Cutting opportunity available - AI points: ${handPoints}, Est. opponent: ${opponentEstimatedPoints}`,
    );
  }

  if (riskFactor >= 0.85) {
    recommendedActions.push(
      'CRITICAL: Prioritize disruption - opponent close to winning',
    );
  } else if (riskFactor >= 0.7) {
    recommendedActions.push('HIGH RISK: Focus on blocking opponent');
  }

  if (!condensingSafe && gameState.activePenaltyCount > 0) {
    recommendedActions.push(
      `⚠️ CONDENSING NOT SAFE: Opponent has ${minOpponentCards} cards (need 5+)`,
    );
  } else if (condensingSafe && gameState.activePenaltyCount >= 5) {
    if (finishingPhase) {
      recommendedActions.push(
        `✓ Condensing ALLOWED: In finishing phase, opponent has ${minOpponentCards} cards`,
      );
    } else {
      recommendedActions.push(
        `⚠️ Condensing possible but NOT in finishing phase - hold for endgame`,
      );
    }
  }

  const highSuspicionSuits = Array.from(suspicionLevels.entries())
    .filter(([, level]) => level >= 0.7)
    .map(([suit, level]) => `${suit} (${(level * 100).toFixed(0)}%)`);

  if (highSuspicionSuits.length > 0) {
    recommendedActions.push(
      `🚨 HIGH CUTTING SUSPICION: Avoid suits ${highSuspicionSuits.join(', ')}`,
    );
  }

  const mediumSuspicionSuits = Array.from(suspicionLevels.entries())
    .filter(([, level]) => level >= 0.5 && level < 0.7)
    .map(([suit, level]) => `${suit} (${(level * 100).toFixed(0)}%)`);

  if (mediumSuspicionSuits.length > 0) {
    recommendedActions.push(
      `⚠️ Moderate cutting suspicion: ${mediumSuspicionSuits.join(', ')}`,
    );
  }

  if (finishingPhase) {
    recommendedActions.push(
      '🎯 FINISHING PHASE: Condensed plays have highest priority',
    );
  }

  let patienceScore = 0.5;
  if (hasCombo && !finishingPhase && minOpponentCards >= 5) {
    patienceScore = 0.9;
  } else if (hasCombo && minOpponentCards <= 3) {
    patienceScore = 0.3;
  } else if (!hasCombo && phase === 'EARLY') {
    patienceScore = 0.7;
  }

  if (phase === 'LATE' && aiCards <= 3) {
    recommendedActions.push('Focus on finishing sequences with skip chains');
  }

  const skipCards = aiHand.filter(isSkipCard).length;
  if (skipCards >= 2) {
    recommendedActions.push(
      `${skipCards} skip cards available - prepare chain`,
    );
  }

  return {
    phase,
    winProbability: Math.max(0.1, Math.min(0.9, winProbability)),
    threatLevel,
    strategy,
    riskFactor,
    comboOpportunities: combos.length,
    opponentWeaknesses,
    recommendedActions,
    handPoints,
    opponentEstimatedPoints,
    cuttingOpportunity,
    condensingSafe,
    suspicionLevels,
    finishingPhase,
    reservedCombo: {
      hasCombo,
      cards: reservedCards.length,
      suit: reservedSuit,
    },
    patienceScore,
  };
};

// ===== EXPORT UTILITIES =====

export const getAIDecision = (gameState: GameState, playerId: string) => {
  const decision = makeStrategicDecision(gameState, playerId);
  const assessment = assessGameState(gameState, playerId);

  return {
    decision,
    assessment,
    selectedSuit:
      decision.cardToPlay &&
      (isAce(decision.cardToPlay) || isJoker(decision.cardToPlay))
        ? selectOptimalSuit(gameState, playerId)
        : undefined,
  };
};

export const trackOpponentMove = (
  gameState: GameState,
  playerId: string,
  opponentId: string,
  playedCard: Card,
): void => {
  if (playerId === opponentId) return;
  updateOpponentSuspicion(gameState, playerId, playedCard);
  updateCardMemory(gameState, playedCard);
};

export const getSuspicionReport = (
  gameState: GameState,
): {
  suit: string;
  suspicionLevel: number;
  reasons: string[];
}[] => {
  const memory = initializeMemory(gameState.gameId);
  const report: {
    suit: string;
    suspicionLevel: number;
    reasons: string[];
  }[] = [];

  ['H', 'D', 'S', 'C'].forEach((suit) => {
    const suspicion = getSuspicionLevel(gameState, suit);
    const reasons: string[] = [];

    if (memory.sevenTracking.get(suit)) {
      reasons.push('7 already played - no risk');
    } else {
      const penaltyPlays = memory.opponentPenaltyPlaysInSuit.get(suit) || 0;
      if (penaltyPlays > 0) {
        reasons.push(`${penaltyPlays} penalty card(s) played in this suit`);
      }

      const requestCount = memory.opponentRequestedSuits.get(suit) || 0;
      if (requestCount >= 2) {
        reasons.push(`Suit requested ${requestCount} times (setting up cut?)`);
      }

      const avoidCount = memory.opponentAvoidedHighCards.get(suit) || 0;
      if (avoidCount >= 2) {
        reasons.push(`Opponent avoided high cards ${avoidCount} times`);
      }

      if (reasons.length === 0) {
        reasons.push('No suspicious activity detected');
      }
    }

    report.push({
      suit,
      suspicionLevel: suspicion,
      reasons,
    });
  });

  return report.sort((a, b) => b.suspicionLevel - a.suspicionLevel);
};

export const resetMemory = (gameId: string) => {
  gameMemory.delete(gameId);
};
