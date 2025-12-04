// @ts-nocheck
import { GameState, CardType, ActionCardType } from '../../types';
import { reshufflePlayedCards } from '../../../utils/cardUtils';

export const handleDeckReshuffle = (gameState: GameState): void => {
  const topCard = gameState.playedCards[gameState.playedCards.length - 1];
  const cardsToReshuffle = gameState.playedCards.slice(0, -1);

  const reshuffleResult = reshufflePlayedCards(
    gameState.deck,
    cardsToReshuffle,
  );

  const reshuffledCount = cardsToReshuffle.length;

  // New deck: reshuffled cards at the bottom, keep current deck cards on top
  gameState.deck = reshuffleResult.newDeck;
  gameState.playedCards = [topCard];
  gameState.status = 'RESHUFFLING';
};

function validateDrawActions(
  deck: { v: number; s: string }[],
  drawActions: ActionCardType[],
): boolean {
  // Check if we have enough cards in the deck
  if (deck.length < drawActions.length) {
    console.error(
      `Not enough cards: need ${drawActions.length}, have ${deck.length}`,
    );
    return false;
  }

  // Validate each draw action matches the corresponding card from the top of deck
  // drawActions[0] should match deck[deck.length - 1] (top card)
  // drawActions[1] should match deck[deck.length - 2] (second from top)
  return drawActions.every((action, i) => {
    const cardFromTop = deck[deck.length - 1 - i];
    const matches =
      cardFromTop &&
      action.v === cardFromTop.v &&
      action.s === cardFromTop.s &&
      action.type === 'DRAW';

    if (!matches) {
      console.log('========', deck);

      console.error(
        `Draw action mismatch at index ${i}:`,
        `Expected { v: ${cardFromTop?.v}, s: ${cardFromTop?.s} }`,
        `Got { v: ${action.v}, s: ${action.s} }`,
      );
      return false;
    }
    return matches;
  });
}

export const drawCards = (
  gameState: GameState,
  playerId: string,
  drawActions: ActionCardType[],
): { success: boolean; drawnCards: CardType[]; error?: string } => {
  // Validate we have enough cards
  if (gameState.deck.length < drawActions.length) {
    return {
      success: false,
      drawnCards: [],
      error: `Not enough cards in deck. Need ${drawActions.length}, have ${gameState.deck.length}`,
    };
  }

  // Validate the draw actions match the top cards of the deck
  if (!validateDrawActions(gameState.deck, drawActions)) {
    return {
      success: false,
      drawnCards: [],
      error: 'Draw actions do not match top cards in deck',
    };
  }

  // Check if we need to reshuffle before drawing
  if (gameState.deck.length <= 35) {
    console.log('=====SHUFFLING====')
    handleDeckReshuffle(gameState, drawActions);
  }

  // Draw from the TOP of the deck (END of array)
  // For 1 card: removes deck[deck.length - 1]
  // For 2 cards: removes deck[deck.length - 2] and deck[deck.length - 1]
  const drawnCards = gameState.deck.splice(-drawActions.length);

  // drawnCards now contains cards in order from bottom to top of what we removed
  // For drawing 2 cards: [second-from-top, top]
  // We want: [top, second-from-top] (order they were drawn)
  drawnCards.reverse();

  // Add to player's hand
  gameState.players[playerId].hand.push(...drawnCards);

  return { success: true, drawnCards };
};
export const validateDeckState = (
  gameState: GameState,
  requiredCards: number,
): { isValid: boolean; error?: string } => {
  if (gameState.deck.length <= requiredCards + requiredCards) {
    handleDeckReshuffle(gameState);
  }

  return { isValid: true };
};
