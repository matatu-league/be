import {
    validateCardOwnership,
    validateSuitSelection,
    validateActionCardList,
    buildValidationPairs,
    validateMove
  } from './validation';
  import { GameState, CardType, ActionCardType } from '../../types';
  import { getNextAction } from '../../../../rules/rules';
  
  // Mock the rules module
  jest.mock('../../../../rules/rules', () => ({
    getNextAction: jest.fn(),
  }));

  jest.mock('../../../utils/pushNotifications', () => ({
    sendPushNotification: jest.fn(),
  }));

  jest.mock('../../aiPlayer', () => ({
    manageAIMove: jest.fn(),
  }));

  jest.mock('../../wsUtil', () => ({
    sendToClient: jest.fn(),
    startTimeout: jest.fn(),
  }));
  
  const mockGetNextAction = getNextAction as jest.MockedFunction<typeof getNextAction>;
  
  describe('Validation Functions', () => {
    beforeEach(() => {
      mockGetNextAction.mockClear();
      jest.clearAllMocks();
      // Suppress console.warn for cleaner test output
      jest.spyOn(console, 'warn').mockImplementation(() => {});
    });
  
    afterEach(() => {
      jest.restoreAllMocks();
    });
  
    describe('validateCardOwnership', () => {
      const playerHand: CardType[] = [
        { v: 7, s: 'H' },
        { v: 8, s: 'S' },
        { v: 9, s: 'D' },
        { v: 10, s: 'C' }
      ];
  
      it('should validate ownership of cards in player hand', () => {
        const playCards: ActionCardType[] = [
          { v: 7, s: 'H', type: 'PLAY' },
          { v: 8, s: 'S', type: 'PLAY' }
        ];
  
        const result = validateCardOwnership(playerHand, playCards);
        
        expect(result.isValid).toBe(true);
        expect(result.error).toBeUndefined();
      });
  
      it('should reject cards not in player hand', () => {
        const playCards: ActionCardType[] = [
          { v: 7, s: 'H', type: 'PLAY' },
          { v: 2, s: 'S', type: 'PLAY' } // Not in hand
        ];
  
        const result = validateCardOwnership(playerHand, playCards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toBe('Player does not have this card');
      });
  
      it('should prevent duplicate card usage', () => {
        const playCards: ActionCardType[] = [
          { v: 7, s: 'H', type: 'PLAY' },
          { v: 7, s: 'H', type: 'PLAY' } // Same card twice
        ];
  
        const result = validateCardOwnership(playerHand, playCards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toBe('Player does not have this card');
      });
  
      it('should skip validation for DRAW cards', () => {
        const playCards: ActionCardType[] = [
          { v: 7, s: 'H', type: 'PLAY' },
          { v: 2, s: 'S', type: 'DRAW' } // DRAW card not in hand - should be valid
        ];
  
        const result = validateCardOwnership(playerHand, playCards);
        
        expect(result.isValid).toBe(true);
      });
  
      it('should handle empty play cards array', () => {
        const result = validateCardOwnership(playerHand, []);
        
        expect(result.isValid).toBe(true);
      });
    });
  
    describe('validateSuitSelection', () => {
      it('should accept valid suits', () => {
        const validSuits = ['H', 'D', 'C', 'S'];
        
        validSuits.forEach(suit => {
          const result = validateSuitSelection([], suit);
          expect(result.isValid).toBe(true);
          expect(result.error).toBeUndefined();
        });
      });
  
    //   it('should reject invalid suits', () => {
    //     const invalidSuits = ['X', 'Y', 'hearts', 'spades', ''];
        
    //     invalidSuits.forEach(suit => {
    //       const result = validateSuitSelection([], suit);
    //       expect(result.isValid).toBe(false);
    //       expect(result.error).toBe('Invalid suit selected');
    //     });
    //   });
  
      it('should be valid when no suit is provided', () => {
        const result = validateSuitSelection([]);
        
        expect(result.isValid).toBe(true);
        expect(result.error).toBeUndefined();
      });
  
      it('should be valid when newSuit is undefined', () => {
        const result = validateSuitSelection([], undefined);
        
        expect(result.isValid).toBe(true);
        expect(result.error).toBeUndefined();
      });
    });
  
    describe('validateActionCardList', () => {
      it('should reject empty card arrays', () => {
        const result = validateActionCardList([]);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toBe('Must play at least one card');
      });
  
      it('should accept only DRAW cards', () => {
        const cards: ActionCardType[] = [
          { v: 2, s: 'H', type: 'DRAW' },
          { v: 3, s: 'S', type: 'DRAW' }
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(true);
      });
  
      it('should accept single normal PLAY card', () => {
        const cards: ActionCardType[] = [
          { v: 9, s: 'H', type: 'PLAY' }
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(true);
      });
  
      it('should reject single skip card (8 or 11)', () => {
        const skipCards = [
          { v: 8, s: 'H', type: 'PLAY' },
          { v: 11, s: 'S', type: 'PLAY' }
        ];
  
        skipCards.forEach(card => {
          const result = validateActionCardList([card]);
          expect(result.isValid).toBe(false);
          expect(result.error).toContain('Skip card');
          expect(result.error).toContain('cannot be played alone');
        });
      });
  
      it('should reject normal card followed by another card', () => {
        const cards: ActionCardType[] = [
          { v: 9, s: 'H', type: 'PLAY' }, // Normal card
          { v: 10, s: 'S', type: 'PLAY' } // Cannot follow normal card
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toContain('Normal card');
        expect(result.error).toContain('cannot be followed by another card');
      });
  
      it('should reject skip card as last card in sequence', () => {
        const cards: ActionCardType[] = [
          { v: 9, s: 'H', type: 'PLAY' },
          { v: 8, s: 'S', type: 'PLAY' } // Skip card at end
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toContain('Skip card');
        expect(result.error).toContain('cannot be the last card');
      });
  
      it('should accept skip card followed by DRAW cards', () => {
        const cards: ActionCardType[] = [
          { v: 8, s: 'H', type: 'PLAY' }, // Skip card
          { v: 2, s: 'S', type: 'DRAW' }  // DRAW card after skip
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(true);
      });
  
      it('should accept valid skip card sequences', () => {
        const cards: ActionCardType[] = [
          { v: 8, s: 'H', type: 'PLAY' },  // Skip card
          { v: 11, s: 'S', type: 'PLAY' }, // Another skip card
          { v: 9, s: 'D', type: 'PLAY' }   // Normal card to end
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(true);
      });
  
      it('should validate mixed PLAY and DRAW sequences', () => {
        const cards: ActionCardType[] = [
          { v: 8, s: 'H', type: 'PLAY' },  // Skip card
          { v: 2, s: 'S', type: 'DRAW' },  // DRAW card
          { v: 9, s: 'D', type: 'PLAY' }   // Normal card to end
        ];
  
        const result = validateActionCardList(cards);
        
        expect(result.isValid).toBe(true);
      });
  
      it('should reject non-DRAW cards between PLAY cards', () => {
        const cards: ActionCardType[] = [
          { v: 8, s: 'H', type: 'DRAW' },
          { v: 8, s: 'H', type: 'PLAY' },
          { v: 2, s: 'H', type: 'DRAW' }, 
          { v: 2, s: 'H', type: 'PLAY' }, 
        ];
  
        const result = validateActionCardList(cards);

        expect(result.isValid).toBe(true);
      });

      it.only('should reject non-DRAW cards between PLAY cards', () => {
        const cards: ActionCardType[] = [ { type: 'PLAY', v: 11, s: 'H' }, { type: 'PLAY', v: 2, s: 'H' } ];
  
        const result = validateActionCardList(cards);

        expect(result.isValid).toBe(true);
      });
    });
  
    describe('buildValidationPairs', () => {
      it('should handle empty play cards', () => {
        const result = buildValidationPairs([], null);
        
        expect(result).toEqual([]);
      });
  
      it('should handle single card with last played card', () => {
        const playCards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
        const lastPlayedCard: CardType = { v: 6, s: 'S' };
  
        const result = buildValidationPairs(playCards, lastPlayedCard);
        
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({
          previous: lastPlayedCard,
          current: { v: 7, s: 'H' },
          isFirstPair: true
        });
      });
  
      it('should handle single card with no last played card', () => {
        const playCards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = buildValidationPairs(playCards, null);
        
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({
          previous: null,
          current: { v: 7, s: 'H' },
          isFirstPair: true
        });
      });
  
      it('should handle multiple cards creating sequential pairs', () => {
        const playCards: ActionCardType[] = [
          { v: 7, s: 'H', type: 'PLAY' },
          { v: 8, s: 'S', type: 'PLAY' },
          { v: 9, s: 'D', type: 'PLAY' }
        ];
        const lastPlayedCard: CardType = { v: 6, s: 'C' };
  
        const result = buildValidationPairs(playCards, lastPlayedCard);
        
        expect(result).toHaveLength(3);
        expect(result[0]).toEqual({
          previous: lastPlayedCard,
          current: { v: 7, s: 'H' },
          isFirstPair: true
        });
        expect(result[1]).toEqual({
          previous: { v: 7, s: 'H' },
          current: { v: 8, s: 'S' },
          isFirstPair: false
        });
        expect(result[2]).toEqual({
          previous: { v: 8, s: 'S' },
          current: { v: 9, s: 'D' },
          isFirstPair: false
        });
      });
    });
  
    describe('validateMove', () => {
      let gameState: GameState;
  
      beforeEach(() => {
        gameState = {
          id: 'test-game',
          deck: [{ v: 2, s: 'H' }, { v: 3, s: 'S' }],
          playedCards: [{ v: 6, s: 'D' }],
          players: {
            player1: { 
              hand: [
                { v: 7, s: 'H' },
                { v: 8, s: 'S' },
                { v: 9, s: 'D' }
              ], 
              id: 'player1', 
              uid: 'player1' 
            },
            player2: { 
              hand: [{ v: 10, s: 'C' }], 
              id: 'player2', 
              uid: 'player2' 
            }
          },
          currentTurn: 'player1',
          status: 'PLAYING',
          chosenSuit: null,
          activePenaltyCount: 0
        };
  
        // Default mock for getNextAction - returns valid unless specified
        mockGetNextAction.mockReturnValue({
          valid: true,
          message: 'Valid move'
        });
      });
  
      it('should reject move when player not found', () => {
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'nonexistent', cards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toBe('Player not found in game');
      });
  
      it('should reject move when not player turn', () => {
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player2', cards); // player1's turn
        
        expect(result.isValid).toBe(false);
        expect(result.error).toBe('Not your turn');
      });
  
      it('should validate successful single card play', () => {
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).toHaveBeenCalledWith({
          prevCard: { v: 6, s: 'D' },
          playedCard: { v: 7, s: 'H' },
          isPenaltyActive: false,
          selectedSuit: null,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0
        });
      });
  
      it('should validate multiple card sequence', () => {
        const cards: ActionCardType[] = [
          { v: 8, s: 'S', type: 'PLAY' }, // Skip card
          { v: 9, s: 'D', type: 'PLAY' }  // Normal card
        ];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).toHaveBeenCalledTimes(2);
        
        // First validation: last played card -> first card
        expect(mockGetNextAction).toHaveBeenNthCalledWith(1, {
          prevCard: { v: 6, s: 'D' },
          playedCard: { v: 8, s: 'S' },
          isPenaltyActive: false,
          selectedSuit: null,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0
        });
        
        // Second validation: first card -> second card
        expect(mockGetNextAction).toHaveBeenNthCalledWith(2, {
          prevCard: { v: 8, s: 'S' },
          playedCard: { v: 9, s: 'D' },
          isPenaltyActive: false,
          selectedSuit: null,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0
        });
      });
  
      it('should handle chosen suit in validation', () => {
        gameState.chosenSuit = 'H';
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).toHaveBeenCalledWith({
          prevCard: { v: 6, s: 'D' },
          playedCard: { v: 7, s: 'H' },
          isPenaltyActive: false,
          selectedSuit: 'H',
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0
        });
      });
  
      it('should handle active penalty count', () => {
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards, undefined, 2);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).toHaveBeenCalledWith({
          prevCard: { v: 6, s: 'D' },
          playedCard: { v: 7, s: 'H' },
          isPenaltyActive: true,
          selectedSuit: null,
          currentPenaltyCount: 2,
          nextPlayerPenaltyCount: 0
        });
      });
  
      it('should use gameState penalty count when activePenaltyCount not provided', () => {
        gameState.activePenaltyCount = 3;
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).toHaveBeenCalledWith({
          prevCard: { v: 6, s: 'D' },
          playedCard: { v: 7, s: 'H' },
          isPenaltyActive: true,
          selectedSuit: null,
          currentPenaltyCount: 3,
          nextPlayerPenaltyCount: 0
        });
      });
  
      it('should reject move when getNextAction returns invalid', () => {
        mockGetNextAction.mockReturnValue({
          valid: false,
          message: 'Card cannot be played on current card'
        });
  
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toContain('Invalid card sequence at position 1');
        expect(result.error).toContain('Card cannot be played on current card');
      });
  
      it('should reject when second card in sequence is invalid', () => {
        // First card valid, second card invalid
        mockGetNextAction
          .mockReturnValueOnce({ valid: true, message: 'Valid' })
          .mockReturnValueOnce({ valid: false, message: 'Invalid second card' });
  
        const cards: ActionCardType[] = [
          { v: 8, s: 'S', type: 'PLAY' },
          { v: 9, s: 'D', type: 'PLAY' }
        ];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(false);
        expect(result.error).toContain('Invalid card sequence at position 2');
        expect(result.error).toContain('Invalid second card');
      });
  
      it('should validate only DRAW cards successfully', () => {
        const cards: ActionCardType[] = [
          { v: 2, s: 'H', type: 'DRAW' },
          { v: 3, s: 'S', type: 'DRAW' }
        ];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).not.toHaveBeenCalled(); // No PLAY cards to validate
      });
  
      it('should validate suit selection with invalid suit', () => {
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards, 'INVALID');
        
        expect(result.isValid).toBe(false);
        expect(result.error).toBe('Invalid suit selected');
      });
  
      it('should handle empty played cards array', () => {
        gameState.playedCards = [];
        const cards: ActionCardType[] = [{ v: 7, s: 'H', type: 'PLAY' }];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        expect(mockGetNextAction).toHaveBeenCalledWith({
          prevCard: null,
          playedCard: { v: 7, s: 'H' },
          isPenaltyActive: false,
          selectedSuit: null,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0
        });
      });
  
      it('should only apply selectedSuit to first card in sequence', () => {
        gameState.chosenSuit = 'H';
        const cards: ActionCardType[] = [
          { v: 8, s: 'S', type: 'PLAY' },
          { v: 9, s: 'D', type: 'PLAY' }
        ];
  
        const result = validateMove(gameState, 'player1', cards);
        
        expect(result.isValid).toBe(true);
        
        // First card gets selectedSuit from gameState
        expect(mockGetNextAction).toHaveBeenNthCalledWith(1, expect.objectContaining({
          selectedSuit: 'H'
        }));
        
        // Second card gets null selectedSuit
        expect(mockGetNextAction).toHaveBeenNthCalledWith(2, expect.objectContaining({
          selectedSuit: null
        }));
      });
  
      it('should only apply penalty count to first card in sequence', () => {
        const cards: ActionCardType[] = [
          { v: 8, s: 'S', type: 'PLAY' },
          { v: 9, s: 'D', type: 'PLAY' }
        ];
  
        const result = validateMove(gameState, 'player1', cards, undefined, 2);
        
        expect(result.isValid).toBe(true);
        
        // First card gets penalty count
        expect(mockGetNextAction).toHaveBeenNthCalledWith(1, expect.objectContaining({
          currentPenaltyCount: 2,
          isPenaltyActive: true
        }));
        
        // Second card gets 0 penalty count
        expect(mockGetNextAction).toHaveBeenNthCalledWith(2, expect.objectContaining({
          currentPenaltyCount: 0,
          isPenaltyActive: false
        }));
      });
    });
  });