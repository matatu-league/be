// src/rules.ts

import {
  CardType as Card,
  MoveValidationParams,
  NextActionResult,
  Suit,
} from '../src/websocket/types';

// import {Card, MoveValidationParams, NextActionResult, Suit} from '@types';

// Constants
const SUITS = ['H', 'D', 'S', 'C', 'R', 'B'] as const;

const VALUES = { TWO: 2, THREE: 3, EIGHT: 8, JACK: 11, ACE: 15 } as const;
const JOKER_PENALTY = 5;
const MASTER_CARD = { v: VALUES.ACE, s: Suit.Spades };

// Arrays instead of Sets for better performance with small collections
const PENALTY_VALUES = [VALUES.TWO, VALUES.THREE, 50];

const JOKER_SUITS = [Suit.Red, Suit.Black] as const;
const RED_SUITS = [Suit.Hearts, Suit.Diamonds] as const;
const BLACK_SUITS = [Suit.Spades, Suit.Clubs] as const;

// Enum
enum NextActionType {
  INVALID_MOVE = 'INVALID_MOVE',
  PLAY_CARD = 'PLAY_CARD',
  CHOOSE_SUIT = 'CHOOSE_SUIT',
  SKIP_TURN = 'SKIP_TURN',
  END_TURN = 'END_TURN',
  REDUCE_PENALTY = 'REDUCE_PENALTY',
  TRANSFER_PENALTY = 'TRANSFER_PENALTY',
}

// Utility Functions - worklet compatible
const isJoker = (card: Card): boolean =>
  JOKER_SUITS.includes(card.s as Suit.Red | Suit.Black);

const isPenaltyCard = (card: Card): boolean =>
  PENALTY_VALUES.includes(card.v) || isJoker(card);

const isAce = (card: Card): boolean => card.v === VALUES.ACE;

const isMasterCard = (card: Card): boolean =>
  card.v === MASTER_CARD.v && card.s === MASTER_CARD.s;

const getCardPenaltyValue = (card: Card): number =>
  isJoker(card) ? JOKER_PENALTY : card.v;

const isValidJokerMove = (
  card: Card,
  prevCard: Card,
  selectedSuit?: Suit | null,
): boolean => {
  if (!isJoker(card) && !isJoker(prevCard)) return false;

  const jokerCard = isJoker(card) ? card : prevCard;
  const targetSuit: Suit =
    selectedSuit ?? (isJoker(card) ? prevCard.s : card.s);

  return jokerCard.s === Suit.Red
    ? RED_SUITS.includes(targetSuit as Suit.Hearts | Suit.Diamonds)
    : BLACK_SUITS.includes(targetSuit as Suit.Spades | Suit.Clubs);
};

const isBasicMatch = (
  card: Card,
  prevCard: Card,
  selectedSuit?: Suit | null,
): boolean => {
  if (selectedSuit) {
    return (
      card.s === selectedSuit || isValidJokerMove(card, prevCard, selectedSuit)
    );
  }
  return (
    card.v === prevCard.v ||
    card.s === prevCard.s ||
    isValidJokerMove(card, prevCard, selectedSuit)
  );
};

// Card Effects - worklet compatible
const getCardEffect = (
  card: Card,
  isPenaltyActive = false,
): Partial<NextActionResult> => {
  if (isJoker(card)) {
    return {
      type: NextActionType.TRANSFER_PENALTY,
      allowSuitChoice: false, // Fixed: Jokers don't trigger suit choice
      penaltyCards: JOKER_PENALTY,
      message: `Joker played - ${JOKER_PENALTY} cards penalty transferred`,
    };
  }

  if (isMasterCard(card) && isPenaltyActive) {
    return {
      type: NextActionType.END_TURN,
      message: 'Master card cancels all penalties',
    };
  }

  if (isAce(card) && !isPenaltyActive) {
    return {
      type: NextActionType.CHOOSE_SUIT,
      allowSuitChoice: true,
      message: 'Choose a suit for the ace',
    };
  }

  // Direct conditional checks instead of object lookup for worklet compatibility
  if (card.v === VALUES.TWO) {
    return {
      type: NextActionType.TRANSFER_PENALTY,
      penaltyCards: 2,
      message: 'Next player draws 2 cards',
    };
  }

  if (card.v === VALUES.THREE) {
    return {
      type: NextActionType.TRANSFER_PENALTY,
      penaltyCards: 3,
      message: 'Next player draws 3 cards',
    };
  }

  if (card.v === VALUES.EIGHT) {
    return {
      type: NextActionType.SKIP_TURN,
      skipTurns: 1,
      message: 'Next player skips their turn',
    };
  }

  if (card.v === VALUES.JACK) {
    return {
      type: NextActionType.SKIP_TURN,
      skipTurns: 1,
      message: 'Next player skips their turn',
    };
  }

  if (card.v === 50) {
    return {
      type: NextActionType.TRANSFER_PENALTY,
      penaltyCards: JOKER_PENALTY,
      message: 'Next player draws 5 cards',
    };
  }

  return {
    type: NextActionType.END_TURN,
    message: 'Turn ends normally',
  };
};

