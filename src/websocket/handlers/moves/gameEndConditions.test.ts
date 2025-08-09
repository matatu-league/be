import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { GameState, MoveData, PlayerState, Suit } from '../../types';
import {
  calculateHandValue,
  buildCardTotals,
  determineWinnerByCardTotal,
  checkNoCardsWin,
  checkCuttingCardWin,
  checkGameEndConditions
} from './gameEndValidations';

// Mock the endGame function
jest.mock('../endGame', () => ({
  endGame: jest.fn()
}));

import { endGame } from '../endGame';
const mockEndGame = endGame as jest.MockedFunction<typeof endGame>;

describe('Game End Conditions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('calculateHandValue', () => {
    it('should calculate correct value for empty hand', () => {
      expect(calculateHandValue([])).toBe(0);
    });

    it('should calculate correct value for Ace of Spades', () => {
      const cards = [{ v: 15, s: 'S' }]; // Ace of Spades
      expect(calculateHandValue(cards)).toBe(60);
    });

    it('should calculate correct value for twos', () => {
      const cards = [
        { v: 2, s: 'H' },
        { v: 2, s: 'D' },
        { v: 2, s: 'C' }
      ];
      expect(calculateHandValue(cards)).toBe(60); // 3 * 20
    });

    it('should calculate correct value for threes', () => {
      const cards = [
        { v: 3, s: 'H' },
        { v: 3, s: 'S' }
      ];
      expect(calculateHandValue(cards)).toBe(60); // 2 * 30
    });

    it('should calculate correct value for regular cards', () => {
      const cards = [
        { v: 7, s: 'H' },
        { v: 10, s: 'D' },
        { v: 13, s: 'C' } // King
      ];
      expect(calculateHandValue(cards)).toBe(30); // 7 + 10 + 13
    });

    it('should calculate correct value for mixed special and regular cards', () => {
      const cards = [
        { v: 15, s: 'S' }, // Ace of Spades: 60
        { v: 2, s: 'H' },  // Two: 20
        { v: 3, s: 'D' },  // Three: 30
        { v: 7, s: 'C' },  // Seven: 7
        { v: 11, s: 'H' }  // Jack: 11
      ];
      expect(calculateHandValue(cards)).toBe(128); // 60 + 20 + 30 + 7 + 11
    });

    it('should handle string values correctly', () => {
      const cards = [
        { v: '7', s: 'H' },
        { v: '10', s: 'D' }
      ];
      expect(calculateHandValue(cards)).toBe(17); // 7 + 10
    });

    it('should handle non-spades aces correctly', () => {
      const cards = [
        { v: 15, s: 'H' }, // Ace of Hearts: 15 (not 60)
        { v: 15, s: 'D' }, // Ace of Diamonds: 15
        { v: 15, s: 'C' }  // Ace of Clubs: 15
      ];
      expect(calculateHandValue(cards)).toBe(45); // 15 + 15 + 15
    });
  });

  describe('buildCardTotals', () => {
    const createMockGameState = (playerHands: Record<string, any[]>): GameState => ({
      gameId: 'test-game',
      players: Object.keys(playerHands).reduce((acc, playerId) => {
        acc[playerId] = {
          id: playerId,
          hand: playerHands[playerId]
        } as PlayerState;
        return acc;
      }, {} as Record<string, PlayerState>),
      userId: 'player1',
      currentTurn: 'player1',
      cuttingCard: { v: 7, s: Suit.Hearts },
      deck: [],
      ready: new Set(),
      playedCards: [],
      currentCard: null,
      chosenSuit: null,
      createdAt: new Date(),
      stake: { charge: 0, amount: 0, points: 0 },
      activePenaltyCount: 0,
      type: 'NORMAL',
      actions: [],
      status: 'PLAYING'
    });

    it('should build card totals for all players', () => {
      const gameState = createMockGameState({
        player1: [{ v: 7, s: 'H' }, { v: 10, s: 'D' }],
        player2: [{ v: 2, s: 'H' }, { v: 3, s: 'S' }]
      });

      const result = buildCardTotals(gameState);

      expect(result).toEqual({
        player1: 17, // 7 + 10
        player2: 50  // 20 + 30
      });
    });

    it('should handle empty hands', () => {
      const gameState = createMockGameState({
        player1: [],
        player2: [{ v: 5, s: 'H' }]
      });

      const result = buildCardTotals(gameState);

      expect(result).toEqual({
        player1: 0,
        player2: 5
      });
    });

    it('should handle single player', () => {
      const gameState = createMockGameState({
        player1: [{ v: 15, s: 'S' }] // Ace of Spades
      });

      const result = buildCardTotals(gameState);

      expect(result).toEqual({
        player1: 60
      });
    });
  });

  describe('determineWinnerByCardTotal', () => {
    const createMockGameState = (playerHands: Record<string, any[]>): GameState => ({
      gameId: 'test-game',
      players: Object.keys(playerHands).reduce((acc, playerId) => {
        acc[playerId] = {
          id: playerId,
          hand: playerHands[playerId]
        } as PlayerState;
        return acc;
      }, {} as Record<string, PlayerState>),
      userId: 'player1',
      currentTurn: 'player1',
      cuttingCard: { v: 7, s: Suit.Hearts },
      deck: [],
      ready: new Set(),
      playedCards: [],
      currentCard: null,
      chosenSuit: null,
      createdAt: new Date(),
      stake: { charge: 0, amount: 0, points: 0 },
      activePenaltyCount: 0,
      type: 'NORMAL',
      actions: [],
      status: 'PLAYING'
    });

    it('should determine winner with lowest card total', () => {
      const gameState = createMockGameState({
        player1: [{ v: 7, s: 'H' }],      // 7 points
        player2: [{ v: 10, s: 'D' }]      // 10 points
      });

      const result = determineWinnerByCardTotal(gameState);

      expect(result.winner).toBe('player1');
      expect(result.loser).toBe('player2');
      expect(result.cardTotals).toEqual({
        player1: 7,
        player2: 10
      });
    });

    it('should handle tie scenarios (first player wins)', () => {
      const gameState = createMockGameState({
        player1: [{ v: 5, s: 'H' }],
        player2: [{ v: 5, s: 'D' }]
      });

      const result = determineWinnerByCardTotal(gameState);

      expect(result.winner).toBe('player1');
      expect(result.loser).toBe('player2');
      expect(result.cardTotals).toEqual({
        player1: 5,
        player2: 5
      });
    });

    it('should handle complex hand values', () => {
      const gameState = createMockGameState({
        player1: [{ v: 15, s: 'S' }, { v: 2, s: 'H' }], // 60 + 20 = 80
        player2: [{ v: 7, s: 'H' }, { v: 8, s: 'D' }, { v: 9, s: 'C' }] // 7 + 8 + 9 = 24
      });

      const result = determineWinnerByCardTotal(gameState);

      expect(result.winner).toBe('player2');
      expect(result.loser).toBe('player1');
      expect(result.cardTotals).toEqual({
        player1: 80,
        player2: 24
      });
    });

    it('should handle empty hands', () => {
      const gameState = createMockGameState({
        player1: [],
        player2: [{ v: 5, s: 'H' }]
      });

      const result = determineWinnerByCardTotal(gameState);

      expect(result.winner).toBe('player1');
      expect(result.loser).toBe('player2');
      expect(result.cardTotals).toEqual({
        player1: 0,
        player2: 5
      });
    });
  });

  describe('checkNoCardsWin', () => {
    const createMockGameState = (playerHands: Record<string, any[]>): GameState => ({
      gameId: 'test-game',
      players: Object.keys(playerHands).reduce((acc, playerId) => {
        acc[playerId] = {
          id: playerId,
          hand: playerHands[playerId]
        } as PlayerState;
        return acc;
      }, {} as Record<string, PlayerState>),
      userId: 'player1',
      currentTurn: 'player1',
      cuttingCard: { v: 7, s: Suit.Hearts },
      deck: [],
      ready: new Set(),
      playedCards: [],
      currentCard: null,
      chosenSuit: null,
      createdAt: new Date(),
      stake: { charge: 0, amount: 0, points: 0 },
      activePenaltyCount: 0,
      type: 'NORMAL',
      actions: [],
      status: 'PLAYING'
    });

    const mockMoveData: MoveData = {
      gameId: 'test-game',
      from: 'player1',
      to: 'player2',
      cards: [],
      activePenaltyCount: 0
    };

    it('should return true and call endGame when player has no cards', () => {
      const gameState = createMockGameState({
        player1: [], // No cards
        player2: [{ v: 7, s: 'H' }]
      });

      const result = checkNoCardsWin(gameState, 'test-game', 'player1', mockMoveData);

      expect(result).toBe(true);
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1',
        loser: 'player2',
        reason: 'NO_CARDS',
        additionalData: mockMoveData
      });
    });

    it('should return false when player still has cards', () => {
      const gameState = createMockGameState({
        player1: [{ v: 7, s: 'H' }], // Has cards
        player2: [{ v: 10, s: 'D' }]
      });

      const result = checkNoCardsWin(gameState, 'test-game', 'player1', mockMoveData);

      expect(result).toBe(false);
      expect(mockEndGame).not.toHaveBeenCalled();
    });

    it('should handle case where opponent is not found', () => {
      const gameState = createMockGameState({
        player1: [] // No cards, but no opponent
      });

      const result = checkNoCardsWin(gameState, 'test-game', 'player1', mockMoveData);

      expect(result).toBe(true);
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1',
        loser: undefined,
        reason: 'NO_CARDS',
        additionalData: mockMoveData
      });
    });
  });

  describe('checkCuttingCardWin', () => {
    const createMockGameState = (playerHands: Record<string, any[]>): GameState => ({
      gameId: 'test-game',
      players: Object.keys(playerHands).reduce((acc, playerId) => {
        acc[playerId] = {
          id: playerId,
          hand: playerHands[playerId]
        } as PlayerState;
        return acc;
      }, {} as Record<string, PlayerState>),
      userId: 'player1',
      currentTurn: 'player1',
      cuttingCard: { v: 7, s: Suit.Hearts },
      deck: [],
      ready: new Set(),
      playedCards: [],
      currentCard: null,
      chosenSuit: null,
      createdAt: new Date(),
      stake: { charge: 0, amount: 0, points: 0 },
      activePenaltyCount: 0,
      type: 'NORMAL',
      actions: [],
      status: 'PLAYING'
    });

    it('should always return true and call endGame with cutting card reason', () => {
      const gameState = createMockGameState({
        player1: [{ v: 7, s: 'H' }],
        player2: [{ v: 10, s: 'D' }]
      });

      const mockMoveData = { some: 'data' };
      const result = checkCuttingCardWin(gameState, 'test-game', mockMoveData);

      expect(result).toBe(true);
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1', // Lower card value
        loser: 'player2',
        reason: 'CUTTING_CARD',
        additionalData: {
          ...mockMoveData,
          cardTotals: {
            player1: 7,
            player2: 10
          }
        }
      });
    });

    it('should handle complex card totals in cutting card scenario', () => {
      const gameState = createMockGameState({
        player1: [{ v: 15, s: 'S' }], // Ace of Spades: 60
        player2: [{ v: 2, s: 'H' }, { v: 3, s: 'D' }] // 20 + 30 = 50
      });

      const mockMoveData = { test: 'data' };
      checkCuttingCardWin(gameState, 'test-game', mockMoveData);

      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player2', // Lower total (50 vs 60)
        loser: 'player1',
        reason: 'CUTTING_CARD',
        additionalData: {
          ...mockMoveData,
          cardTotals: {
            player1: 60,
            player2: 50
          }
        }
      });
    });
  });

  describe('checkGameEndConditions', () => {
    const createMockGameState = (playerHands: Record<string, any[]>): GameState => ({
      gameId: 'test-game',
      players: Object.keys(playerHands).reduce((acc, playerId) => {
        acc[playerId] = {
          id: playerId,
          hand: playerHands[playerId]
        } as PlayerState;
        return acc;
      }, {} as Record<string, PlayerState>),
      userId: 'player1',
      currentTurn: 'player1',
      cuttingCard: { v: 7, s: Suit.Hearts },
      deck: [],
      ready: new Set(),
      playedCards: [],
      currentCard: null,
      chosenSuit: null,
      createdAt: new Date(),
      stake: { charge: 0, amount: 0, points: 0 },
      activePenaltyCount: 0,
      type: 'NORMAL',
      actions: [],
      status: 'PLAYING'
    });

    const mockMoveData = { test: 'data' };

    it('should return true for no cards win condition', () => {
      const gameState = createMockGameState({
        player1: [], // No cards
        player2: [{ v: 7, s: 'H' }]
      });

      const result = checkGameEndConditions(
        gameState,
        'test-game',
        'player1',
        false, // No cutting card
        mockMoveData
      );

      expect(result).toBe(true);
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1',
        loser: 'player2',
        reason: 'NO_CARDS',
        additionalData: mockMoveData
      });
    });

    it('should return true for cutting card win condition', () => {
      const gameState = createMockGameState({
        player1: [{ v: 5, s: 'H' }],
        player2: [{ v: 10, s: 'D' }]
      });

      const result = checkGameEndConditions(
        gameState,
        'test-game',
        'player1',
        true, // Cutting card played
        mockMoveData
      );

      expect(result).toBe(true);
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1',
        loser: 'player2',
        reason: 'CUTTING_CARD',
        additionalData: {
          ...mockMoveData,
          cardTotals: {
            player1: 5,
            player2: 10
          }
        }
      });
    });

    it('should prioritize no cards win over cutting card win', () => {
      const gameState = createMockGameState({
        player1: [], // No cards
        player2: [{ v: 7, s: 'H' }]
      });

      const result = checkGameEndConditions(
        gameState,
        'test-game',
        'player1',
        true, // Cutting card played, but no cards takes priority
        mockMoveData
      );

      expect(result).toBe(true);
      // Should be called with NO_CARDS reason, not CUTTING_CARD
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1',
        loser: 'player2',
        reason: 'NO_CARDS',
        additionalData: mockMoveData
      });
    });

    it('should return false when no end conditions are met', () => {
      const gameState = createMockGameState({
        player1: [{ v: 5, s: 'H' }], // Has cards
        player2: [{ v: 10, s: 'D' }]
      });

      const result = checkGameEndConditions(
        gameState,
        'test-game',
        'player1',
        false, // No cutting card
        mockMoveData
      );

      expect(result).toBe(false);
      expect(mockEndGame).not.toHaveBeenCalled();
    });

    it('should handle multiple players correctly in no cards scenario', () => {
      const gameState = createMockGameState({
        player1: [], // No cards
        player2: [{ v: 7, s: 'H' }],
        player3: [{ v: 10, s: 'D' }] // Third player should be ignored
      });

      const result = checkGameEndConditions(
        gameState,
        'test-game',
        'player1',
        false,
        mockMoveData
      );

      expect(result).toBe(true);
      // Should still identify first opponent found
      expect(mockEndGame).toHaveBeenCalledWith({
        gameId: 'test-game',
        winner: 'player1',
        loser: expect.any(String), // Could be player2 or player3
        reason: 'NO_CARDS',
        additionalData: mockMoveData
      });
    });
  });
});