// @ts-nocheck
import { GameState, CardType, ActionCardType } from '../../types';
import { getNextAction } from '../../../rules/rules';

/**
 * Helper function to convert ActionCard to CardType
 */
const toCardType = (action: ActionCardType) => ({ v: action.v, s: action.s });

/**
 * Validates that a player owns all the cards they're trying to play
 * Handles cases where:
 * - Cards are drawn from deck and immediately played (DRAW -> PLAY sequence)
 * - Prevents duplicate plays from the same action list
 * - Checks against already played cards to prevent replaying
 */
export const validateCardOwnership = (
  playerHand: CardType[],
  playCards: ActionCardType[],
  allActionCards: ActionCardType[], // Full action list including DRAW cards
  playedCards: CardType[], // Cards already played in the game
): { isValid: boolean; error?: string } => {
  // Create a copy of the player's hand to track card usage
  const remainingCards = [...playerHand];

  // Track cards that were drawn in this action sequence
  const drawnCards: CardType[] = [];

  // Collect all DRAW cards from the action list
  for (const action of allActionCards) {
    if (action.type === 'DRAW') {
      drawnCards.push({ v: action.v, s: action.s });
    }
  }

  // Track cards we've already validated to prevent duplicate usage within this action
  const usedCards: CardType[] = [];

  // Helper to check if card matches
  const cardMatches = (card: CardType, v: number, s: string) =>
    card.v === v && card.s === s;

  for (const action of playCards) {
    const { v, s } = action;

    // Check if this exact card was already used in this action sequence
    if (usedCards.some((card) => cardMatches(card, v, s))) {
      return {
        isValid: false,
        error: `Cannot play the same card twice in one action (${v}${s})`,
      };
    }

    // Check if this card was already played in the game
    if (
      playedCards?.length > 0 &&
      playedCards.some((card) => cardMatches(card, v, s))
    ) {
      return {
        isValid: false,
        error: `Card ${v}${s} has already been played in the game`,
      };
    }

    // Check if the card was drawn in this action sequence
    const drawnIndex = drawnCards.findIndex((card) => cardMatches(card, v, s));

    if (drawnIndex !== -1) {
      // Card was drawn, so it's valid to play
      // Remove it from drawnCards to prevent duplicate usage
      drawnCards.splice(drawnIndex, 1);
      usedCards.push({ v, s });
      continue;
    }

    // Check if the card exists in the player's hand
    const cardIndex = remainingCards.findIndex((card) =>
      cardMatches(card, v, s),
    );

    if (cardIndex === -1) {
      return {
        isValid: false,
        error: `Player does not have card ${v}${s} in hand`,
      };
    }

    // Remove the used card from remainingCards to prevent duplicate usage
    remainingCards.splice(cardIndex, 1);
    usedCards.push({ v, s });
  }

  return { isValid: true };
};

/**
 * Validates suit selection when playing jokers or aces
 */
export const validateSuitSelection = (
  playCards: ActionCardType[],
  newSuit?: string,
): { isValid: boolean; error?: string } => {
  if (!newSuit) return { isValid: true };

  const validSuits = ['H', 'D', 'C', 'S'];
  if (!validSuits.includes(newSuit)) {
    return { isValid: false, error: 'Invalid suit selected' };
  }

  return { isValid: true };
};

/**
 * Validates action card list structure according to skip card rules
 * - Skip cards (8 and 11) can be followed by any card, but cannot be the last card unless:
 * 1. Followed by a DRAW card, or
 * 2. It's the player's last card in hand
 * - Normal cards are final cards - no card can be played after a normal card
 * - DRAW cards can follow any card and are considered valid endings
 */
