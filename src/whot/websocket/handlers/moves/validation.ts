// @ts-nocheck
import { GameState, CardType, ActionCardType } from '../../types';
import { getNextAction, VALUES } from '../../../rules/rules';

/**
 * Helper function to convert ActionCard to CardType
 */
const toCardType = (action: ActionCardType) => ({ v: action.v, s: action.s });

/**
 * Validates that a player owns all the cards they're trying to play
 */
export const validateCardOwnership = (
  playerHand: CardType[],
  playCards: ActionCardType[],
  allActionCards: ActionCardType[],
  playedCards: CardType[],
): { isValid: boolean; error?: string } => {
  const remainingCards = [...playerHand];
  const drawnCards: CardType[] = [];

  for (const action of allActionCards) {
    if (action.type === 'DRAW') {
      drawnCards.push({ v: action.v, s: action.s });
    }
  }

  const usedCards: CardType[] = [];

  const cardMatches = (card: CardType, v: number, s: string) =>
    card.v === v && card.s === s;

  for (const action of playCards) {
    const { v, s } = action;

    if (usedCards.some((card) => cardMatches(card, v, s))) {
      return {
        isValid: false,
        error: `Cannot play the same card twice in one action (${v}${s})`,
      };
    }

    if (
      playedCards?.length > 0 &&
      playedCards.some((card) => cardMatches(card, v, s))
    ) {
      return {
        isValid: false,
        error: `Card ${v}${s} has already been played in the game`,
      };
    }

    const drawnIndex = drawnCards.findIndex((card) => cardMatches(card, v, s));

    if (drawnIndex !== -1) {
      drawnCards.splice(drawnIndex, 1);
      usedCards.push({ v, s });
      continue;
    }

    const cardIndex = remainingCards.findIndex((card) =>
      cardMatches(card, v, s),
    );

    if (cardIndex === -1) {
      return {
        isValid: false,
        error: `Player does not have card ${v}${s} in hand`,
      };
    }

    remainingCards.splice(cardIndex, 1);
    usedCards.push({ v, s });
  }

  return { isValid: true };
};

/**
 * Validates suit selection when playing Whot (20)
 * Updated for Whot Suits: Circle, Triangle, Cross, Square, Star
 */
export const validateSuitSelection = (
  playCards: ActionCardType[],
  newSuit?: string,
): { isValid: boolean; error?: string } => {
  if (!newSuit) return { isValid: true };

  // Whot Suits: C=Circle, T=Triangle, X=Cross, S=Square, R=Star
  const validSuits = ['C', 'T', 'X', 'S', 'R'];
  if (!validSuits.includes(newSuit)) {
    return { isValid: false, error: 'Invalid suit selected' };
  }

  return { isValid: true };
};

/**
 * Validates action card list structure according to Whot rules
 */
export const validateActionCardList = (
  cards: ActionCardType[],
  playerHand?: CardType[],
): { isValid: boolean; error?: string } => {
  
  if (cards.length === 0) {
    return { isValid: false, error: 'Must play at least one card' };
  }

  const playCards = cards.filter((card) => card.type === 'PLAY');
  const drawCards = cards.filter((card) => card.type === 'DRAW');

  if (playCards.length === 0 && drawCards.length > 0) {
    return { isValid: true };
  }

  const isPlayingLastCards = (
    playerHand?: CardType[],
    playCards?: ActionCardType[],
  ): boolean => {
    if (!playerHand || !playCards) return false;
    const remainingCards = [...playerHand];
    for (const action of playCards) {
      const cardIndex = remainingCards.findIndex(
        (card) => card.v === action.v && card.s === action.s,
      );
      if (cardIndex !== -1) {
        remainingCards.splice(cardIndex, 1);
      }
    }
    return remainingCards.length === 0;
  };

  // Check specific logic for "Play Again" cards (1 and 8)
  if (playCards.length > 0) {
    const lastCard = playCards[playCards.length - 1];
    
    // In Whot, 1 (Hold On) and 8 (Suspension) mean play again.
    // In a 2-player game, playing one of these essentially skips the opponent.
    // Logic-wise, a single play of '1' is valid; the server will just route the turn back to the player.
  }

  return { isValid: true };
};

/**
 * Builds validation pairs for sequential card validation
 */
export const buildValidationPairs = (
  playCards: ActionCardType[],
  lastPlayedCard: CardType | null,
): Array<{
  previous: CardType | null;
  current: CardType;
  isFirstPair: boolean;
}> => {
  if (playCards.length === 0) return [];

  if (playCards.length === 1) {
    return [
      {
        previous: lastPlayedCard,
        current: toCardType(playCards[0]),
        isFirstPair: true,
      },
    ];
  }

  const pairs = [];

  pairs.push({
    previous: lastPlayedCard,
    current: toCardType(playCards[0]),
    isFirstPair: true,
  });

  for (let i = 1; i < playCards.length; i++) {
    pairs.push({
      previous: toCardType(playCards[i - 1]),
      current: toCardType(playCards[i]),
      isFirstPair: false,
    });
  }

  return pairs;
};

/**
 * Main move validation function
 */
export const validateMove = (
  gameState: GameState,
  playerId: string,
  cards: ActionCardType[],
  newSuit?: string,
  activePenaltyCount?: number,
): { isValid: boolean; error?: string } => {
  const player = gameState.players[playerId];

  if (!player) {
    console.warn('Player not found in game');
    return { isValid: false, error: 'Player not found in game' };
  }

  if (gameState.currentTurn !== playerId) {
    console.warn('Not your turn');
    return { isValid: false, error: 'Not your turn' };
  }

  const playCards = cards.filter((card) => card.type === 'PLAY');

  // 1. Validate Ownership
  const ownershipResult = validateCardOwnership(player.hand, playCards, cards, gameState.playedCards);
  if (!ownershipResult.isValid) {
    return ownershipResult;
  }

  // 2. Validate Structure (Draws vs Plays)
  const actionListResult = validateActionCardList(
    cards,
    gameState.players[gameState.currentTurn].hand,
  );
  if (!actionListResult.isValid) {
    return actionListResult;
  }

  // 3. Validate Suit Selection (if Whot 20 played)
  const suitResult = validateSuitSelection(playCards, newSuit);
  if (!suitResult.isValid) {
    return suitResult;
  }

  // 4. Validate Logic (Matching & Rules)
  if (playCards.length > 0) {
    const lastPlayedCard =
      gameState.playedCards.length > 0
        ? gameState.playedCards[gameState.playedCards.length - 1]
        : null;

    const validationPairs = buildValidationPairs(playCards, lastPlayedCard);

    for (let i = 0; i < validationPairs.length; i++) {
      const { previous, current, isFirstPair } = validationPairs[i];

      // Use chosenSuit from gameState ONLY for the very first card played against the pile.
      const selectedSuit = isFirstPair ? gameState.chosenSuit : null;
      
      const nextAction = getNextAction({
        prevCard: previous,
        playedCard: current,
        isPenaltyActive: gameState.activePenaltyCount > 0,
        selectedSuit: selectedSuit ? String(selectedSuit) : null,
        currentPenaltyCount: gameState.activePenaltyCount,
        nextPlayerPenaltyCount: 0,
      });

      if (!nextAction.valid) {
        console.warn(
          `Validation failed for card at position ${i + 1}:`,
          nextAction.message,
        );
        return {
          isValid: false,
          error: `Invalid card sequence: ${nextAction.message}`,
        };
      }
    }
  }

  return { isValid: true };
};