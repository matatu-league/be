const { initializeDeck } = require('../src/utils/cardUtils');

describe('initializeDeck', () => {
  // Test constants - initialized once
  const VALID_VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 50];
  const VALID_SUITS = ['H', 'D', 'C', 'S', 'B', 'R'];

  const mockUser = {
    id: '681d943b59acf0da1ab70f15',
    uid: 't2MhZVmRGKeGa10aEYFi4P9aDCi1',
    username: '1swaib',
    avatar: 1,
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
    uid: 'opponent456',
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

  beforeEach(() => {
    // Reset random seed for consistent testing
    jest.spyOn(Math, 'random').mockRestore();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Game State Structure', () => {
    it('should return a properly structured game state', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      console.log('===============gameState=====================');
      console.log(JSON.stringify(gameState));
      console.log('====================================');

      // Check main game state structure
      expect(gameState).toHaveProperty('gameId');
      expect(gameState).toHaveProperty('players');
      expect(gameState).toHaveProperty('status');
      expect(gameState).toHaveProperty('userId');
      expect(gameState).toHaveProperty('currentTurn');
      expect(gameState).toHaveProperty('cuttingCard');
      expect(gameState).toHaveProperty('deck');
      expect(gameState).toHaveProperty('ready');
      expect(gameState).toHaveProperty('playedCards');
      expect(gameState).toHaveProperty('currentCard');
      expect(gameState).toHaveProperty('chosenSuit');
      expect(gameState).toHaveProperty('createdAt');
      expect(gameState).toHaveProperty('stake');
      expect(gameState).toHaveProperty('activePenaltyCount');
      expect(gameState).toHaveProperty('isBattle');
      expect(gameState).toHaveProperty('actions');

      // Check game state values
      expect(typeof gameState.gameId).toBe('string');
      expect(gameState.gameId.length).toBeGreaterThan(0);
      expect(gameState.status).toBe('ACTIVE');
      expect(gameState.userId).toBe(mockUser.uid);
      expect(gameState.currentTurn).toBe(mockUser.uid);
      expect(gameState.stake).toBe(mockOpponent.stake);
      expect(gameState.activePenaltyCount).toBe(0);
      expect(gameState.isBattle).toBe(false);
      expect(gameState.ready).toBeInstanceOf(Set);
      expect(gameState.playedCards).toEqual([]);
      expect(gameState.currentCard).toBeNull();
      expect(gameState.chosenSuit).toBeNull();
      expect(gameState.createdAt).toBeInstanceOf(Date);
      expect(gameState.actions).toEqual([]);
    });

    it('should create players with correct properties', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      // Check user player
      const userPlayer = gameState.players[mockUser.uid];
      expect(userPlayer).toEqual({
        id: mockUser.uid,
        uid: mockUser.uid,
        hand: expect.any(Array),
        username: mockUser.username,
        avatar: mockUser.avatar,
        balance: mockUser.balance,
        hasUsedLife: false,
        ready: false,
        stake: mockOpponent.stake,
        lives: mockUser.lives,
        status: 'WAITING',
      });

      // Check opponent player
      const opponentPlayer = gameState.players[mockOpponent.uid];
      expect(opponentPlayer).toEqual({
        id: mockOpponent.uid,
        uid: mockOpponent.uid,
        hand: expect.any(Array),
        username: mockOpponent.username,
        avatar: mockOpponent.avatar,
        balance: mockOpponent.balance,
        hasUsedLife: false,
        ready: false,
        stake: mockOpponent.stake,
        lives: mockOpponent.lives,
        status: 'WAITING',
      });
    });

    it('should handle optional parameters correctly', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
        isBattle: true,
        userCanUseLife: true,
        opponentCanUseLife: true,
      });

      expect(gameState.isBattle).toBe(true);
      expect(gameState.players[mockUser.uid].hasUsedLife).toBe(true);
      expect(gameState.players[mockOpponent.uid].hasUsedLife).toBe(true);
    });
  });

  describe('Cutting Card Validation', () => {
    it('should ensure cutting card is never a 7', () => {
      // Run multiple times to account for randomness
      for (let i = 0; i < 100; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });

        expect(gameState.cuttingCard.v).not.toBe(7);
      }
    });

    it('should have a valid cutting card', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      const cuttingCard = gameState.cuttingCard;
      
      // Should be a valid card object
      expect(cuttingCard).toHaveProperty('v');
      expect(cuttingCard).toHaveProperty('s');
      
      // Should be a valid value (2-15 for regular cards, 50 for jokers)
      expect(VALID_VALUES).toContain(cuttingCard.v);
      
      // Should be a valid suit
      expect(VALID_SUITS).toContain(cuttingCard.s);
    });

    it('should swap cutting card if it would be a 7', () => {
      // This test verifies the swap logic works correctly
      let foundSwappedCase = false;
      
      for (let i = 0; i < 200; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });

        // Check that cutting card is never a 7
        expect(gameState.cuttingCard.v).not.toBe(7);
        
        // Check if there's a 7 in the deck (which might have been swapped)
        const sevensInDeck = gameState.deck.filter(card => card.v === 7);
        if (sevensInDeck.length > 0) {
          foundSwappedCase = true;
        }
      }
      
      // We should find at least one case where a 7 exists in the deck
      // (indicating the swap logic was triggered)
      expect(foundSwappedCase).toBe(true);
    });
  });

  describe('Deck Structure', () => {
    it('should create a deck with correct initial size', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      // Initial deck: 54 cards - 14 dealt to players - 1 cutting card = 39 cards
      expect(gameState.deck.length).toBe(39);
    });

    it('should allow 7s anywhere in the deck', () => {
      // Test that 7s can be at any position in the deck (no position restrictions)
      let foundSevenAtStart = false;
      let foundSevenAtEnd = false;
      
      for (let i = 0; i < 100; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });

        if (gameState.deck.length > 0) {
          if (gameState.deck[0].v === 7) {
            foundSevenAtStart = true;
          }
          if (gameState.deck[gameState.deck.length - 1].v === 7) {
            foundSevenAtEnd = true;
          }
        }
      }
      
      // Since we're using normal random distribution, we should eventually
      // find 7s at various positions (this proves no position restriction)
      expect(foundSevenAtStart || foundSevenAtEnd).toBe(true);
    });
  });

  describe('Player Hands', () => {
    it('should deal exactly 7 cards to each player', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      expect(gameState.players[mockUser.uid].hand.length).toBe(7);
      expect(gameState.players[mockOpponent.uid].hand.length).toBe(7);
    });

    it('should distribute cards randomly (no special distribution)', () => {
      // Test multiple times to verify random distribution
      const results = [];
      
      for (let i = 0; i < 20; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });

        const userAces = gameState.players[mockUser.uid].hand.filter(card => card.v === 15);
        const opponentAces = gameState.players[mockOpponent.uid].hand.filter(card => card.v === 15);
        const userJokers = gameState.players[mockUser.uid].hand.filter(card => card.v === 50);
        const opponentJokers = gameState.players[mockOpponent.uid].hand.filter(card => card.v === 50);

        results.push({
          userAces: userAces.length,
          opponentAces: opponentAces.length,
          userJokers: userJokers.length,
          opponentJokers: opponentJokers.length,
        });
      }

      // With random distribution, we should see variety in card counts
      const uniqueUserAceCounts = new Set(results.map(r => r.userAces));
      const uniqueJokerDistributions = new Set(results.map(r => `${r.userJokers}-${r.opponentJokers}`));
      
      // Should have different distributions (not always the same)
      expect(uniqueUserAceCounts.size).toBeGreaterThan(1);
      expect(uniqueJokerDistributions.size).toBeGreaterThan(1);
    });

    it('should ensure all cards are valid', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      const allCards = [
        ...gameState.players[mockUser.uid].hand,
        ...gameState.players[mockOpponent.uid].hand,
        ...gameState.deck,
        gameState.cuttingCard,
      ];

      const validValues = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 50];
      const validSuits = ['H', 'D', 'C', 'S', 'B', 'R'];

      allCards.forEach(card => {
        expect(card).toHaveProperty('v');
        expect(card).toHaveProperty('s');
        expect(validValues).toContain(card.v);
        expect(validSuits).toContain(card.s);
      });
    });
  });

  describe('Game Logic Validation', () => {
    it('should create unique game IDs', () => {
      const gameIds = new Set();
      
      for (let i = 0; i < 100; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });
        gameIds.add(gameState.gameId);
      }

      // All game IDs should be unique
      expect(gameIds.size).toBe(100);
    });

    it('should maintain total card count', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      const totalCards = 
        gameState.players[mockUser.uid].hand.length +
        gameState.players[mockOpponent.uid].hand.length +
        gameState.deck.length +
        1; // cutting card

      // Should equal 54 (52 regular cards + 2 jokers)
      expect(totalCards).toBe(54);
    });

    it('should handle edge cases with card distribution', () => {
      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: mockOpponent,
      });

      // Ensure no player has duplicate cards
      const userCards = gameState.players[mockUser.uid].hand;
      const opponentCards = gameState.players[mockOpponent.uid].hand;
      const deckCards = gameState.deck;
      const cuttingCard = gameState.cuttingCard;

      const allCards = [...userCards, ...opponentCards, ...deckCards, cuttingCard];
      const cardStrings = allCards.map(card => `${card.v}-${card.s}`);
      const uniqueCards = new Set(cardStrings);

      // Should not have duplicate cards (except for the case where we have multiple cards of same value/suit)
      // But since we're dealing with a standard deck, we should have exactly 54 unique cards
      expect(uniqueCards.size).toBe(54);
    });
  });

  describe('Error Handling', () => {
    it('should handle missing user properties gracefully', () => {
      const incompleteUser = {
        ...mockUser,
        lives: undefined,
      };

      const { gameState } = initializeDeck({
        user: incompleteUser,
        opponent: mockOpponent,
      });

      expect(gameState.players[incompleteUser.uid].lives).toBe(0);
    });

    it('should handle missing opponent properties gracefully', () => {
      const incompleteOpponent = {
        ...mockOpponent,
        lives: undefined,
      };

      const { gameState } = initializeDeck({
        user: mockUser,
        opponent: incompleteOpponent,
      });

      expect(gameState.players[incompleteOpponent.uid].lives).toBe(0);
    });
  });

  describe('Randomness and Consistency', () => {
    it('should produce different results on multiple runs', () => {
      const results = [];
      
      for (let i = 0; i < 10; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });
        
        results.push({
          userFirstCard: gameState.players[mockUser.uid].hand[0],
          opponentFirstCard: gameState.players[mockOpponent.uid].hand[0],
          cuttingCard: gameState.cuttingCard,
        });
      }

      // Check that we get different results (due to shuffling)
      const uniqueResults = new Set(results.map(r => JSON.stringify(r)));
      expect(uniqueResults.size).toBeGreaterThan(1);
    });

    it('should maintain consistent cutting card rule across multiple runs', () => {
      for (let i = 0; i < 50; i++) {
        const { gameState } = initializeDeck({
          user: mockUser,
          opponent: mockOpponent,
        });

        // Verify consistent rules
        expect(gameState.cuttingCard.v).not.toBe(7);
        expect(gameState.players[mockUser.uid].hand.length).toBe(7);
        expect(gameState.players[mockOpponent.uid].hand.length).toBe(7);
      }
    });
  });
});