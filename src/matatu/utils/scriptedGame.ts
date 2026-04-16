// @ts-nocheck
import { CardType, Suit } from '../websocket/types';

/**
 * Checks if a game matches the exact conditions for a scripted game.
 */
export const isScriptedGame = (stakeAmount: number, points: number, charge: number): boolean => {
  return stakeAmount === 50 && points === 5 && charge === 0;
};

/**
 * Helper to pull a specific card out of the available deck.
 * If the card is already pulled (e.g., duplicate 7C), it creates a clone.
 */
const pullCard = (deck: CardType[], v: number, s: Suit): CardType => {
  const index = deck.findIndex((c) => c.v === v && c.s === s);
  if (index !== -1) {
    return deck.splice(index, 1)[0]; // Remove and return from deck
  }
  // Fallback if card isn't in deck (e.g., requested 7C for both Human and AI)
  console.warn(`⚠️ Scripted Game: Card ${v} of ${s} not found in deck, generating clone.`);
  return { v, s };
};

/**
 * Reorders a standard deck and creates the exact setup for the scripted game.
 * Call this inside your game initialization logic.
 */
export const initializeScriptedSetup = (
  fullStandardDeck: CardType[], 
  humanPlayerId: string, 
  aiPlayerId: string
) => {
  // Clone the deck so we don't mutate the original reference
  const availableDeck = [...fullStandardDeck];

  // 1. Set the Cutting Card: 9 of Clubs
  const cuttingCard = pullCard(availableDeck, 9, Suit.Clubs);

  // 2. Build Human Hand (2D, 15S, 4H, 15C, 11C, 8C, 7C)
  const humanHand = [
    pullCard(availableDeck, 2, Suit.Diamonds),
    pullCard(availableDeck, 15, Suit.Spades),
    pullCard(availableDeck, 4, Suit.Clubs), // ✅ Replaced 3H with 4H
    pullCard(availableDeck, 15, Suit.Clubs),
    pullCard(availableDeck, 11, Suit.Clubs), // Jack
    pullCard(availableDeck, 8, Suit.Clubs),
    pullCard(availableDeck, 7, Suit.Clubs),  // ✅ Human keeps the true 7C
  ];

  // 3. Build AI Hand (50R, 7S, 9D, 13S, 5H, 3H + 1 Safe Card to make it 7)
  const aiHand = [
    pullCard(availableDeck, 50, Suit.Red),    // Red Joker
    pullCard(availableDeck, 7, Suit.Spades),  // ✅ Replaced 7C with 7S to prevent duplicates
    pullCard(availableDeck, 9, Suit.Diamonds),
    pullCard(availableDeck, 13, Suit.Spades), // King
    pullCard(availableDeck, 5, Suit.Hearts),
    pullCard(availableDeck, 3, Suit.Hearts),  // ✅ Gave AI the 3H since human took 4H
    pullCard(availableDeck, 10, Suit.Hearts), // Added a 7th safe card to match standard hand size
  ];

  // 4. Build the Top 10 Cards of the Draw Pile
  // Requested top 7: 4C, 5C, 9S, 12C, 13C, 9H, 6C
  const topCards = [
    pullCard(availableDeck, 4, Suit.Clubs),
    pullCard(availableDeck, 5, Suit.Clubs),
    pullCard(availableDeck, 9, Suit.Spades),
    pullCard(availableDeck, 12, Suit.Clubs), // Queen
    pullCard(availableDeck, 13, Suit.Clubs), // King
    pullCard(availableDeck, 9, Suit.Hearts),
    pullCard(availableDeck, 6, Suit.Clubs),
    // Pad with 3 extra safe cards (No 2, 3, 15, 50) to make top 10 safe
    pullCard(availableDeck, 10, Suit.Diamonds),
    pullCard(availableDeck, 8, Suit.Hearts),
    pullCard(availableDeck, 6, Suit.Spades),
  ];

  // 5. Completely remove ALL remaining special cards from the deck
  // Excludes any remaining 2, 3, 8, 11, 15, or 50 that weren't explicitly dealt above.
  const specialValuesToRemove = [2, 3, 8, 11, 15, 50];
  const filteredRemainingDeck = availableDeck.filter(c => !specialValuesToRemove.includes(c.v));

  // 🎲 REMOVED RANDOMIZATION: Sort the remaining safe cards deterministically
  // This ensures the deck order is EXACTLY the same every single time.
  filteredRemainingDeck.sort((a, b) => {
    if (a.v !== b.v) return (a.v || 0) - (b.v || 0);
    return String(a.s).localeCompare(String(b.s));
  });

  // 6. Reconstruct the final deck:
  // [Top 10 explicit cards] -> [Filtered remaining cards only]
  const finalDeck = [
    ...topCards,
    ...filteredRemainingDeck
  ];

  return {
    hands: {
      [humanPlayerId]: humanHand,
      [aiPlayerId]: aiHand,
    },
    deck: finalDeck,
    cuttingCard: cuttingCard,
    currentTurn: humanPlayerId, // Human player starts first
    isScripted: true
  };
};