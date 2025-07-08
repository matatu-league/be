const { initializeDeck } = require('../src/utils/cardUtils');
const {
  validateCardOwnership,
  validateSuitSelection,
  validateActionCardList,
  buildValidationPairs,
  validatePenaltyResolution,
  validateMove
} = require('../src/websocket/handlers/moves/validation');

// Mock the rules module
jest.mock('../rules/rules', () => ({
  getNextAction: jest.fn()
}));

const { getNextAction } = require('../rules/rules');

describe('Validation Functions', () => {
  // Test constants
  const mockUser = {
    id: 'user123',
    uid: 'user123',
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

  let gameState;

  beforeEach(() => {
    // Initialize a fresh game state for each test
    const result = initializeDeck({
      user: mockUser,
      opponent: mockOpponent,
    });
    gameState = result.gameState;
    
    // Clear all mocks
    jest.clearAllMocks();
  });

  describe('validateCardOwnership', () => {
    it('should return valid when player owns all cards', () => {
      const playerHand = [
        { v: 2, s: 'H' },
        { v: 3, s: 'D' },
        { v: 4, s: 'C' },
        { v: 5, s: 'S' }
      ];

      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 3, s: 'D', type: 'PLAY' }
      ];

      const result = validateCardOwnership(playerHand, playCards);
      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should return invalid when player does not own a card', () => {
      const playerHand = [
        { v: 2, s: 'H' },
        { v: 3, s: 'D' }
      ];

      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 4, s: 'C', type: 'PLAY' } // Player doesn't have this card
      ];

      const result = validateCardOwnership(playerHand, playCards);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player does not have this card');
    });

    it('should handle empty play cards array', () => {
      const playerHand = [
        { v: 2, s: 'H' },
        { v: 3, s: 'D' }
      ];

      const result = validateCardOwnership(playerHand, []);
      expect(result.isValid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should handle jokers correctly', () => {
      const playerHand = [
        { v: 8, s: 'B' }, // Black joker
        { v: 8, s: 'R' }  // Red joker
      ];

      const playCards = [
        { v: 8, s: 'B', type: 'PLAY' }
      ];

      const result = validateCardOwnership(playerHand, playCards);
      expect(result.isValid).toBe(true);
    });

    it('should differentiate between black and red jokers', () => {
      const playerHand = [
        { v: 8, s: 'B' } // Only black joker
      ];

      const playCards = [
        { v: 8, s: 'R', type: 'PLAY' } // Trying to play red joker
      ];

      const result = validateCardOwnership(playerHand, playCards);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player does not have this card');
    });

    it('should handle duplicate cards in hand', () => {
      const playerHand = [
        { v: 2, s: 'H' },
        { v: 2, s: 'H' } // Duplicate card
      ];

      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      const result = validateCardOwnership(playerHand, playCards);
      expect(result.isValid).toBe(true);
    });

    it('should fail when trying to play more duplicates than owned', () => {
      const playerHand = [
        { v: 2, s: 'H' },
        { v: 2, s: 'D' } // Two copies
      ];

      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' },
      ];

      const result = validateCardOwnership(playerHand, playCards);

      console.log('====================================');
      console.log(result);
      console.log('====================================');

      
      expect(result.isValid).toBe(false);
    });
  });

  describe('validateSuitSelection', () => {
    it('should return valid when no suit is selected', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      const result = validateSuitSelection(playCards);
      expect(result.isValid).toBe(true);
    });

    it('should return valid when playing joker with valid suit', () => {
      const playCards = [
        { v: 8, s: 'B', type: 'PLAY' } // Joker
      ];

      const result = validateSuitSelection(playCards, 'H');
      expect(result.isValid).toBe(true);
    });

    it('should return valid when playing ace with valid suit', () => {
      const playCards = [
        { v: 15, s: 'H', type: 'PLAY' } // Ace
      ];

      const result = validateSuitSelection(playCards, 'D');
      expect(result.isValid).toBe(true);
    });

    it('should return invalid when selecting suit without joker or ace', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      const result = validateSuitSelection(playCards, 'D');
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Can only choose suit when playing a joker or ace');
    });

    it('should return invalid when selecting invalid suit', () => {
      const playCards = [
        { v: 15, s: 'H', type: 'PLAY' } // Ace
      ];

      const result = validateSuitSelection(playCards, 'X');
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Invalid suit selected');
    });

    it('should validate all valid suits', () => {
      const playCards = [
        { v: 15, s: 'H', type: 'PLAY' }
      ];

      const validSuits = ['H', 'D', 'C', 'S'];
      
      validSuits.forEach(suit => {
        const result = validateSuitSelection(playCards, suit);
        expect(result.isValid).toBe(true);
      });
    });

    it('should handle multiple cards with joker', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 8, s: 'B', type: 'PLAY' } // Joker
      ];

      const result = validateSuitSelection(playCards, 'C');
      expect(result.isValid).toBe(true);
    });

    it('should return invalid when suit is selected but no joker or ace in play', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 3, s: 'D', type: 'PLAY' }
      ];

      const result = validateSuitSelection(playCards, 'C');
      expect(result.isValid).toBe(false);
    });

    it('should allow suit selection with multiple jokers', () => {
      const playCards = [
        { v: 8, s: 'B', type: 'PLAY' },
        { v: 8, s: 'R', type: 'PLAY' }
      ];

      const result = validateSuitSelection(playCards, 'S');
      expect(result.isValid).toBe(true);
    });
  });

  describe('validateActionCardList', () => {
    it('should return valid for empty play cards', () => {
      const result = validateActionCardList([]);
      expect(result.isValid).toBe(false);
    });

    it('should return valid for single card', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(true);
    });

    it('should return valid for valid sequence of skip and normal cards', () => {
      const playCards = [
        { v: 8, s: 'C', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' }, // Normal
        { v: 11, s: 'D', type: 'PLAY' }
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(true);
    });

    it('should return invalid for adjacent normal cards', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }, // Normal
        { v: 3, s: 'D', type: 'PLAY' }  // Normal
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('Normal cards cannot be adjacent');
    });

    it('should return valid for sequence starting with normal card followed by skip', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }, // Normal
        { v: 8, s: 'B', type: 'PLAY' }  // Joker (skip)
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(true);
    });

    it('should return valid for sequence ending with normal card preceded by skip', () => {
      const playCards = [
        { v: 8, s: 'B', type: 'PLAY' }, // Joker (skip)
        { v: 2, s: 'H', type: 'PLAY' }  // Normal
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(true);
    });

    it('should return invalid for multiple adjacent normal cards in longer sequence', () => {
      const playCards = [
        { v: 8, s: 'B', type: 'PLAY' }, // Joker (skip)
        { v: 2, s: 'H', type: 'PLAY' }, // Normal
        { v: 3, s: 'D', type: 'PLAY' }, // Normal (invalid)
        { v: 11, s: 'C', type: 'PLAY' } // Jack (skip)
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('positions 2 and 3');
    });

    it('should handle all skip cards sequence', () => {
      const playCards = [
        { v: 8, s: 'B', type: 'PLAY' },
        { v: 11, s: 'D', type: 'PLAY' },
        { v: 8, s: 'R', type: 'PLAY' }
      ];

      const result = validateActionCardList(playCards);
      expect(result.isValid).toBe(true);
    });
  });

  describe('buildValidationPairs', () => {
    it('should return empty array for empty play cards', () => {
      const result = buildValidationPairs([], null);
      expect(result).toEqual([]);
    });

    it('should handle single card correctly', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];
      const lastPlayedCard = { v: 3, s: 'D' };

      const result = buildValidationPairs(playCards, lastPlayedCard);
      
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        previous: lastPlayedCard,
        current: { v: 2, s: 'H' },
        isFirstPair: true
      });
    });

    it('should handle single card with null last played card', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      const result = buildValidationPairs(playCards, null);
      
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        previous: null,
        current: { v: 2, s: 'H' },
        isFirstPair: true
      });
    });

    it('should handle multiple cards correctly', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 3, s: 'D', type: 'PLAY' },
        { v: 4, s: 'C', type: 'PLAY' }
      ];
      const lastPlayedCard = { v: 5, s: 'S' };

      const result = buildValidationPairs(playCards, lastPlayedCard);
      
      expect(result).toHaveLength(3);
      
      // First pair: lastPlayedCard -> first card
      expect(result[0]).toEqual({
        previous: lastPlayedCard,
        current: { v: 2, s: 'H' },
        isFirstPair: true
      });
      
      // Second pair: first card -> second card
      expect(result[1]).toEqual({
        previous: { v: 2, s: 'H' },
        current: { v: 3, s: 'D' },
        isFirstPair: false
      });
      
      // Third pair: second card -> third card
      expect(result[2]).toEqual({
        previous: { v: 3, s: 'D' },
        current: { v: 4, s: 'C' },
        isFirstPair: false
      });
    });

    it('should convert ActionCardType to CardType correctly', () => {
      const playCards = [
        { v: 8, s: 'B', type: 'PLAY', id: 'some-id' } // Action card with extra properties
      ];

      const result = buildValidationPairs(playCards, null);
      
      expect(result[0].current).toEqual({ v: 8, s: 'B' });
      expect(result[0].current).not.toHaveProperty('type');
      expect(result[0].current).not.toHaveProperty('id');
    });

    it('should mark only first pair as isFirstPair', () => {
      const playCards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 3, s: 'D', type: 'PLAY' },
        { v: 4, s: 'C', type: 'PLAY' }
      ];

      const result = buildValidationPairs(playCards, { v: 5, s: 'S' });
      
      expect(result[0].isFirstPair).toBe(true);
      expect(result[1].isFirstPair).toBe(false);
      expect(result[2].isFirstPair).toBe(false);
    });
  });

  describe('validatePenaltyResolution', () => {
    beforeEach(() => {
      // Set up a penalty state
      gameState.activePenaltyCount = 2;
      gameState.playedCards = [{ v: 2, s: 'H' }];
    });

    it('should return valid when drawing cards during penalty', () => {
      const cards = [
        { v: 0, s: '', type: 'DRAW' }
      ];

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(true);
    });

    it('should validate penalty resolution with valid card', () => {
      const cards = [
        { v: 2, s: 'D', type: 'PLAY' }
      ];

      // Mock getNextAction to return valid result
      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid penalty resolution'
      });

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(true);
      
      // Verify getNextAction was called with correct parameters
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 2, s: 'D' },
        isPenaltyActive: true,
        selectedSuit: null,
        currentPenaltyCount: 2,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should return invalid when penalty resolution fails', () => {
      const cards = [
        { v: 5, s: 'C', type: 'PLAY' }
      ];

      // Mock getNextAction to return invalid result
      getNextAction.mockReturnValue({
        valid: false,
        message: 'Cannot play this card during penalty'
      });

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Penalty resolution failed: Cannot play this card during penalty');
    });

    it('should handle empty game state playedCards', () => {
      gameState.playedCards = [];
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid'
      });

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(true);
      
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: null,
        playedCard: { v: 2, s: 'H' },
        isPenaltyActive: true,
        selectedSuit: null,
        currentPenaltyCount: 2,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should handle mixed card types', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 0, s: '', type: 'DRAW' }
      ];

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(true);
    });

    it('should handle multiple play cards during penalty', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 2, s: 'D', type: 'PLAY' }
      ];

      getNextAction
        .mockReturnValueOnce({ valid: true, message: 'First card valid' })
        .mockReturnValueOnce({ valid: true, message: 'Second card valid' });

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(true);
      
      // First call should have penalty active
      expect(getNextAction).toHaveBeenNthCalledWith(1, {
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 2, s: 'H' },
        isPenaltyActive: true,
        selectedSuit: null,
        currentPenaltyCount: 2,
        nextPlayerPenaltyCount: 0,
      });
      
      // Second call should not have penalty active (subsequent pair)
      expect(getNextAction).toHaveBeenNthCalledWith(2, {
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 2, s: 'D' },
        isPenaltyActive: false,
        selectedSuit: null,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should fail if first play card fails penalty resolution', () => {
      const cards = [
        { v: 3, s: 'H', type: 'PLAY' }, // Invalid for penalty
        { v: 2, s: 'D', type: 'PLAY' }  // Valid but won't be checked
      ];

      getNextAction.mockReturnValue({
        valid: false,
        message: 'Invalid penalty resolution'
      });

      const result = validatePenaltyResolution(gameState, cards, 2);
      expect(result.isValid).toBe(false);
      expect(getNextAction).toHaveBeenCalledTimes(1);
    });
  });

  describe('validateMove', () => {
    beforeEach(() => {
      // Set up player hands with known cards that match all test cases
      gameState.players[mockUser.uid].hand = [
        { v: 2, s: 'H' },
        { v: 2, s: 'S' }, // Added for the single card move test
        { v: 3, s: 'D' },
        { v: 15, s: 'C' }, // Ace
        { v: 50, s: 'B' },
        { v: 11, s: 'D' }, // Jack (skip card)
        { v: 5, s: 'C' },  // For penalty tests
        { v: 7, s: 'H' },
        { v: 11, s: 'S' },
        { v: 2, s: 'H' },
        { v: 11, s: 'H' }   // For "does not own" test case
      ];
      
      gameState.currentTurn = mockUser.uid;
      gameState.playedCards = [{ v: 4, s: 'S' }];
    });

    it('should return invalid when player not found', () => {
      const result = validateMove(gameState, 'nonexistent', [], undefined, 0);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player not found in game');
    });

    it('should return invalid when not player turn', () => {
      gameState.currentTurn = mockOpponent.uid;
      
      const result = validateMove(gameState, mockUser.uid, [], undefined, 0);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Not your turn');
    });

    it('should return invalid when player does not own cards', () => {
      const cards = [
        { v: 99, s: 'H', type: 'PLAY' } // Player definitely doesn't have this card
      ];

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player does not have this card');
    });

    it('should return invalid when suit selection is invalid', () => {
      const cards = [
        { v: 8, s: 'B', type: 'PLAY' } // Joker requires valid suit if provided
      ];

      const result = validateMove(gameState, mockUser.uid, cards, 'X', 0);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Invalid suit selected');
    });

    it('should return invalid when action card list is invalid', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 3, s: 'D', type: 'PLAY' } // Adjacent normal cards
      ];

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('Normal cards cannot be adjacent');
    });

    it('should validate single card move successfully', () => {
      const cards = [
        { v: 2, s: 'S', type: 'PLAY' } // Player has this card
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);

      
      expect(result.isValid).toBe(true);
      
      // expect(getNextAction).toHaveBeenCalledWith({
      //   prevCard: { v: 4, s: 'S' },
      //   playedCard: { v: 2, s: 'S' }, // Fixed to match played card
      //   isPenaltyActive: false,
      //   selectedSuit: null,
      //   currentPenaltyCount: 0,
      //   nextPlayerPenaltyCount: 0,
      // });
    });

    it('should validate multiple card move successfully', () => {
      const cards = [
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' }
         // Joker (value 8)
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);

      console.log('==================resultx==================');
      console.log(result);
      console.log('====================================');

      expect(result.isValid).toBe(true);
      
      // Should be called twice for the two validation pairs
      expect(getNextAction).toHaveBeenCalledTimes(2);
      
      // First call: previous card -> first played card
      // expect(getNextAction).toHaveBeenNthCalledWith(1, {
      //   prevCard: { v: 4, s: 'S' },
      //   playedCard: { v: 2, s: 'H' },
      //   isPenaltyActive: false,
      //   selectedSuit: null,
      //   currentPenaltyCount: 0,
      //   nextPlayerPenaltyCount: 0,
      // });
      
      // Second call: first played card -> second played card
      expect(getNextAction).toHaveBeenNthCalledWith(2, {
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 8, s: 'B' },
        isPenaltyActive: false,
        selectedSuit: null,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should handle suit selection with ace', () => {
      const cards = [
        { v: 15, s: 'C', type: 'PLAY' } // Player has this ace
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, 'H', 0);
      expect(result.isValid).toBe(true);
      
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: { v: 4, s: 'S' },
        playedCard: { v: 15, s: 'C' },
        isPenaltyActive: false,
        selectedSuit: 'H',
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should handle penalty active state', () => {
      const cards = [
        { v: 5, s: 'C', type: 'PLAY' } // Player has this card for penalty test
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid penalty resolution'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 4);
      expect(result.isValid).toBe(true);
      
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: { v: 4, s: 'S' },
        playedCard: { v: 5, s: 'C' },
        isPenaltyActive: true,
        selectedSuit: null,
        currentPenaltyCount: 4,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should return invalid when card sequence validation fails', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 11, s: 'D', type: 'PLAY' } // Jack (skip card)
      ];

      // First validation passes, second fails
      getNextAction
        .mockReturnValueOnce({ valid: true, message: 'First card valid' })
        .mockReturnValueOnce({ valid: false, message: 'Second card invalid' });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Invalid card sequence at position 2: Second card invalid');
    });

    it('should handle empty playedCards array', () => {
      gameState.playedCards = [];
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' }
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(true);
      
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: null,
        playedCard: { v: 2, s: 'H' },
        isPenaltyActive: false,
        selectedSuit: null,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should handle non-PLAY card types', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 0, s: '', type: 'DRAW' }
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(true);
      
      // Should only validate PLAY cards
      expect(getNextAction).toHaveBeenCalledTimes(1);
    });

    it('should use existing chosen suit when no new suit provided', () => {
      gameState.chosenSuit = 'D';
      const cards = [
        { v: 15, s: 'C', type: 'PLAY' } // Ace
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(true);
      
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: { v: 4, s: 'S' },
        playedCard: { v: 15, s: 'C' },
        isPenaltyActive: false,
        selectedSuit: 'D',
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should override existing chosen suit with new suit', () => {
      gameState.chosenSuit = 'D';
      const cards = [
        { v: 15, s: 'C', type: 'PLAY' }
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid move'
      });

      const result = validateMove(gameState, mockUser.uid, cards, 'S', 0);
      expect(result.isValid).toBe(true);
      
      expect(getNextAction).toHaveBeenCalledWith({
        prevCard: { v: 4, s: 'S' },
        playedCard: { v: 15, s: 'C' },
        isPenaltyActive: false,
        selectedSuit: 'S',
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should handle multiple cards with penalty resolution', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 8, s: 'B', type: 'PLAY' } // Joker
      ];

      getNextAction
        .mockReturnValueOnce({ valid: true, message: 'Valid penalty resolution' })
        .mockReturnValueOnce({ valid: true, message: 'Valid move' });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 2);
      expect(result.isValid).toBe(true);
      
      // First call should have penalty active
      expect(getNextAction).toHaveBeenNthCalledWith(1, {
        prevCard: { v: 4, s: 'S' },
        playedCard: { v: 2, s: 'H' },
        isPenaltyActive: true,
        selectedSuit: null,
        currentPenaltyCount: 2,
        nextPlayerPenaltyCount: 0,
      });
      
      // Second call should not have penalty active
      expect(getNextAction).toHaveBeenNthCalledWith(2, {
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 8, s: 'B' },
        isPenaltyActive: false,
        selectedSuit: null,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });
  });

  describe('Integration Tests', () => {
    it('should handle complete game flow validation', () => {
      // Set up a realistic game scenario
      gameState.players[mockUser.uid].hand = [
        { v: 2, s: 'H' },
        { v: 2, s: 'D' },
        { v: 2, s: 'C' },
        { v: 15, s: 'S' }
      ];
      
      gameState.currentTurn = mockUser.uid;
      gameState.playedCards = [{ v: 3, s: 'H' }];
      
      // Test valid sequence: 2H, 2D, 2C
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 2, s: 'D', type: 'PLAY' },
        { v: 2, s: 'C', type: 'PLAY' }
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid sequence'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 0);
      expect(result.isValid).toBe(true);
      expect(getNextAction).toHaveBeenCalledTimes(3);
    });

    it('should handle penalty resolution scenario', () => {
      gameState.players[mockUser.uid].hand = [
        { v: 2, s: 'H' },
        { v: 2, s: 'D' }
      ];
      
      gameState.currentTurn = mockUser.uid;
      gameState.playedCards = [{ v: 2, s: 'C' }];
      gameState.activePenaltyCount = 2;
      
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 2, s: 'D', type: 'PLAY' }
      ];

      getNextAction.mockReturnValue({
        valid: true,
        message: 'Valid penalty resolution'
      });

      const result = validateMove(gameState, mockUser.uid, cards, undefined, 2);
      expect(result.isValid).toBe(true);
      
      // First call should have penalty active
      expect(getNextAction).toHaveBeenNthCalledWith(1, {
        prevCard: { v: 2, s: 'C' },
        playedCard: { v: 2, s: 'H' },
        isPenaltyActive: true,
        selectedSuit: null,
        currentPenaltyCount: 2,
        nextPlayerPenaltyCount: 0,
      });
      
      // Second call should not have penalty active (subsequent pair)
      expect(getNextAction).toHaveBeenNthCalledWith(2, {
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 2, s: 'D' },
        isPenaltyActive: false,
        selectedSuit: null,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });

    it('should handle complex sequence with skip cards and suit selection', () => {
      gameState.players[mockUser.uid].hand = [
        { v: 2, s: 'H' },
        { v: 8, s: 'B' }, // Joker
        { v: 15, s: 'C' } // Ace
      ];
      
      gameState.currentTurn = mockUser.uid;
      gameState.playedCards = [{ v: 5, s: 'S' }];
      
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 8, s: 'B', type: 'PLAY' }, // Joker
        { v: 15, s: 'C', type: 'PLAY' } // Ace
      ];

      getNextAction
        .mockReturnValueOnce({ valid: true, message: 'Valid move' })
        .mockReturnValueOnce({ valid: true, message: 'Valid skip card' })
        .mockReturnValueOnce({ valid: true, message: 'Valid ace move' });

      const result = validateMove(gameState, mockUser.uid, cards, 'D', 0);
      expect(result.isValid).toBe(true);
      
      // Verify all three pairs were validated
      expect(getNextAction).toHaveBeenCalledTimes(3);
      
      // First pair should use the new suit for the joker
      expect(getNextAction).toHaveBeenNthCalledWith(2, {
        prevCard: { v: 2, s: 'H' },
        playedCard: { v: 8, s: 'B' },
        isPenaltyActive: false,
        selectedSuit: 'D',
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
      
      // Third pair should use the new suit for the ace
      expect(getNextAction).toHaveBeenNthCalledWith(3, {
        prevCard: { v: 8, s: 'B' },
        playedCard: { v: 15, s: 'C' },
        isPenaltyActive: false,
        selectedSuit: 'D',
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
    });
  });
});