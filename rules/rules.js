// src/rules.js

// Constants
const SUITS = [
  'H', // Hearts
  'S', // Spades
  'C', // Clubs
  'D', // Diamonds
  'R', // Red
  'B', // Black
];

const VALUES = { TWO: 2, THREE: 3, EIGHT: 8, JACK: 11, ACE: 15 };
const JOKER_PENALTY = 5;
const MASTER_CARD = { v: VALUES.ACE, s: 'S' };

// Arrays instead of Sets for better performance with small collections
const PENALTY_VALUES = [VALUES.TWO, VALUES.THREE, 50];

const JOKER_SUITS = ['R', 'B'];
const RED_SUITS = ['H', 'D'];
const BLACK_SUITS = ['S', 'C'];

// Enum
const NextActionType = {
  INVALID_MOVE: 'INVALID_MOVE',
  PLAY_CARD: 'PLAY_CARD',
  CHOOSE_SUIT: 'CHOOSE_SUIT',
  SKIP_TURN: 'SKIP_TURN',
  END_TURN: 'END_TURN',
  REDUCE_PENALTY: 'REDUCE_PENALTY',
  TRANSFER_PENALTY: 'TRANSFER_PENALTY',
};

// Utility Functions
const isJoker = (card) =>
  JOKER_SUITS.includes(card.s);

const isPenaltyCard = (card) =>
  PENALTY_VALUES.includes(card.v) || isJoker(card);

const isAce = (card) => card.v === VALUES.ACE;

const isMasterCard = (card) =>
  card.v === MASTER_CARD.v && card.s === MASTER_CARD.s;

const getCardPenaltyValue = (card) =>
  isJoker(card) ? JOKER_PENALTY : card.v;

const isValidJokerMove = (
  card,
  prevCard,
  selectedSuit = null,
) => {
  if (!isJoker(card) && !isJoker(prevCard)) return false;

  const jokerCard = isJoker(card) ? card : prevCard;
  const targetSuit = selectedSuit ?? (isJoker(card) ? prevCard.s : card.s);

  return jokerCard.s === 'R'
    ? RED_SUITS.includes(targetSuit)
    : BLACK_SUITS.includes(targetSuit);
};

const isBasicMatch = (
  card,
  prevCard,
  selectedSuit = null,
) => {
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

// Card Effects
const getCardEffect = (
  card,
  isPenaltyActive = false,
) => {
  if (isJoker(card)) {
    return {
      type: NextActionType.TRANSFER_PENALTY,
      allowSuitChoice: true,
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

  // Direct conditional checks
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

// Penalty Calculation
const calculatePenaltyAction = (
  playedCard,
  prevCard,
  currentPenalty,
  selectedSuit = null,
) => {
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
    return {
      type: NextActionType.TRANSFER_PENALTY,
      nextPlayerPenaltyCount: currentPenalty + playedPenalty,
      currentPenaltyCount: 0,
      message: `Color match weaker - penalty increased to ${
        currentPenalty + playedPenalty
      } cards`,
    };
  }

  const cardEffect = getCardEffect(playedCard);
  return {
    type: cardEffect.type,
    nextPlayerPenaltyCount: currentPenalty + (cardEffect.penaltyCards || 0),
    currentPenaltyCount: 0,
    message: cardEffect.message,
  };
};

// Main Validation Function
const getNextAction = (params) => {
  const {
    prevCard,
    playedCard,
    isPenaltyActive = false,
    selectedSuit = null,
    currentPenaltyCount = 0,
    nextPlayerPenaltyCount = 0,
  } = params;

  const createResult = (partial) => ({
    valid: true,
    type: NextActionType.END_TURN,
    nextPlayerPenaltyCount: 0,
    currentPenaltyCount: 0,
    message: '',
    ...partial,
  });

  const createInvalidResult = (message) => ({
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
module.exports = { getNextAction, NextActionType };