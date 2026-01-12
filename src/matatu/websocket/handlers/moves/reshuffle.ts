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

  // Strategy: Add shuffled cards to the BOTTOM (start) of the deck.
  // The current deck stays at the TOP (end). 
  // This prevents sync issues because the "next card" the user expects is still there.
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

function validateDrawActions(
  deck: { v: number; s: string }[],
  drawActions: ActionCardType[],
): boolean {
  if (deck.length < drawActions.length) {
    return false;
  }

  // Check if requested cards match the top of the deck
  return drawActions.every((action, i) => {
    const cardFromTop = deck[deck.length - 1 - i];
    const matches =
      cardFromTop &&
      action.v === cardFromTop.v &&
      action.s === cardFromTop.s &&
      action.type === 'DRAW';

    // If we just reshuffled, the client might not know the new cards if they exceeded the old deck.
    // However, for strict security, we generally expect the client to only request what was visible 
    // or handle the sync response. For now, we log but rely on the calling function to handle state.
    if (!matches) {
      console.error(
        `Draw mismatch at index ${i}: Expected ${cardFromTop?.v}${cardFromTop?.s}, Got ${action.v}${action.s}`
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
  activePenaltyCount: number = 0,
): { success: boolean; drawnCards: CardType[]; error?: string } => {

  console.log('============', gameState.deck.length);
  

  // 1. DETERMINE REQUIRED COUNT
  // If we have an active penalty, we MUST ensure the deck has enough for that penalty.
  // Otherwise, we use the number of actions the user sent (usually 1 for a normal draw).
  const requiredCount = activePenaltyCount > 0 ? activePenaltyCount + activePenaltyCount : drawActions.length + drawActions.length;

  // 2. CHECK RESHUFFLE RULE (Dynamic based on required count)
  // We check this BEFORE drawing. Since we add cards to the BOTTOM, 
  // the top cards (which the user is trying to draw) remain valid.
  if (gameState.deck.length <= requiredCount) {
    handleDeckReshuffle(gameState);
  }

  // 3. Validate Deck Count (After potential reshuffle)
  if (gameState.deck.length < drawActions.length) {
    return {
      success: false,
      drawnCards: [],
      error: `Not enough cards in deck. Need ${drawActions.length}, have ${gameState.deck.length}`,
    };
  }

  // 4. Validate Card Match (Security Check)
  if (!validateDrawActions(gameState.deck, drawActions)) {
    return {
      success: false,
      drawnCards: [],
      error: 'Draw actions do not match top cards in deck',
    };
  }

  // 5. Perform the Draw
  // Remove from END of array (Top of deck)
  const drawnCards = gameState.deck.splice(-drawActions.length);
  
  // Reverse to match the order the player receives them
  drawnCards.reverse();

  // Add to Player Hand
  gameState.players[playerId].hand.push(...drawnCards);

  return { success: true, drawnCards };
};