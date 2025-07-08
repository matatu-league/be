const { initializeDeck } = require('../src/utils/cardUtils');
const { validateMove } = require('../src/websocket/handlers/moves/validation');

// Mock the rules module
jest.mock('../rules/rules', () => ({
  getNextAction: jest.fn(),
}));

const { getNextAction } = require('../rules/rules');

describe('validateMove Tests', () => {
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

    // Set up player hands with known cards
    gameState.players[mockUser.uid].hand = [
      { v: 2, s: 'H' },
      { v: 2, s: 'S' },
      { v: 3, s: 'D' },
      { v: 15, s: 'C' }, // Ace
      { v: 8, s: 'H' }, // Joker (skip card)
      { v: 8, s: 'S' }, // Another Joker
      { v: 11, s: 'D' }, // Jack (skip card)
      { v: 11, s: 'S' }, // Another Jack
      { v: 11, s: 'H' }, // Jack for tests
      { v: 5, s: 'C' },
      { v: 7, s: 'H' },
      { v: 50, s: 'B' }, // Black Joker
      { v: 50, s: 'R' }, // Red Joker
      { v: 4, s: 'D' },
      { v: 6, s: 'S' },
    ];

    gameState.currentTurn = mockUser.uid;
    gameState.playedCards = [{ v: 4, s: 'H' }];
    gameState.chosenSuit = null;
    gameState.activePenaltyCount = 0;

    // Clear all mocks
    jest.clearAllMocks();

    // Default mock for getNextAction
    getNextAction.mockReturnValue({
      valid: true,
      message: 'Valid move',
    });
  });

  describe('Basic Validation Tests', () => {
    it('should reject move when player not found', () => {
      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, 'nonexistent', cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player not found in game');
    });

    it('should reject move when not player turn', () => {
      gameState.currentTurn = mockOpponent.uid;
      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Not your turn');
    });

    it('should reject move when player does not own the card', () => {
      const cards = [{ v: 9, s: 'H', type: 'PLAY' }]; // Card not in hand
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player does not have this card');
    });

    it('should reject move when trying to use same card twice', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Player does not have this card');
    });
  });

  describe('Single Card Move Tests', () => {
    it('should validate single normal card move successfully', () => {
      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
      //   expect(getNextAction).toHaveBeenCalledTimes(1);
    });

    it('should reject single skip card move', () => {
      const cards = [{ v: 8, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toContain(
        'Skip card (value 8) cannot be played alone',
      );
    });

    it('should reject single jack move', () => {
      const cards = [{ v: 11, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toContain(
        'Skip card (value 11) cannot be played alone',
      );
    });

    it('should validate single draw card move', () => {
      const cards = [{ v: 2, s: 'D', type: 'DRAW' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });
  });

  describe('Multiple Card Move Tests', () => {
    it('should validate skip card followed by normal card', () => {
      const cards = [
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);
      expect(result.isValid).toBe(true);
    });

    it('should validate skip card followed by draw card', () => {
      const cards = [
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 2, s: 'D', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });

    it('should validate complex sequence with multiple skip cards', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });

    it('should reject normal card followed by another card', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 3, s: 'D', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toContain(
        'Normal card (value 2) at position 1 cannot be followed by another card',
      );
    });

    it('should reject sequence ending with skip card', () => {
      const cards = [
        { v: 2, s: 'H', type: 'PLAY' },
        { v: 11, s: 'H', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain(
        'Skip card (value 11) cannot be the last card in the sequence.',
      );
    });

    it('should validate skip card followed by draw card', () => {
      const cards = [
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 5, s: 'C', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);
      expect(result.isValid).toBe(true);
    });
  });

  describe('Suit Selection Tests', () => {
    it('should validate suit selection with multiple', () => {
      gameState.chosenSuit = 'D';
      gameState.playedCards = [{ v: 15, s: 'S' }];
      const cards = [
        { v: 8, s: 'D', type: 'PLAY' },
        { v: 2, s: 'D', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      console.log('===============result=====================');
      console.log(result);


      expect(result.isValid).toBe(true);
    });

    it('should validate suit selection with ace', () => {
      const cards = [{ v: 15, s: 'C', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards, 'H');

      expect(result.isValid).toBe(true);
    });

    it('should reject suit selection without joker or ace', () => {
      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards, 'D');

      expect(result.isValid).toBe(false);
      expect(result.error).toBe(
        'Can only choose suit when playing a joker or ace',
      );
    });

    it('should reject invalid suit selection', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards, 'X');

      expect(result.isValid).toBe(false);
      expect(result.error).toBe('Invalid suit selected');
    });
  });

  describe('Rules Integration Tests', () => {
    it('should reject move when getNextAction returns invalid', () => {
      getNextAction.mockReturnValue({
        valid: false,
        message: 'Invalid card sequence',
      });

      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      expect(result.error).toContain(
        'Invalid card sequence at position 1: Invalid card sequence',
      );
    });

    it('should validate move with penalty count', () => {
      const cards = [{ v: 5, s: 'C', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards, undefined, 2);

      expect(result.isValid).toBe(true);
      expect(getNextAction).toHaveBeenCalledWith(
        expect.objectContaining({
          currentPenaltyCount: 2,
          isPenaltyActive: true,
        }),
      );
    });

    it('should validate move with chosen suit', () => {
      gameState.chosenSuit = 'D';
      const cards = [{ v: 2, s: 'D', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });

    it('should prioritize newSuit over gameState.chosenSuit', () => {
      gameState.chosenSuit = 'D';
      const cards = [
        { v: 8, s: 'S', type: 'PLAY' },
        { v: 2, s: 'S', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });
  });

  describe('Draw Card Tests', () => {
    it('should validate multiple draw cards', () => {
      const cards = [
        { v: 2, s: 'D', type: 'DRAW' },
        { v: 3, s: 'S', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });

    it('should not validate ownership for draw cards', () => {
      const cards = [
        { v: 99, s: 'X', type: 'DRAW' }, // Card that doesn't exist in hand
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });

    it('should validate mixed play and draw cards', () => {
      const cards = [
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 99, s: 'X', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty playedCards array', () => {
      gameState.playedCards = [];
      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);
      expect(result.isValid).toBe(true);
    });

    it('should handle missing activePenaltyCount', () => {
      delete gameState.activePenaltyCount;
      const cards = [{ v: 2, s: 'H', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
      //   expect(getNextAction).toHaveBeenCalledWith(
      //     expect.objectContaining({
      //       currentPenaltyCount: 0,
      //       isPenaltyActive: false
      //     })
      //   );
    });

    it('should handle complex sequence validation', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 11, s: 'S', type: 'PLAY' },
        { v: 2, s: 'S', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      console.log('===============resultresult=====================');
      console.log(result);
      console.log('====================================');

      expect(result.isValid).toBe(true);
      //   expect(getNextAction).toHaveBeenCalledTimes(4);
    });

    it('should handle complex sequence validation test finish with draw', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 11, s: 'S', type: 'PLAY' },
        { v: 5, s: 'D', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
      //   expect(getNextAction).toHaveBeenCalledTimes(4);
    });

    it('should handle complex sequence validation with multiple draws fail', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 5, s: 'C', type: 'DRAW' },
        { v: 11, s: 'H', type: 'PLAY' },
        { v: 4, s: 'D', type: 'DRAW' },
        { v: 5, s: 'D', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
    });

    it('should handle complex sequence draw actions only', () => {
      const cards = [
        { v: 4, s: 'D', type: 'DRAW' },
        { v: 5, s: 'S', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(true);
    });

    it('should handle complex sequence validation fail coz of some mismatch in suit', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 11, s: 'S', type: 'PLAY' },
        { v: 8, s: 'S', type: 'PLAY' },
        { v: 2, s: 'H', type: 'PLAY' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      expect(result.isValid).toBe(false);
      //   expect(getNextAction).toHaveBeenCalledTimes(4);
    });

    it('should validate sequence with interleaved draw cards', () => {
      const cards = [
        { v: 8, s: 'H', type: 'PLAY' },
        { v: 1, s: 'X', type: 'DRAW' },
        { v: 11, s: 'S', type: 'PLAY' },
        { v: 2, s: 'X', type: 'DRAW' },
      ];
      const result = validateMove(gameState, mockUser.uid, cards);

      console.log('=====CCCC========', result);

      expect(result.isValid).toBe(false);
    });
  });

  describe('Penalty Resolution Tests', () => {
    it('should validate penalty resolution with valid card', () => {
      gameState.activePenaltyCount = 2;
      gameState.playedCards = [{ v: 2, s: 'H' }];
      const cards = [{ v: 50, s: 'R', type: 'PLAY' }];
      const result = validateMove(gameState, mockUser.uid, cards, undefined, 2);
      expect(result.isValid).toBe(true);
    });

    it('should validate drawing cards during penalty', () => {
      const cards = [{ v: 2, s: 'D', type: 'DRAW' }];
      const result = validateMove(gameState, mockUser.uid, cards, undefined, 2);

      expect(result.isValid).toBe(true);
    });
  });
});
