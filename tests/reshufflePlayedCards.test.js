const { initializeDeck } = require('../src/utils/cardUtils');
const {
  handleDeckReshuffle,
  drawCards,
  validateDeckState,
} = require('../src/websocket/handlers/moves/reshuffle');

// Mock the reshufflePlayedCards function
jest.mock('../src/utils/cardUtils', () => ({
  initializeDeck: jest.fn(),
  reshufflePlayedCards: jest.fn(),
}));

const { reshufflePlayedCards } = require('../src/utils/cardUtils');

describe('Deck Validation and Reshuffling Tests', () => {
  // Test constants
  const mockUser = {
    id: 'user123',
    _id: 'user123',
    username: 'TestUser',
    avatar: 'avatar1.png',
    balance: 1000,
    lives: 3,
    hand: [],
    hasUsedLife: false,
    ready: false,
    stake: 200,
    status: 'WAITING',
  };

  const mockOpponent = {
    id: 'opponent456',
    _id: 'opponent456',
    username: 'TestOpponent',
    avatar: 'avatar2.png',
    balance: 1500,
    lives: 2,
    hand: [],
    hasUsedLife: false,
    ready: false,
    stake: 200,
    status: 'WAITING',
  };

  let gameState;

  beforeEach(() => {
    // Initialize a fresh game state for each test
    gameState = {
      gameId: 'test-game',
      players: {
        [mockUser._id]: {
          ...mockUser,
          hand: [
            { v: 2, s: 'H' },
            { v: 3, s: 'D' },
            { v: 4, s: 'S' },
          ],
        },
        [mockOpponent._id]: {
          ...mockOpponent,
          hand: [
            { v: 5, s: 'C' },
            { v: 6, s: 'H' },
          ],
        },
      },
      deck: [
        { v: 7, s: 'D' },
        { v: 8, s: 'S' },
        { v: 9, s: 'H' },
        { v: 10, s: 'C' },
        { v: 11, s: 'D' },
      ],
      playedCards: [
        { v: 2, s: 'S' },
        { v: 3, s: 'H' },
        { v: 4, s: 'D' },
        { v: 5, s: 'S' },
      ],
      currentCard: { v: 5, s: 'S' },
      currentTurn: mockUser._id,
      chosenSuit: null,
      activePenaltyCount: 0,
      cuttingCard: { v: 7, s: 'H' },
      actions: [],
      turnExpiresAt: Date.now() + 30000,
    };

    // Clear all mocks
    jest.clearAllMocks();

    // Mock reshufflePlayedCards to return the cards in reverse order for testing
    reshufflePlayedCards.mockImplementation((deck, cardsToReshuffle) => ({
      newDeck: [...cardsToReshuffle].reverse(),
    }));
  });

  describe('handleDeckReshuffle Tests', () => {
    it('should keep the top card and reshuffle the rest', () => {
      const originalDeck = [...gameState.deck];
      const originalPlayedCards = [...gameState.playedCards];
      const topCard = originalPlayedCards[originalPlayedCards.length - 1];
      const cardsToReshuffle = originalPlayedCards.slice(0, -1);

      handleDeckReshuffle(gameState);

      // Check that reshufflePlayedCards was called with correct parameters
      expect(reshufflePlayedCards).toHaveBeenCalledWith([], cardsToReshuffle);

      // Check that only the top card remains in played cards
      expect(gameState.playedCards).toHaveLength(1);
      expect(gameState.playedCards[0]).toEqual(topCard);

      // Check that deck has been updated with remaining cards + reshuffled cards
      expect(gameState.deck).toHaveLength(
        originalDeck.length + cardsToReshuffle.length,
      );

      // Check that original deck cards are still in the deck
      originalDeck.forEach((card) => {
        expect(gameState.deck).toContainEqual(card);
      });
    });

    it('should handle empty deck during reshuffle', () => {
      gameState.deck = [];
      const originalPlayedCards = [...gameState.playedCards];
      const topCard = originalPlayedCards[originalPlayedCards.length - 1];

      handleDeckReshuffle(gameState);

      expect(gameState.playedCards).toHaveLength(1);
      expect(gameState.playedCards[0]).toEqual(topCard);
      expect(gameState.deck).toHaveLength(originalPlayedCards.length - 1);
    });

    it('should handle single card in played cards', () => {
      gameState.playedCards = [{ v: 5, s: 'S' }];
      const originalDeck = [...gameState.deck];

      handleDeckReshuffle(gameState);

      // No cards should be reshuffled
      expect(reshufflePlayedCards).toHaveBeenCalledWith([], []);
      expect(gameState.playedCards).toHaveLength(1);
      expect(gameState.deck).toHaveLength(originalDeck.length);
    });

    it('should maintain deck order correctly', () => {
      const originalDeck = [
        { v: 7, s: 'D' },
        { v: 8, s: 'S' },
      ];
      gameState.deck = originalDeck;
      gameState.playedCards = [
        { v: 2, s: 'S' },
        { v: 3, s: 'H' },
        { v: 4, s: 'D' },
      ];

      handleDeckReshuffle(gameState);

      // Check that original deck cards come first, then reshuffled cards
      expect(gameState.deck.slice(0, 2)).toEqual(originalDeck);
      expect(gameState.deck.slice(2)).toEqual([
        { v: 3, s: 'H' },
        { v: 2, s: 'S' },
      ]); // Reversed due to mock
    });
  });

  describe('drawCards Tests', () => {
    it('should successfully draw cards when deck has enough cards', () => {
      const initialHandSize = gameState.players[mockUser._id].hand.length;
      const initialDeckSize = gameState.deck.length;
      const cardsToDraw = 2;

      const result = drawCards(gameState, mockUser._id, cardsToDraw);

      expect(result.success).toBe(true);
      expect(result.drawnCards).toHaveLength(cardsToDraw);
      expect(gameState.players[mockUser._id].hand).toHaveLength(
        initialHandSize + cardsToDraw,
      );
      expect(gameState.deck).toHaveLength(initialDeckSize - cardsToDraw);
    });

    it('should draw cards from the top of the deck', () => {
      const topCards = gameState.deck.slice(-2); // Last 2 cards (top of deck)

      const result = drawCards(gameState, mockUser._id, 2);

      expect(result.success).toBe(true);
      expect(result.drawnCards).toEqual(topCards);

      // Check that these cards are now in the player's hand
      topCards.forEach((card) => {
        expect(gameState.players[mockUser._id].hand).toContainEqual(card);
      });
    });

    it('should fail when deck does not have enough cards', () => {
      const cardsToDraw = gameState.deck.length + 1;
      const initialHandSize = gameState.players[mockUser._id].hand.length;

      const result = drawCards(gameState, mockUser._id, cardsToDraw);

      expect(result.success).toBe(false);
      expect(result.drawnCards).toHaveLength(0);
      expect(gameState.players[mockUser._id].hand).toHaveLength(
        initialHandSize,
      );
      expect(gameState.deck).toHaveLength(5); // Unchanged
    });

    it('should handle drawing zero cards', () => {
      const initialHandSize = gameState.players[mockUser._id].hand.length;
      const initialDeckSize = gameState.deck.length;

      const result = drawCards(gameState, mockUser._id, 0);

      expect(result.success).toBe(true);
      expect(result.drawnCards).toHaveLength(0);
      expect(gameState.players[mockUser._id].hand).toHaveLength(
        initialHandSize,
      );
      expect(gameState.deck).toHaveLength(initialDeckSize);
    });

    it('should handle drawing all remaining cards', () => {
      const initialDeckSize = gameState.deck.length;
      const initialHandSize = gameState.players[mockUser._id].hand.length;

      const result = drawCards(gameState, mockUser._id, initialDeckSize);

      expect(result.success).toBe(true);
      expect(result.drawnCards).toHaveLength(initialDeckSize);
      expect(gameState.players[mockUser._id].hand).toHaveLength(
        initialHandSize + initialDeckSize,
      );
      expect(gameState.deck).toHaveLength(0);
    });

    it('should handle non-existent player gracefully', () => {
      const result = drawCards(gameState, 'non-existent-player', 1);

      // Should still succeed but not modify any hands
      expect(result.success).toBe(true);
      expect(result.drawnCards).toHaveLength(1);
      expect(gameState.deck).toHaveLength(4); // One card removed
    });
  });

  describe('validateDeckState Tests', () => {
    it('should validate successfully when deck has enough cards', () => {
      const result = validateDeckState(gameState, 3);

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should validate successfully when requesting exact deck size', () => {
      const deckSize = gameState.deck.length;
      const result = validateDeckState(gameState, deckSize);

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should trigger reshuffle when deck is insufficient but played cards exist', () => {
      const requiredCards = gameState.deck.length + 2;
      const originalDeckSize = gameState.deck.length;
      const originalPlayedSize = gameState.playedCards.length;

      const result = validateDeckState(gameState, requiredCards);

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();

      // Check that reshuffle was triggered
      expect(reshufflePlayedCards).toHaveBeenCalled();
      expect(gameState.deck.length).toBe(
        originalDeckSize + originalPlayedSize - 1,
      );
      expect(gameState.playedCards).toHaveLength(1);
    });

    it('should fail when insufficient cards even after reshuffle', () => {
      gameState.deck = [{ v: 2, s: 'H' }]; // Only 1 card
      gameState.playedCards = [
        { v: 3, s: 'S' },
        { v: 4, s: 'D' },
      ]; // 2 cards, 1 will remain after reshuffle

      const result = validateDeckState(gameState, 5); // Need 5 cards, but only 2 total available

      expect(result.isValid).toBe(false);
      expect(result.error).toBe(
        'Not enough cards available even after reshuffle',
      );
    });

    it('should fail when deck is empty and only one played card exists', () => {
      gameState.deck = [];
      gameState.playedCards = [{ v: 5, s: 'S' }]; // Only 1 card, cannot reshuffle

      const result = validateDeckState(gameState, 1);

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Not enough cards in deck to draw');
    });

    it('should fail when deck is empty and no played cards exist', () => {
      gameState.deck = [];
      gameState.playedCards = [];

      const result = validateDeckState(gameState, 1);

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Not enough cards in deck to draw');
    });

    it('should handle zero card requirement', () => {
      const result = validateDeckState(gameState, 0);

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should handle negative card requirement', () => {
      const result = validateDeckState(gameState, -1);

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should successfully reshuffle and validate large card requirement', () => {
      gameState.deck = [{ v: 2, s: 'H' }]; // 1 card in deck
      gameState.playedCards = [
        { v: 3, s: 'S' },
        { v: 4, s: 'D' },
        { v: 5, s: 'C' },
        { v: 6, s: 'H' },
        { v: 7, s: 'S' },
      ]; // 5 cards in played cards

      const result = validateDeckState(gameState, 4); // Need 4 cards, after reshuffle: 1 + 4 = 5 available

      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
      expect(gameState.deck).toHaveLength(5); // 1 original + 4 reshuffled
      expect(gameState.playedCards).toHaveLength(1); // Only top card remains
    });
  });

  describe('Integration Tests', () => {
    it('should handle complete draw-reshuffle cycle', () => {
      // Set up scenario where we need to draw more cards than available
      gameState.deck = [
        { v: 10, s: 'C' },
        { v: 11, s: 'D' },
      ]; // Only 2 cards
      const initialHandSize = gameState.players[mockUser._id].hand.length;

      // First validate - should trigger reshuffle
      const validation = validateDeckState(gameState, 4);
      expect(validation.isValid).toBe(true);

      // Then draw cards
      const drawResult = drawCards(gameState, mockUser._id, 4);
      expect(drawResult.success).toBe(true);
      expect(drawResult.drawnCards).toHaveLength(4);
      expect(gameState.players[mockUser._id].hand).toHaveLength(
        initialHandSize + 4,
      );
    });

    it('should handle multiple successive draws', () => {
      let totalDrawn = 0;
      const initialHandSize = gameState.players[mockUser._id].hand.length;

      // Draw 2 cards
      let result = drawCards(gameState, mockUser._id, 2);
      expect(result.success).toBe(true);
      totalDrawn += 2;

      // Draw 2 more cards
      result = drawCards(gameState, mockUser._id, 2);
      expect(result.success).toBe(true);
      totalDrawn += 2;

      // Try to draw more than remaining
      result = drawCards(gameState, mockUser._id, 5);
      expect(result.success).toBe(false);

      expect(gameState.players[mockUser._id].hand).toHaveLength(
        initialHandSize + totalDrawn,
      );
    });

    it('should handle edge case with exact card requirements', () => {
      // Set up exactly enough cards when combined with reshuffle
      gameState.deck = [{ v: 10, s: 'C' }]; // 1 card
      gameState.playedCards = [
        { v: 2, s: 'S' },
        { v: 3, s: 'H' },
        { v: 4, s: 'D' },
      ]; // 3 cards, 2 available for reshuffle

      const validation = validateDeckState(gameState, 3); // Need exactly 3 cards
      expect(validation.isValid).toBe(true);

      const drawResult = drawCards(gameState, mockUser._id, 3);
      expect(drawResult.success).toBe(true);
      expect(gameState.deck).toHaveLength(0);
    });
  });

  describe('Error Handling and Edge Cases', () => {
    it('should handle malformed game state gracefully', () => {
      gameState.deck = null;

      expect(() => {
        validateDeckState(gameState, 1);
      }).toThrow();
    });

    it('should handle missing players object', () => {
      delete gameState.players[mockUser._id];

      const result = drawCards(gameState, mockUser._id, 1);
      expect(result.success).toBe(true); // Function doesn't validate player existence
    });

    it('should handle empty played cards during reshuffle', () => {
      gameState.playedCards = [];

      expect(() => {
        handleDeckReshuffle(gameState);
      }).not.toThrow();

      expect(gameState.playedCards).toHaveLength(0);
    });

    it('should handle very large card requirements', () => {
      const result = validateDeckState(gameState, 1000);

      expect(result.isValid).toBe(false);
      expect(result.error).toBeDefined();
    });
  });
});