export const validateActionCardList = (
  cards: ActionCardType[],
  playerHand?: CardType[], // Add optional parameter for player's hand
): { isValid: boolean; error?: string } => {
  
  if (cards.length === 0) {
    console.warn('Must play at least one card');
    return { isValid: false, error: 'Must play at least one card' };
  }

  // Separate PLAY and DRAW cards
  const playCards = cards.filter((card) => card.type === 'PLAY');
  const drawCards = cards.filter((card) => card.type === 'DRAW');

  // If there are only DRAW cards, that's valid (drawing from deck)
  if (playCards.length === 0 && drawCards.length > 0) {
    return { isValid: true };
  }

  // Helper function to check if playing these cards would empty the player's hand
  const isPlayingLastCards = (
    playerHand?: CardType[],
    playCards?: ActionCardType[],
  ): boolean => {
    if (!playerHand || !playCards) return false;

    // Create a copy of the player's hand to track card usage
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

  // If there are only PLAY cards, apply the original rules
  if (playCards.length > 0 && drawCards.length === 0) {
    if (playCards.length === 1) {
      const card = playCards[0];
      const isSkip = card.v === 8 || card.v === 11;

      // Single skip card is not allowed unless it's the player's last card
      if (isSkip && !isPlayingLastCards(playerHand, playCards)) {
        console.warn(
          `Skip card (value ${card.v}) cannot be played alone. Skip cards must be followed by another card.`,
        );
        return {
          isValid: false,
          error: `Skip card (value ${card.v}) cannot be played alone. Skip cards must be followed by another card.`,
        };
      }

      return { isValid: true };
    }

    // Check the last PLAY card - it cannot be a skip card unless it's the player's last card
    const lastCard = playCards[playCards.length - 1];
    const isLastSkip = lastCard.v === 8 || lastCard.v === 11;

    if (isLastSkip && !isPlayingLastCards(playerHand, playCards)) {
      console.warn(
        `Skip card (value ${lastCard.v}) cannot be the last card in the sequence.`,
      );

      return {
        isValid: false,
        error: `Skip card (value ${lastCard.v}) cannot be the last card in the sequence.`,
      };
    }

    // Check for invalid sequences in PLAY cards
    for (let i = 0; i < playCards.length - 1; i++) {
      const currentCard = playCards[i];
      const isCurrentSkip = currentCard.v === 8 || currentCard.v === 11;

      // If current card is normal (not skip), no card can follow it
      if (!isCurrentSkip) {
        console.warn(
          `Normal card (value ${currentCard.v}) at position ${
            i + 1
          } cannot be followed by another card. Normal cards are final cards.`,
        );
        return {
          isValid: false,
          error: `Normal card (value ${currentCard.v}) at position ${
            i + 1
          } cannot be followed by another card. Normal cards are final cards.`,
        };
      }
    }
  }

  // If there are both PLAY and DRAW cards, validate the sequence
  if (playCards.length > 0 && drawCards.length > 0) {
    // Find the positions of PLAY and DRAW cards in the original sequence
    const playIndices = [];
    const drawIndices = [];

    for (let i = 0; i < cards.length; i++) {
      if (cards[i].type === 'PLAY') {
        playIndices.push(i);
      } else if (cards[i].type === 'DRAW') {
        drawIndices.push(i);
      }
    }

    // Check if PLAY cards follow the skip card rules
    for (let i = 0; i < playIndices.length - 1; i++) {
      const currentIndex = playIndices[i];
      const nextIndex = playIndices[i + 1];
      const currentCard = cards[currentIndex];
      const isCurrentSkip = currentCard.v === 8 || currentCard.v === 11;

      // // Check if there are only DRAW cards between consecutive PLAY cards
      // const betweenCards = cards.slice(currentIndex + 1, nextIndex);
      // const hasNonDrawBetween = betweenCards.some(
      //   (card) => card.type !== 'DRAW',
      // );
      // console.warn(`Only DRAW cards can appear between PLAY cards.`);

      // if (hasNonDrawBetween) {
      //   return {
      //     isValid: false,
      //     error: `Only DRAW cards can appear between PLAY cards.`,
      //   };
      // }

      // If current PLAY card is normal and there's another PLAY card after it, that's invalid
      if (!isCurrentSkip) {
        console.warn(
          `Normal card (value ${currentCard.v}) cannot be followed by another PLAY card. Normal cards are final cards.`,
        );
        return {
          isValid: false,
          error: `Normal card (value ${currentCard.v}) cannot be followed by another PLAY card. Normal cards are final cards.`,
        };
      }
    }

    // Check if the last PLAY card is a skip card - this is now allowed if followed by DRAW OR if it's the player's last card
    const lastPlayIndex = playIndices[playIndices.length - 1];
    const lastPlayCard = cards[lastPlayIndex];
    const isLastPlaySkip =
      [8, 11].includes(lastPlayCard.v) && lastPlayCard.type !== 'DRAW';

    // If the last PLAY card is a skip card, there must be at least one DRAW card after it OR it must be the player's last card
    if (isLastPlaySkip) {
      const drawsAfterLastPlay = drawIndices.some(
        (index) => index > lastPlayIndex,
      );
      const isLastCard = isPlayingLastCards(playerHand, playCards);

      if (!drawsAfterLastPlay && !isLastCard) {
        return {
          isValid: false,
          error: `Skip card (value ${lastPlayCard.v}) cannot be the final card. It must be followed by a DRAW card or be your last card.`,
        };
      }
    }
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

  // Multiple cards: validate sequential pairs
  const pairs = [];

  // First pair: lastPlayedCard -> first card
  pairs.push({
    previous: lastPlayedCard,
    current: toCardType(playCards[0]),
    isFirstPair: true,
  });

  // Subsequent pairs: previous card -> current card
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
 * Main move validation function using getNextAction from rules
 */
export const validateMove = (
  gameState: GameState,
  playerId: string,
  cards: ActionCardType[],
  newSuit?: string,
  activePenaltyCount?: number,
): { isValid: boolean; error?: string } => {
  const player = gameState.players[playerId];

  // Basic validations
  if (!player) {
    console.warn('Player not found in game');

    return { isValid: false, error: 'Player not found in game' };
  }

  // LOG

  if (gameState.currentTurn !== playerId) {
    console.warn('Not your turn');
    return { isValid: false, error: 'Not your turn' };
  }

  // Filter and validate PLAY cards
  const playCards = cards.filter((card) => card.type === 'PLAY');

  // Validate card ownership
  const ownershipResult = validateCardOwnership(player.hand, playCards, cards);
  if (!ownershipResult.isValid) {
    console.warn('ownershipResult.isValid');
    return ownershipResult;
  }

  // Validate action card list structure (now handles both PLAY and DRAW cards)
  const actionListResult = validateActionCardList(
    cards,
    gameState.players[gameState.currentTurn].hand,
  );
  if (!actionListResult.isValid) {
    console.warn('actionListResult.isValid', cards);
    return actionListResult;
  }

  // Validate suit selection
  const suitResult = validateSuitSelection(playCards, newSuit);
  if (!suitResult.isValid) {
    console.warn('suitResult.isValid');
    return suitResult;
  }

  // Use getNextAction for validation logic
  if (playCards.length > 0) {
    const lastPlayedCard =
      gameState.playedCards.length > 0
        ? gameState.playedCards[gameState.playedCards.length - 1]
        : null;

    const validationPairs = buildValidationPairs(playCards, lastPlayedCard);

    // Single loop to validate all pairs using getNextAction
    for (let i = 0; i < validationPairs.length; i++) {
      const { previous, current, isFirstPair } = validationPairs[i];

      // Always use chosenSuit from gameState for first validation
      const selectedSuit = isFirstPair ? gameState.chosenSuit : null;

      // const currentPenaltyCount = isFirstPair
      //   ? activePenaltyCount || gameState.activePenaltyCount || 0
      //   : 0;

      const nextAction = getNextAction({
        prevCard: previous,
        playedCard: current,
        isPenaltyActive: gameState.activePenaltyCount > 0,
        selectedSuit,
        currentPenaltyCount: gameState.activePenaltyCount,
        nextPlayerPenaltyCount: 0,
        rules: gameState.rules || 'JOKERS', // ✅ Added rules support
      });

      // console.warn('Validation params:', {
      //   prevCard: previous,
      //   playedCard: current,
      //   isPenaltyActive: currentPenaltyCount > 0,
      //   selectedSuit,
      //   currentPenaltyCount,
      // });

      if (!nextAction.valid) {
        console.warn('Validation failed for card at position');

        console.warn(
          `Validation failed for card at position ${i + 1}:`,
          nextAction.message,
        );

        return {
          isValid: false,
          error: `Invalid card sequence at position ${i + 1}: ${
            nextAction.message
          }`,
        };
      }
    }
  }

  return { isValid: true };
};