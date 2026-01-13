// @ts-nocheck
import { GameState, CardType, ActionCardType } from '../../types';

// Helper: Fisher-Yates Shuffle
function shuffleArray(array: CardType[]): CardType[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

export const reshufflePlayedCards = (
  currentDeck: CardType[],
  playedCards: CardType[],
): { newDeck: CardType[]; shuffledPlayedCards: CardType[] } => {
  if (playedCards.length === 0) {
    return { newDeck: [...currentDeck], shuffledPlayedCards: [] };
  }

  const shuffledPlayedCards = shuffleArray([...playedCards]);

  // Strategy: Add shuffled cards to the BOTTOM (start) of the deck array.
  // The current deck stays at the TOP (end) of the array.
  // This preserves the immediate next cards to reduce RNG jumps during active play.
  return {
    newDeck: [...shuffledPlayedCards, ...currentDeck],
    shuffledPlayedCards,
  };
};

export const handleDeckReshuffle = (gameState: GameState): void => {
  // We need at least 2 cards to reshuffle (1 to stay on table, others to shuffle)
  if (gameState.playedCards.length <= 1) {
    return;
  }

  const topCard = gameState.playedCards[gameState.playedCards.length - 1];
  const cardsToReshuffle = gameState.playedCards.slice(0, -1);

  const reshuffleResult = reshufflePlayedCards(
    gameState.deck,
    cardsToReshuffle,
  );

  gameState.deck = reshuffleResult.newDeck;
  gameState.playedCards = [topCard];
  gameState.status = 'RESHUFFLING'; // Sets the flag for Frontend animation
};

/**
 * Validates availability of cards.
 * NOTE: We do NOT validate card values (v/s) because the deck is hidden from the client.
 * The client asks to "DRAW", and the server decides WHAT they draw.
 */
function validateDrawAvailability(
  deckCount: number,
  requiredCount: number,
): boolean {
  return deckCount >= requiredCount;
}

export const drawCards = (
  gameState: GameState,
  playerId: string,
  drawActions: ActionCardType[],
  activePenaltyCount: number = 0,
): { success: boolean; drawnCards: CardType[]; error?: string } => {

  // 1. DETERMINE REQUIRED COUNT
  // If there is an active penalty (Pick 2 / Pick 3), the player MUST draw that amount.
  // Otherwise, they draw the number of cards requested (usually 1).
  const countToDraw = activePenaltyCount > 0 ? activePenaltyCount : drawActions.length;

  // 2. CHECK RESHUFFLE RULE
  // Trigger reshuffle if deck is getting low (buffer of 2 extra cards + needed amount)
  if (gameState.deck.length <= countToDraw + 2) {
    handleDeckReshuffle(gameState);
  }

  // 3. Validate Deck Count (After potential reshuffle)
  if (!validateDrawAvailability(gameState.deck.length, countToDraw)) {
    return {
      success: false,
      drawnCards: [],
      error: `Not enough cards in deck. Need ${countToDraw}, have ${gameState.deck.length}`,
    };
  }

  // 4. Perform the Draw (Server Authoritative)
  // Remove from END of array (which represents the Top of the deck)
  const drawnCards = gameState.deck.splice(-countToDraw);
  
  // Reverse so the cards are added to hand in the order they were picked
  // (The last element of deck array was the top card, so it should be first in drawn list)
  drawnCards.reverse();

  // Add to Player Hand
  gameState.players[playerId].hand.push(...drawnCards);

  return { success: true, drawnCards };
};