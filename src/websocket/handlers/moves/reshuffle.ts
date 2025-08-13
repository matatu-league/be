import { GameState, CardType } from '../../types';
import { reshufflePlayedCards } from '../../../utils/cardUtils';

/**
 * Handles deck reshuffling when the deck runs low on cards
 * Keeps the top card (last played card) in played cards and reshuffles the rest back into the deck
 */
export const handleDeckReshuffle = (gameState: GameState): void => {
  // Keep the top card (last played card) in played cards
  const topCard = gameState.playedCards[gameState.playedCards.length - 1];

  // Get all played cards except the top one for reshuffling
  const cardsToReshuffle = gameState.playedCards.slice(0, -1);

  // Store the current deck cards (will go on top)
  const remainingDeckCards = [...gameState.deck];

  // Reshuffle the played cards (excluding top card)
  const reshuffleResult = reshufflePlayedCards([], cardsToReshuffle);

  const reshuffledCount = cardsToReshuffle.length;

  // Build new deck: reshuffled cards at bottom, remaining deck cards on top
  gameState.deck = [...remainingDeckCards, ...reshuffleResult.newDeck];

  // Keep only the top card in played cards
  gameState.playedCards = [topCard];

  gameState.status = 'RESHUFFLING';

  console.log(
    `Reshuffled ${reshuffledCount} played cards back into deck (kept top card). New deck size: ${gameState.deck.length}`,
  );
};

/**
 * Draws cards from the deck to a player's hand
 * Handles deck size validation and card distribution
 */
export const drawCards = (
  gameState: GameState,
  playerId: string,
  cardCount: number,
): { success: boolean; drawnCards: CardType[] } => {
  if (gameState.deck.length < cardCount) {
    return { success: false, drawnCards: [] };
  }

  // Draw cards from the top of the deck (end of array)
  const drawnCards = gameState.deck.splice(-cardCount, cardCount);

  // Add the drawn cards to the player's hand
  gameState.players[playerId].hand.push(...drawnCards);

  console.log(
    `Player ${playerId} drew ${cardCount} ==========Deck size now: ${gameState.deck.length}`,
  );

  return { success: true, drawnCards };
};

/**
 * Validates deck state and triggers reshuffle if needed
 */
export const validateDeckState = (
  gameState: GameState,
  requiredCards: number,
): { isValid: boolean; error?: string } => {
  // if (requiredCards >= gameState.deck.length) {
  if (gameState.deck.length < 36) {
    console.log(
      '===========RESHUFFLING=========================',
      gameState.deck.length,
    );

    // Check if we can reshuffle to get enough cards
    // if (gameState.playedCards.length === 32) {
    handleDeckReshuffle(gameState);

    // Re-check after reshuffle
    // if (requiredCards > gameState.deck.length) {
    //   return {
    //     isValid: false,
    //     error: 'Not enough cards available even after reshuffle',
    //   };
    // }
    // } else {
    //   return {
    //     isValid: false,
    //     error: 'Not enough cards in deck to draw',
    //   };
    // }
  }

  return { isValid: true };
};