// Penalty Calculation - worklet compatible
const calculatePenaltyAction = (
  playedCard: Card,
  prevCard: Card,
  currentPenalty: number,
  selectedSuit?: Suit | null,
): Partial<NextActionResult> => {
  const referenceSuit = selectedSuit || prevCard.s;
  const prevPenalty = getCardPenaltyValue(prevCard);
  const playedPenalty = getCardPenaltyValue(playedCard);

  const sameValue = isPenaltyCard(prevCard) && prevPenalty === playedPenalty;
  const sameSuit = isPenaltyCard(prevCard) && referenceSuit === playedCard.s;
  const prevStronger = isPenaltyCard(prevCard) && prevPenalty > playedPenalty;
  const colorMatch = isValidJokerMove(playedCard, prevCard, selectedSuit);

  if (sameValue) {
    return {
      type: NextActionType.TRANSFER_PENALTY,
      nextPlayerPenaltyCount: playedPenalty,
      currentPenaltyCount: 0,
      message: `Penalty transferred to next player (${playedPenalty} cards)`,
    };
  }

  if (sameSuit) {
    if (prevStronger) {
      const remaining = Math.max(currentPenalty - playedPenalty, 0);
      return {
        type: NextActionType.REDUCE_PENALTY,
        nextPlayerPenaltyCount: 0,
        currentPenaltyCount: remaining,
        drawCards: remaining,
        message: `Penalty reduced by ${Math.min(
          currentPenalty,
          playedPenalty,
        )}, remaining: ${remaining} cards`,
      };
    }
    return {
      type: NextActionType.TRANSFER_PENALTY,
      nextPlayerPenaltyCount: playedPenalty,
      currentPenaltyCount: 0,
      message: `Same suit weaker card - penalty transferred (${playedPenalty} cards)`,
    };
  }

  if (colorMatch) {
    if (prevStronger) {
      const remaining = Math.max(currentPenalty - playedPenalty, 0);
      return {
        type: NextActionType.REDUCE_PENALTY,
        nextPlayerPenaltyCount: 0,
        currentPenaltyCount: remaining,
        drawCards: remaining,
        message: `Color match stronger - penalty reduced, draw ${remaining} cards`,
      };
    }
    // Fixed: Override penalty instead of adding
    return {
      type: NextActionType.TRANSFER_PENALTY,
      nextPlayerPenaltyCount: playedPenalty, // Override, don't add
      currentPenaltyCount: 0,
      message: `Color match weaker - penalty overridden to ${playedPenalty} cards`,
    };
  }

  const cardEffect = getCardEffect(playedCard);
  return {
    type: cardEffect.type!,
    nextPlayerPenaltyCount: currentPenalty + (cardEffect.penaltyCards || 0),
    currentPenaltyCount: 0,
    message: cardEffect.message!,
  };
};

// Main Validation Function - worklet ready
const getNextAction = (params: MoveValidationParams): NextActionResult => {
  'worklet';

  const {
    prevCard,
    playedCard,
    isPenaltyActive = false,
    selectedSuit = null,
    currentPenaltyCount = 0,
    nextPlayerPenaltyCount = 0,
  } = params;

  const createResult = (
    partial: Partial<NextActionResult>,
  ): NextActionResult => ({
    valid: true,
    type: NextActionType.END_TURN,
    nextPlayerPenaltyCount: 0,
    currentPenaltyCount: 0,
    message: '',
    ...partial,
  });

  const createInvalidResult = (message: string): NextActionResult => ({
    valid: false,
    type: NextActionType.INVALID_MOVE,
    nextPlayerPenaltyCount,
    currentPenaltyCount,
    message,
  });

  // First move or after master card
  if (!prevCard || (isMasterCard(prevCard) && !selectedSuit)) {
    const effect = getCardEffect(playedCard, isPenaltyActive);
    return createResult({
      nextPlayerPenaltyCount: effect.penaltyCards || 0,
      ...effect,
    });
  }

  // Basic move validation
  const isValidMove =
    isBasicMatch(playedCard, prevCard, selectedSuit) ||
    isMasterCard(playedCard) ||
    (selectedSuit && playedCard.s === selectedSuit) ||
    isAce(playedCard);

  if (!isValidMove) {
    return createInvalidResult(
      `Cannot play ${playedCard.v} of ${playedCard.s}`,
    );
  }

  // Handle active penalties
  if (isPenaltyActive && currentPenaltyCount > 0) {
    if (isMasterCard(playedCard)) {
      return createResult({
        nextPlayerPenaltyCount: 0,
        currentPenaltyCount: 0,
        ...getCardEffect(playedCard, isPenaltyActive),
      });
    }

    if (
      isPenaltyCard(playedCard) &&
      isBasicMatch(playedCard, prevCard, selectedSuit)
    ) {
      return createResult(
        calculatePenaltyAction(
          playedCard,
          prevCard,
          currentPenaltyCount,
          selectedSuit,
        ),
      );
    }

    return createInvalidResult(
      `Must play a penalty card (2 or 3) or master card when penalty is active (${currentPenaltyCount} cards pending)`,
    );
  }

  // Regular play
  const effect = getCardEffect(playedCard, isPenaltyActive);
  return createResult({
    nextPlayerPenaltyCount: effect.penaltyCards || 0,
    currentPenaltyCount: 0,
    ...effect,
  });
};

// Exports
export { getNextAction, NextActionType };