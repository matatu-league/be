// @ts-nocheck
import {
  CardType as Card,
  MoveValidationParams,
  NextActionResult,
} from '../websocket/types';

// ============================================
// WHOT CONFIGURATION
// ============================================

// Special Card Values (Whot Rules)
const VALUES = {
  HOLD_ON: 1,
  PICK_TWO: 2,
  PICK_THREE: 5,
  SUSPENSION: 8,
  GENERAL_MARKET: 14,
  WHOT: 20,
} as const;

// Whot Suits (Shapes mapped to codes: Circle, Triangle, Cross, Square, Star, Whot)
const SUITS = ['C', 'T', 'X', 'S', 'R', 'W'];

const PENALTY_CARDS = [VALUES.PICK_TWO, VALUES.PICK_THREE, VALUES.GENERAL_MARKET];

// Action Types
enum NextActionType {
  INVALID_MOVE = 'INVALID_MOVE',
  PLAY_CARD = 'PLAY_CARD',
  CHOOSE_SUIT = 'CHOOSE_SUIT',
  SKIP_TURN = 'SKIP_TURN',     // For 1 and 8 (Play again)
  END_TURN = 'END_TURN',
  TRANSFER_PENALTY = 'TRANSFER_PENALTY', // For 2, 5, 14
}

// ============================================
// UTILITY FUNCTIONS
// ============================================

/**
 * Check if card is a Whot (20) Wildcard
 */
const isWhotCard = (card: Card): boolean => card.v === VALUES.WHOT;

/**
 * Check if card carries a penalty
 */
const isPenaltyCard = (card: Card): boolean => PENALTY_CARDS.includes(card.v);

/**
 * Check if the move is a valid match
 */
const isBasicMatch = (
  card: Card,
  prevCard: Card,
  calledSuit?: string | null,
): boolean => {
  // Whot card can be played on anything
  if (isWhotCard(card)) return true;

  // If a suit was called (from previous Whot card), we must match it
  if (calledSuit) {
    return card.s === calledSuit;
  }

  // Standard Match: Same Shape (Suit) OR Same Number (Value)
  return card.s === prevCard.s || card.v === prevCard.v;
};

/**
 * Get the effect of a specific card
 */
const getCardEffect = (card: Card): Partial<NextActionResult> => {
  switch (card.v) {
    case VALUES.HOLD_ON: // 1
      return {
        type: NextActionType.SKIP_TURN,
        skipTurns: 1, // In 2-player, skipping opponent means playing again
        message: 'Hold On! Play again.',
      };
    case VALUES.PICK_TWO: // 2
      return {
        type: NextActionType.TRANSFER_PENALTY,
        penaltyCards: 2,
        message: 'Pick Two!',
      };
    case VALUES.PICK_THREE: // 5
      return {
        type: NextActionType.TRANSFER_PENALTY,
        penaltyCards: 3,
        message: 'Pick Three!',
      };
    case VALUES.SUSPENSION: // 8
      return {
        type: NextActionType.SKIP_TURN,
        skipTurns: 1, // Suspension means playing again in 2-player
        message: 'Suspension! Play again.',
      };
    case VALUES.GENERAL_MARKET: // 14
      return {
        type: NextActionType.TRANSFER_PENALTY,
        penaltyCards: 1, // General market forces opponent to pick 1
        message: 'General Market! Opponent picks 1.',
      };
    case VALUES.WHOT: // 20
      return {
        type: NextActionType.CHOOSE_SUIT,
        allowSuitChoice: true,
        message: 'I want...',
      };
    default:
      return {
        type: NextActionType.END_TURN,
        message: '',
      };
  }
};

/**
 * Calculate action when defending a penalty
 * Implements "Reverse not Stacking" logic
 */
const calculateDefenseAction = (
  playedCard: Card,
): Partial<NextActionResult> => {
  const effect = getCardEffect(playedCard);
  
  return {
    type: NextActionType.TRANSFER_PENALTY,
    // NO STACKING: The penalty count resets to the value of the new card
    // Example: Incoming 2 -> Play 2 -> Outgoing is 2 (not 4)
    nextPlayerPenaltyCount: effect.penaltyCards || 0,
    currentPenaltyCount: 0, // Clear penalty for current player
    message: `Penalty Reversed! Opponent to pick ${effect.penaltyCards}.`
  };
};

// ============================================
// MAIN VALIDATION LOGIC
// ============================================

const getNextAction = (params: MoveValidationParams): NextActionResult => {
  const {
    prevCard,
    playedCard,
    isPenaltyActive = false,
    selectedSuit = null,
    currentPenaltyCount = 0,
    nextPlayerPenaltyCount = 0,
  } = params;

  // Helper to construct success result
  const createResult = (partial: Partial<NextActionResult>): NextActionResult => ({
    valid: true,
    type: NextActionType.END_TURN,
    nextPlayerPenaltyCount: 0,
    currentPenaltyCount: 0,
    message: '',
    ...partial,
  });

  // Helper to construct error result
  const createInvalidResult = (message: string): NextActionResult => ({
    valid: false,
    type: NextActionType.INVALID_MOVE,
    nextPlayerPenaltyCount,
    currentPenaltyCount, // Maintain current state on error
    message,
  });

  // 1. Validate Move Matching
  // (We check this first. If it doesn't match color/number, you can't play it at all)
  if (prevCard && !isBasicMatch(playedCard, prevCard, selectedSuit)) {
    return createInvalidResult(`Card does not match ${selectedSuit || prevCard.s} or ${prevCard.v}`);
  }

  // 2. Handle Active Penalty Defense
  if (isPenaltyActive && currentPenaltyCount > 0) {
    // To defend, you must play a card of the SAME RANK (Value)
    // e.g. If incoming is '2', you must play '2'. Suit match alone is not enough for defense.
    const isDefense = playedCard.v === prevCard.v;

    if (isDefense && isPenaltyCard(playedCard)) {
      return createResult(calculateDefenseAction(playedCard));
    }

    // If we are here, the player tried to play a card that matches the suit
    // but is NOT a defense card (e.g. playing 5 Circle on 2 Circle).
    // In strict Whot, you cannot play a non-defense card during penalty. You must pick.
    return createInvalidResult(`Must play a ${prevCard.v} to defend or Pick cards.`);
  }

  // 3. Normal Play (No active penalty)
  const effect = getCardEffect(playedCard);
  
  return createResult({
    nextPlayerPenaltyCount: effect.penaltyCards || 0,
    currentPenaltyCount: 0,
    ...effect,
  });
};

// Exports
export { getNextAction, NextActionType, VALUES, SUITS, PENALTY_CARDS };