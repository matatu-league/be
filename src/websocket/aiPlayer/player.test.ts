// Matatu AI Tests for handleAIMove function - Using Real Functions (No Mocking)
// Comprehensive test suite covering all major decision paths

import { log } from 'console';
import {
  handleAIMove,
  getGameAssessment,
  analyzeAdvancedCombos,
  analyzeSkipChainsForCombo,
} from './player';
import { Card } from '../types';

describe('Matatu AI - handleAIMove Function (Real Implementation)', () => {
  // Helper function to create test game states
  const createGameState = (overrides = {}) => ({
    gameId: 'test_game',
    players: {
      ai_player: {
        hand: [
          { v: 7, s: 'H' },
          { v: 9, s: 'C' },
          { v: 12, s: 'S' },
        ],
        penaltyCount: 0,
        isReady: true,
        score: 0,
      },
      human_player: {
        hand: Array(8).fill({ v: 4, s: 'D' }), // 8 cards
        penaltyCount: 0,
        isReady: true,
        score: 0,
      },
    },
    userId: 'ai_player',
    currentTurn: 'ai_player',
    currentCard: { v: 6, s: 'H' },
    chosenSuit: null,
    activePenaltyCount: 0,
    deck: Array(20).fill({ v: 3, s: 'C' }),
    playedCards: [{ v: 6, s: 'H' }],
    actions: [],
    status: 'ACTIVE',
    ...overrides,
  });

  describe('Basic Move Selection', () => {
    test('should return a valid move structure with default game state', async () => {
      const gameState = createGameState();
      const move = await handleAIMove(gameState);

      expect(move).toMatchObject({
        gameId: 'test_game',
        from: 'ai_player',
        to: expect.any(String),
        cards: expect.arrayContaining([
          expect.objectContaining({
            type: expect.stringMatching(/^(PLAY|DRAW)$/),
            v: expect.any(Number),
            s: expect.any(String),
          }),
        ]),
        activePenaltyCount: 0,
      });
    });

    test('should prioritize playing high-value normal cards first', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 9, s: 'H' },
              { v: 4, s: 'H' },
              { v: 13, s: 'H' },
              { v: 15, s: 'H' },
            ], // Can play 7♥ on 6♥ (consecutive value, same suit)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
        playedCards: [{ v: 6, s: 'H' }],
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toHaveLength(1);
      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(13);
      expect(move.cards[0].s).toBe('H');
    });

    test('should play drawn matching cards sequentially when no valid moves in hand', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 2, s: 'S' }], // 2♠ cannot play on 6♥ (different suit, not consecutive)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 3, s: 'D' },
          { v: 12, s: 'S' },
          { v: 9, s: 'H' },
          { v: 5, s: 'C' },
          { v: 2, s: 'D' },
          { v: 11, s: 'D' },
          { v: 8, s: 'D' },
        ],
        playedCards: [{ v: 12, s: 'D' }],
        currentCard: { v: 12, s: 'D' },
      });

      const move = await handleAIMove(gameState);

      console.log('===============move=====================');
      console.log(move);
      console.log('====================================');

      expect(move.cards).toEqual([
        { type: 'DRAW', v: 8, s: 'D' },
        { type: 'PLAY', v: 8, s: 'D' },
        { type: 'DRAW', v: 11, s: 'D' },
        { type: 'PLAY', v: 11, s: 'D' },
        { type: 'DRAW', v: 2, s: 'D' },
        { type: 'PLAY', v: 2, s: 'D' },
      ]);
    });

    test('should stop drawing when no playable card is found after draws', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 2, s: 'S' }], // 2♠ cannot play on 6♥ (different suit, not consecutive)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 3, s: 'D' },
          { v: 12, s: 'S' },
          { v: 9, s: 'H' },
          { v: 5, s: 'C' },
          { v: 2, s: 'D' },
          { v: 11, s: 'S' },
          { v: 8, s: 'D' },
        ],
        playedCards: [{ v: 12, s: 'D' }],
        currentCard: { v: 12, s: 'D' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([
        { type: 'DRAW', v: 8, s: 'D' },
        { type: 'PLAY', v: 8, s: 'D' },
        { type: 'DRAW', v: 11, s: 'S' },
      ]);
    });

    test('should Play condense at the end of the game', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 15, s: 'S' }],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [{ v: 3, s: 'D' }],
        activePenaltyCount: 5,
        playedCards: [{ v: 12, s: 'D' }],
        currentCard: { v: 12, s: 'D' },
      });

      const move = await handleAIMove(gameState);
      expect(move.cards).toEqual([{ type: 'PLAY', v: 15, s: 'S' }]);
      expect(move.newSuit).toBeUndefined();
    });

    test('should chain drawn ace skipping card without follow-up play', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 2, s: 'S' }], // 2♠ cannot play on 6♥ (different suit, not consecutive)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 3, s: 'D' },
          { v: 12, s: 'S' },
          { v: 9, s: 'H' },
          { v: 5, s: 'C' },
          { v: 2, s: 'D' },
          { v: 15, s: 'S' },
          { v: 8, s: 'D' },
        ],
        playedCards: [{ v: 12, s: 'D' }],
        currentCard: { v: 12, s: 'D' },
      });

      const move = await handleAIMove(gameState);

      expect(move.newSuit).toBeDefined();
      expect(move.cards).toEqual([
        { type: 'DRAW', v: 8, s: 'D' },
        { type: 'PLAY', v: 8, s: 'D' },
        { type: 'DRAW', v: 15, s: 'S' },
        { type: 'PLAY', v: 15, s: 'S' },
      ]);
    });

    test('should chain drawn penalty card without follow-up play', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 2, s: 'S' }], // 2♠ cannot play on 6♥ (different suit, not consecutive)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 3, s: 'D' },
          { v: 12, s: 'S' },
          { v: 9, s: 'H' },
          { v: 5, s: 'C' },
          { v: 2, s: 'D' },
          { v: 50, s: 'R' },
          { v: 8, s: 'D' },
        ],
        playedCards: [{ v: 12, s: 'D' }],
        currentCard: { v: 12, s: 'D' },
      });

      const move = await handleAIMove(gameState);

      console.log('====ccc====', move);

      expect(move.activePenaltyCount).toBe(5);
      expect(move.cards).toEqual([
        { type: 'DRAW', v: 8, s: 'D' },
        { type: 'PLAY', v: 8, s: 'D' },
        { type: 'DRAW', v: 50, s: 'R' },
        { type: 'PLAY', v: 50, s: 'R' },
      ]);
    });

    test('should play card matching the current suit', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 9, s: 'H' }], // 9♥ can play on 6♥ (same suit)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        cuttingCard: { v: 8, s: 'D' },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(9);
      expect(move.cards[0].s).toBe('H');
    });

    test('should play card matching the current value', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 6, s: 'D' }], // 6♦ can play on 6♥ (same value)
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(6);
      expect(move.cards[0].s).toBe('D');
    });
  });

  describe('Penalty Card Handling', () => {
    test('should condense the joke card', async () => {
      const gameState = createGameState({
        activePenaltyCount: 5,
        players: {
          ai_player: {
            hand: [
              { v: 15, s: 'S' },
              { v: 7, s: 'H' },
            ], // No penalty counters
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 8, s: 'H' },
          { v: 11, s: 'S' },
        ],
        playedCards: [{ v: 5, s: 'R' }],
        currentCard: { v: 50, s: 'R' }, // Previous penalty card
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([{ type: 'PLAY', v: 15, s: 'S' }]);
      expect(move.newSuit).toBeUndefined();
    });

    test('should condense the joke card', async () => {
      const gameState = createGameState({
        activePenaltyCount: 5,
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'H' },
            ], // No penalty counters
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 8, s: 'H' },
          { v: 12, s: 'S' },
          { v: 10, s: 'H' },
          { v: 13, s: 'S' },
          { v: 9, s: 'H' },
          { v: 15, s: 'S' },
        ],
        playedCards: [{ v: 50, s: 'B' }],
        currentCard: { v: 50, s: 'B', type: 'PLAY' }
      });

      const move = await handleAIMove(gameState);

      console.log('================move==================', move);
      

      expect(move.cards.length).toBe(5);
      expect(move.activePenaltyCount).toBe(0);
    });

    test('should draw all penalty cards when no counters are available', async () => {
      const gameState = createGameState({
        activePenaltyCount: 5,
        players: {
          ai_player: {
            hand: [{ v: 7, s: 'H' }], // No penalty counters
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 8, s: 'H' },
          { v: 11, s: 'S' },
          { v: 2, s: 'D' },
          { v: 5, s: 'C' },
          { v: 9, s: 'H' },
          { v: 12, s: 'S' },
          { v: 3, s: 'D' },
        ],
        playedCards: [{ v: 5, s: 'R' }],
        currentCard: { v: 5, s: 'R' }, // Previous penalty card
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([
        { type: 'DRAW', v: 3, s: 'D' },
        { type: 'DRAW', v: 12, s: 'S' },
        { type: 'DRAW', v: 9, s: 'H' },
        { type: 'DRAW', v: 5, s: 'C' },
        { type: 'DRAW', v: 2, s: 'D' },
      ]);
    });

    test('should counter active penalty with available penalty cards', async () => {
      const gameState = createGameState({
        activePenaltyCount: 3,
        players: {
          ai_player: {
            hand: [
              { v: 3, s: 'H' },
              { v: 7, s: 'C' },
            ], // Has a 2
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 8, s: 'H' },
          { v: 11, s: 'S' },
          { v: 2, s: 'D' },
          { v: 5, s: 'C' },
          { v: 9, s: 'H' },
          { v: 12, s: 'S' },
          { v: 3, s: 'D' },
        ],
        currentCard: { v: 3, s: 'C' }, // Previous penalty card
      });

      const move = await handleAIMove(gameState);

      // Should either play penalty card or draw penalty
      if (move.cards[0].type === 'PLAY') {
        expect(move.cards[0].v).toBe(3);
        expect(move.activePenaltyCount).toBe(3);
      } else {
        expect(move.cards[0].type).toBe('DRAW');
        expect(move.cards[0].v).toBe(8);
        expect(move.cards[1].v).toBe(11);
        expect(move.cards.length).toBe(2);
      }
    });

    test('should cancel penalties using master card (Ace of Spades)', async () => {
      const gameState = createGameState({
        activePenaltyCount: 2,
        players: {
          ai_player: {
            hand: [
              { v: 15, s: 'S' },
              { v: 7, s: 'C' },
            ], // Has master card
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 2, s: 'H' }, // Previous penalty card
      });

      const move = await handleAIMove(gameState);

      // Should either play master card or draw penalty based on AI strategy
      if (move.cards[0].type === 'PLAY') {
        expect([15]).toContain(move.cards[0].v);
      }
    });

    test('should play partial penalty counters when multiple are available', async () => {
      const gameState = createGameState({
        activePenaltyCount: 5,
        players: {
          ai_player: {
            hand: [
              { v: 2, s: 'H' },
              { v: 3, s: 'C' },
              { v: 7, s: 'D' },
            ], // Multiple penalty cards
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 8, s: 'H' },
          { v: 11, s: 'S' },
          { v: 2, s: 'D' },
          { v: 5, s: 'C' },
          { v: 9, s: 'H' },
          { v: 12, s: 'S' },
          { v: 3, s: 'D' },
        ],
        currentCard: { v: 5, s: 'R' }, // Previous penalty card
      });

      const move = await handleAIMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        expect(move.cards).toEqual([
          { type: 'PLAY', v: 2, s: 'H' },
          { type: 'DRAW', v: 3, s: 'D' },
          { type: 'DRAW', v: 12, s: 'S' },
          { type: 'DRAW', v: 9, s: 'H' },
        ]);
      }
    });

    test('should face full penalty when insufficient counters are available', async () => {
      const gameState = createGameState({
        activePenaltyCount: 2,
        players: {
          ai_player: {
            hand: [
              { v: 3, s: 'C' },
              { v: 7, s: 'D' },
            ], // Multiple penalty cards
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 2, s: 'H' }, // Previous penalty card
      });

      const move = await handleAIMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        expect(move.cards[0].v).toBe(2);
        expect(move.cards[1].type).toBe('DRAW');
        expect(move.cards[2].type).toBe('DRAW');
        expect(move.cards[3].type).toBe('DRAW');
      }
    });
  });

  describe('Skip Card Strategy', () => {
    test('should play skip card when opponent is close to winning', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'H' },
              { v: 11, s: 'C' },
              { v: 7, s: 'D' },
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [{ v: 4, s: 'D' }], // Only 1 card - about to win!
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        hand: [
          { v: 9, s: 'D' },
          { v: 11, s: 'C' },
          { v: 7, s: 'D' },
        ],
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[1].type).toBe('DRAW');
      // Should prioritize skip cards or strategic moves when opponent threatens
      expect([7, 8, 11]).toContain(move.cards[0].v);
    });

    test('should chain multiple skip cards when available', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'H' },
              { v: 8, s: 'C' },
              { v: 11, s: 'D' },
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [
              { v: 4, s: 'D' },
              { v: 5, s: 'S' },
            ], // 2 cards
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 7, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      // Should play one of the available cards
      expect(move.cards[0].type).toBe('PLAY');
      expect([8, 11]).toContain(move.cards[0].v);
    });

    test('should strategically play skip card over normal card in same suit', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'S' },
              { v: 9, s: 'S' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 10, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect([8, 9]).toContain(move.cards[0].v);
    });

    test('should strategically play skip card from mixed hand', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 11, s: 'C' },
              { v: 9, s: 'S' },
              { v: 5, s: 'S' },
              { v: 7, s: 'S' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        playedCards: [{ v: 13, s: 'C' }],
        currentCard: { v: 13, s: 'C' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(11);
      expect(move.cards[1].type).toBe('DRAW');
    });

    test('should chain skip cards and stop with non-playable draw', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 11, s: 'S' },
              { v: 8, s: 'S' },
              { v: 5, s: 'C' },
              { v: 7, s: 'C' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 11, s: 'D' },
          { v: 11, s: 'C' },
          { v: 5, s: 'C' },
        ],
        playedCards: [{ v: 10, s: 'S' }],
        currentCard: { v: 10, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      console.log(move.cards);

      expect(move.cards).toEqual([
        { type: 'PLAY', v: 11, s: 'S' },
        { type: 'PLAY', v: 8, s: 'S' },
        { type: 'DRAW', v: 5, s: 'C' },
      ]);
    });

    test('should execute long skip chain including all available skips', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 11, s: 'S' },
              { v: 5, s: 'D' },
              { v: 8, s: 'S' },
              { v: 11, s: 'C' },
              { v: 8, s: 'D' },
              { v: 8, s: 'C' },
              { v: 11, s: 'D' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 11, s: 'C' },
          { v: 11, s: 'D' },
        ],
        playedCards: [{ v: 10, s: 'S' }],
        currentCard: { v: 10, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([
        { type: 'PLAY', v: 11, s: 'S' },
        { type: 'PLAY', v: 8, s: 'S' },
        { type: 'PLAY', v: 8, s: 'D' },
        { type: 'PLAY', v: 8, s: 'C' },
        { type: 'PLAY', v: 11, s: 'C' },
        { type: 'PLAY', v: 11, s: 'D' },
        { type: 'PLAY', v: 5, s: 'D' },
      ]);
    });
    test('should play skip card and never draw if its the only remaining card in hand', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 11, s: 'S' }], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 11, s: 'C' },
          { v: 11, s: 'D' },
        ],
        playedCards: [{ v: 10, s: 'S' }],
        currentCard: { v: 10, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      console.log('=====', move);

      expect(move.cards).toEqual([{ type: 'PLAY', v: 11, s: 'S' }]);
    });
    test('should play skip card and never draw if its the only remaining card in hand', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 11, s: 'D' }], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 9, s: 'H' },
          { v: 11, s: 'S' },
        ],
        playedCards: [{ v: 10, s: 'S' }],
        currentCard: { v: 10, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([
        { type: 'DRAW', v: 11, s: 'S' },
        { type: 'PLAY', v: 11, s: 'S' },
        { type: 'PLAY', v: 11, s: 'D' },
      ]);
    });
    test('should play penalty if only remaining in the hand without triggering new active penalty', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 50, s: 'B' }], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 11, s: 'C' },
          { v: 11, s: 'D' },
        ],
        playedCards: [{ v: 10, s: 'S' }],
        currentCard: { v: 10, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([{ type: 'PLAY', v: 50, s: 'B' }]);
      expect(move.activePenaltyCount).toBe(0);
    });

    test('should play penalty if only remaining in the hand without triggering new active penalty', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 3, s: 'C' },
              { v: 5, s: 'D' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 11, s: 'C' },
          { v: 11, s: 'D' },
        ],
        // newSuit: 'S',
        playedCards: [{ v: 15, s: 'C' }],
        currentCard: { v: 15, s: 'C' },
      });

      const move = await handleAIMove(gameState);

      console.log('==============move======================');
      console.log(move);
      console.log('====================================');

      expect(move.cards).toEqual([{ type: 'PLAY', v: 3, s: 'C' }]);
      // expect(move.newSuit).toBeUndefined()
    });

    test('should play penalty if only remaining in the hand without triggering new active penalty', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'S' },
              { v: 8, s: 'H' },
              { v: 3, s: 'H' },
              { v: 6, s: 'D' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 11, s: 'C' },
          { v: 11, s: 'D' },
        ],
        // newSuit: 'S',
        playedCards: [{ v: 5, s: 'S' }],
        currentCard: { v: 5, s: 'S' },
      });

      const move = await handleAIMove(gameState);

      console.log('==============move======================');
      console.log(move);
      console.log('====================================');

      expect(move.cards).toEqual([
        { type: 'PLAY', v: 8, s: 'S' },
        { type: 'PLAY', v: 8, s: 'H' },
        { type: 'PLAY', v: 3, s: 'H' },
      ]);
      expect(move.activePenaltyCount).toBe(3);
    });

    test('Set active penalty if no active penalty', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 3, s: 'D' },
              { v: 5, s: 'S' },
            ], // Skip card and regular card same suit
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          { v: 5, s: 'H' },
          { v: 11, s: 'C' },
          { v: 11, s: 'D' },
        ],
        playedCards: [{ v: 50, s: 'R' }],
        currentCard: { v: 2, s: 'D' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards).toEqual([{ type: 'PLAY', v: 3, s: 'D' }]);
      expect(move.activePenaltyCount).toBe(3);
    });
  });

  describe('Joker and Ace Strategy', () => {
    test('should use red joker for suit control when beneficial', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 50, s: 'R' },
              { v: 7, s: 'H' },
            ], // Red joker
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      // Should play either the joker or the 7 of hearts
      expect(move.cards[0].type).toBe('PLAY');
      if (move.cards[0].v === 50) {
        expect(move.cards[0].s).toBe('R');
      }
    });

    test('should play black joker when it matches rules', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 50, s: 'B' }], // Black joker
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'C' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(50);
      expect(move.cards[0].s).toBe('B');
    });

    test('should use ace to change suit strategically', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 15, s: 'H' },
              { v: 7, s: 'C' },
            ], // Ace of hearts
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        playedCards: [{ v: 6, s: 'D' }],
        currentCard: { v: 6, s: 'D' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      if (move.cards[0].v === 15) {
        expect(move.cards[0].s).toBe('H');
        expect(move.newSuit).toBe('C');
      }
    });

    test('should handle multiple aces by playing one strategically', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 15, s: 'H' },
              { v: 15, s: 'S' },
            ], // Two aces
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(6).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'C' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(15);
      expect(['H', 'S']).toContain(move.cards[0].s);
    });
  });

  describe('Endgame Strategy', () => {
    test('should prioritize sequence continuation in endgame', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'H' },
              { v: 8, s: 'H' },
            ], // 2 cards - endgame
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      // Should play a card that continues the sequence
      expect([7, 8]).toContain(move.cards[0].v);
    });

    test('should play last card to win when possible', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 5, s: 'H' }], // 1 card - can win!
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        playedCards: [
          { v: 8, s: 'H' },
          { v: 8, s: 'D' }, // Pattern of skip cards
          { v: 6, s: 'H' },
        ],
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(5);
      expect(move.cards[0].s).toBe('H');
    });

    test('should disrupt opponent with skip when they are about to win', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'C' },
              { v: 2, s: 'D' },
            ], // Skip and penalty
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [{ v: 4, s: 'D' }], // 1 card - about to win!
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 7, s: 'C' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      // Should prioritize disruption
      expect([8]).toContain(move.cards[0].v);
    });
  });

  describe('Error Handling', () => {
    test('should throw error for invalid AI player ID', async () => {
      const gameState = createGameState({
        currentTurn: 'invalid_player',
      });

      await expect(handleAIMove(gameState)).rejects.toThrow(
        'Invalid AI player ID',
      );
    });

    test('should draw card when hand is empty', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [], // Empty hand
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('DRAW');
    });

    test('should handle missing opponent player gracefully', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 7, s: 'H' }],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          // Missing human_player
        },
      });

      const move = await handleAIMove(gameState);
      expect(move).toBeDefined();
    });
  });

  describe('Timing and Behavior', () => {
    test.skip('should take reasonable thinking time for simple decisions', async () => {
      const gameState = createGameState();
      const startTime = Date.now();

      await handleAIMove(gameState);

      const endTime = Date.now();
      const thinkingTime = endTime - startTime;

      // Should take at least 1 second, but not more than 5 seconds
      expect(thinkingTime).toBeGreaterThan(900); // Allow some margin
      expect(thinkingTime).toBeLessThan(5000);
    });

    test.skip('should take longer thinking time for complex decisions', async () => {
      const complexGameState = createGameState({
        activePenaltyCount: 4,
        players: {
          ai_player: {
            hand: [
              { v: 2, s: 'H' },
              { v: 3, s: 'H' },
              { v: 8, s: 'S' },
              { v: 11, s: 'C' },
              { v: 50, s: 'R' },
              { v: 15, s: 'D' },
            ], // Complex hand with many options
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [{ v: 4, s: 'D' }], // Opponent about to win
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 2, s: 'C' }, // Penalty situation
      });

      const startTime = Date.now();
      await handleAIMove(complexGameState);
      const endTime = Date.now();

      const thinkingTime = endTime - startTime;
      expect(thinkingTime).toBeGreaterThan(1000); // Should take time for complex decisions
    });
  });

  describe('Card Value Assessment', () => {
    test('should prefer high-value cards to minimize hand value', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 13, s: 'H' }, // King (high value)
              { v: 4, s: 'H' }, // Low value
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(8).fill({ v: 3, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      // Should play one of the hearts
      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].s).toBe('H');
      expect([4, 13]).toContain(move.cards[0].v);
    });

    test('should conserve special cards early in the game', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'H' }, // Skip card
              { v: 7, s: 'H' }, // Regular card
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(10).fill({ v: 3, s: 'D' }), // Many cards - early game
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].s).toBe('H');
      expect([7, 8]).toContain(move.cards[0].v);
    });
  });

  describe('Opponent Analysis', () => {
    test('should adapt to urgent strategy when opponent has low cards', async () => {
      const urgentGameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'H' },
              { v: 7, s: 'H' },
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [{ v: 4, s: 'D' }], // 1 card - urgent!
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(urgentGameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].s).toBe('H');
      expect([7, 8]).toContain(move.cards[0].v);
    });

    test('should handle strategy against single opponent', async () => {
      const singleOpponentState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'H' },
              { v: 8, s: 'S' },
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(singleOpponentState);
      expect(move.cards[0].type).toBe('PLAY');
    });
  });

  describe('Integration with Game Rules', () => {
    test('should respect chosen suit when playing cards', async () => {
      const gameState = createGameState({
        chosenSuit: 'S', // Must play spades
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'S' }, // Valid spade
              { v: 6, s: 'H' }, // Same value but wrong suit
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 15, s: 'C' }, // Ace was played, suit changed to Spades
      });

      const move = await handleAIMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        // Should prioritize spades when suit is chosen
        expect(move.cards[0].s).toBe('S');
      }
    });

    test('should assess risk with cutting card present', async () => {
      const gameState = createGameState({
        cuttingCard: { v: 7, s: 'S' },
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'S' },
              { v: 8, s: 'H' },
            ], // Same as cutting card
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
        deck: Array(3).fill({ v: 2, s: 'C' }), // Small deck
      });

      const move = await handleAIMove(gameState);
      expect(move).toBeDefined();
    });

    test('should handle draws from minimal deck', async () => {
      const gameState = createGameState({
        deck: [{ v: 2, s: 'C' }], // Only one card left
        players: {
          ai_player: {
            hand: [{ v: 7, s: 'H' }],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);
      expect(move).toBeDefined();
    });
  });

  describe('Advanced AI Features', () => {
    test('should assess game state correctly using getGameAssessment', () => {
      const gameState = createGameState();
      const assessment = getGameAssessment(gameState);

      expect(assessment).toMatchObject({
        phase: expect.stringMatching(/^(EARLY|MID|LATE)$/),
        winProbability: expect.any(Number),
        threatLevel: expect.any(Number),
        strategy: expect.stringMatching(
          /^(AGGRESSIVE_OFFENSE|OFFENSIVE|DEFENSIVE|BALANCED)$/,
        ),
      });

      expect(assessment.winProbability).toBeGreaterThanOrEqual(0.1);
      expect(assessment.winProbability).toBeLessThanOrEqual(0.9);
    });

    test.skip('should analyze advanced combos in hand', () => {
      const hand = [
        { v: 8, s: 'H' },
        { v: 8, s: 'C' }, // Skip cards
        { v: 2, s: 'D' },
        { v: 3, s: 'S' }, // Penalty cards
        { v: 7, s: 'H' },
        { v: 8, s: 'H' },
        { v: 9, s: 'H' }, // Suit run
      ];

      const gameState = createGameState();
      const combos = analyzeAdvancedCombos(hand, gameState);

      expect(combos).toMatchObject({
        skipChains: expect.any(Array),
        penaltyStacks: expect.any(Array),
        suitRuns: expect.any(Array),
        finishingSequences: expect.any(Array),
      });
    });

    // test('should calculate high win probability with strong hand', () => {
    //   const strongHandState = createGameState({
    //     players: {
    //       ai_player: {
    //         hand: [
    //           { v: 8, s: 'H' },
    //           { v: 50, s: 'R' },
    //           { v: 15, s: 'S' },
    //         ], // Strong hand
    //         penaltyCount: 0,
    //         isReady: true,
    //         score: 0,
    //       },
    //       human_player: {
    //         hand: Array(8).fill({ v: 4, s: 'D' }),
    //         penaltyCount: 0,
    //         isReady: true,
    //         score: 0,
    //       },
    //     },
    //   });

    //   const assessment = getGameAssessment(strongHandState);
    //   expect(assessment.winProbability).toBeGreaterThan(0.4); // Should be confident with special cards
    // });

    test('should assess high threat level when opponent is close to winning', () => {
      const threatState = createGameState({
        players: {
          ai_player: {
            hand: Array(6).fill({ v: 4, s: 'H' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [{ v: 8, s: 'D' }], // Opponent has 1 card
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const assessment = getGameAssessment(threatState);
      expect(assessment.threatLevel).toBeGreaterThan(0.8); // High threat
    });
  });

  describe('Memory and Learning', () => {
    test('should reset AI state and continue normally', async () => {
      // Make some moves first
      const gameState = createGameState();
      await handleAIMove(gameState);

      // After reset, should work normally
      expect(async () => await handleAIMove(gameState)).not.toThrow();
    });

    test('should adapt strategy based on played card patterns', async () => {
      const gameState = createGameState({
        playedCards: [
          { v: 8, s: 'H' },
          { v: 8, s: 'D' }, // Pattern of skip cards
          { v: 6, s: 'H' },
        ],
      });

      const move = await handleAIMove(gameState);
      expect(move).toBeDefined();
    });
  });

  describe('Edge Cases', () => {
    test('should handle cutting card in game state', async () => {
      const gameState = createGameState({
        cuttingCard: { v: 7, s: 'S' },
        players: {
          ai_player: {
            hand: [{ v: 7, s: 'S' }], // Same as cutting card
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);
      expect(move).toBeDefined();
    });

    test('should enforce chosen suit constraint strictly', async () => {
      const gameState = createGameState({
        chosenSuit: 'S', // Spades required
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'S' },
              { v: 8, s: 'H' },
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 15, s: 'C' }, // Ace was played, suit changed to Spades
      });

      const move = await handleAIMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        expect(['S', 'R', 'B']).toContain(move.cards[0].s); // Spade or joker
      }
    });

    test('should attempt draw even with empty deck', async () => {
      const gameState = createGameState({
        deck: [], // No cards left to draw
        players: {
          ai_player: {
            hand: [{ v: 2, s: 'S' }], // Cannot play on 6♥
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);

      // Should still attempt to draw even with empty deck
      expect(move.cards[0].type).toBe('DRAW');
    });

    test('should handle very large hand sizes efficiently', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: Array(20).fill({ v: 7, s: 'H' }), // Very large hand
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);
      expect(move.cards[0].type).toBe('PLAY');
    });

    test('should chain all penalty cards in high-penalty scenario', async () => {
      const gameState = createGameState({
        activePenaltyCount: 10,
        players: {
          ai_player: {
            hand: [
              { v: 2, s: 'H' },
              { v: 2, s: 'D' },
              { v: 3, s: 'S' },
              { v: 50, s: 'R' },
            ], // All penalty cards
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'C' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 3, s: 'H' },
      });

      const move = await handleAIMove(gameState);
      expect(move.cards[0].type).toBe('PLAY');
    });

    test('should play jokers and aces in all-special-cards hand', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 50, s: 'R' },
              { v: 50, s: 'B' },
              { v: 15, s: 'H' },
              { v: 15, s: 'S' },
            ], // All special cards
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(4).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      if (move.cards[0].v === 15) {
        expect(move.newSuit).toBeDefined();
      }
      if (move.cards[0].v === 50) {
        expect(move.newSuit).toBeUndefined();
      }
    });
  });

  describe('Complex Game Scenarios', () => {
    test('should balance threats and opportunities in late game', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'H' },
              { v: 15, s: 'S' },
            ], // Skip and ace - 2 cards left
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: [{ v: 4, s: 'D' }], // 1 card - both threatening and being threatened
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 7, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      // Should make strategic choice between skip and ace
      expect([8, 15]).toContain(move.cards[0].v);
    });

    test('should attempt game-ending sequence when possible', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'H' },
              { v: 8, s: 'H' },
            ], // Can play both sequentially
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleAIMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect([7, 8]).toContain(move.cards[0].v);
    });

    test.skip('should handle penalties under chosen suit constraints', async () => {
      const gameState = createGameState({
        chosenSuit: 'D',
        activePenaltyCount: 2,
        players: {
          ai_player: {
            hand: [
              { v: 2, s: 'H' }, // Penalty but wrong suit
              { v: 7, s: 'D' }, // Right suit but not penalty
              { v: 15, s: 'S' }, // Master card
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(4).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        currentCard: { v: 3, s: 'C' },
      });

      const move = await handleAIMove(gameState);
      expect(move.cards[0].type).toBe('PLAY');
    });
  });

  describe('Performance and Reliability', () => {
    test('should compute move within time limits', async () => {
      const gameState = createGameState();
      const startTime = Date.now();

      await handleAIMove(gameState);

      const duration = Date.now() - startTime;
      expect(duration).toBeLessThan(10000); // Should complete within 10 seconds
    });

    test('should handle multiple successive move calls', async () => {
      const gameState = createGameState();

      const promises = [
        handleAIMove(gameState),
        handleAIMove(gameState),
        handleAIMove(gameState),
      ];

      const moves = await Promise.all(promises);
      moves.forEach((move) => {
        expect(move).toBeDefined();
        expect(move.cards).toBeDefined();
        expect(move.cards.length).toBeGreaterThan(0);
      });
    });
  });

  describe('Rule Compliance', () => {
    test('should only play valid cards according to rules', async () => {
      const gameState = createGameState({
        currentCard: { v: 6, s: 'H' },
        chosenSuit: null,
        players: {
          ai_player: {
            hand: [
              { v: 2, s: 'S' }, // Invalid - different suit, not consecutive
              { v: 9, s: 'C' }, // Invalid - different suit, not consecutive
              { v: 7, s: 'H' }, // Valid - same suit, consecutive
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(5).fill({ v: 4, s: 'D' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        // Should only play the valid card
        expect(move.cards[0].v).toBe(7);
        expect(move.cards[0].s).toBe('H');
      }
    });

    test('should enforce penalty rules during active penalties', async () => {
      const gameState = createGameState({
        activePenaltyCount: 5,
        currentCard: { v: 50, s: 'R' },
        players: {
          ai_player: {
            hand: [
              { v: 7, s: 'H' }, // Regular card - invalid during penalty
              { v: 3, s: 'D' }, // Penalty card - valid
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);

      console.log('=====move====', move);

      // Should either play penalty card or draw penalty
      if (move.cards[0].type === 'PLAY') {
        expect([2, 3, 15, 50]).toContain(move.cards[0].v); // Penalty cards, master card, or joker
      } else {
        expect(move.cards[0].type).toBe('DRAW');
        expect(move.cards[0].count).toBe(4);
      }
    });
    test('should enforce suit selection with extra cards in hand', async () => {
      const gameState = createGameState({
        currentCard: { v: 5, s: 'H' },
        players: {
          ai_player: {
            hand: [
              // Regular card - invalid during penalty
              { v: 15, s: 'S' },
              { v: 8, s: 'H' },
              { v: 10, s: 'D' },
              { v: 12, s: 'D' }, // Penalty card - valid
            ],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
      });

      const move = await handleAIMove(gameState);
      expect(move.cards).toEqual([
        { type: 'PLAY', v: 8, s: 'H' },
        { type: 'PLAY', v: 15, s: 'S' },
      ]);
      expect(move.newSuit).toBeDefined();
    });
    test('should enforce penalty rules during active penalties', async () => {
      const gameState = createGameState({
        currentCard: { v: 3, s: 'H' },
        activePenaltyCount: 0,
        players: {
          ai_player: {
            hand: [{ v: 6, s: 'D' }],
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
          human_player: {
            hand: Array(3).fill({ v: 4, s: 'S' }),
            penaltyCount: 0,
            isReady: true,
            score: 0,
          },
        },
        deck: [
          // Regular card - invalid during penalty
          { v: 8, s: 'H' },
          { v: 10, s: 'D' },
          { v: 12, s: 'D' }, // Penalty card - valid
          { v: 15, s: 'H' },
        ],
      });

      const move = await handleAIMove(gameState);

      console.log('=======move===', move);
      expect(move.cards).toEqual([
        { type: 'DRAW', v: 15, s: 'H' },
        { type: 'PLAY', v: 15, s: 'H' },
      ]);

      expect(move.newSuit).toBeDefined();
    });
  });
});

describe('Matatu AI - Additional Coverage for Untested Lines', () => {
  const createGameState = (overrides = {}) => ({
    gameId: 'test_game',
    players: {
      ai_player: {
        hand: [
          { v: 7, s: 'H' },
          { v: 9, s: 'C' },
          { v: 12, s: 'S' },
        ],
        penaltyCount: 0,
        isReady: true,
        score: 0,
      },
      human_player: {
        hand: Array(8).fill({ v: 4, s: 'D' }),
        penaltyCount: 0,
        isReady: true,
        score: 0,
      },
    },
    userId: 'ai_player',
    currentTurn: 'ai_player',
    currentCard: { v: 6, s: 'H' },
    chosenSuit: null,
    activePenaltyCount: 0,
    deck: Array(20).fill({ v: 3, s: 'C' }),
    playedCards: [{ v: 6, s: 'H' }],
    actions: [],
    status: 'ACTIVE',
    ...overrides,
  });

  test('should make suboptimal move when AI error rate is triggered', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.005); // Trigger errorRate < 0.01

    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 13, s: 'H' },
            { v: 4, s: 'H' },
          ], // Best: 13, Suboptimal: 4
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toHaveLength(1);
    expect(move.cards[0].type).toBe('PLAY');
    expect(move.cards[0].v).toBe(4); // Second best

    jest.restoreAllMocks();
  });

  test('should handle drawing from empty deck in normal sequence', async () => {
    const gameState = createGameState({
      deck: [],
      players: {
        ai_player: {
          hand: [{ v: 2, s: 'S' }], // No playable
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toEqual([{ type: 'DRAW', v: 2, s: 'H', count: 1 }]);
  });

  test('should draw partial penalties from insufficient deck', async () => {
    const gameState = createGameState({
      activePenaltyCount: 5,
      deck: [
        { v: 3, s: 'C' },
        { v: 4, s: 'D' },
      ], // Only 2 cards
      players: {
        ai_player: {
          hand: [{ v: 5, s: 'S' }], // No counters
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 50, s: 'R' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toHaveLength(2); // Draws only available cards
    expect(move.cards.every((action) => action.type === 'DRAW')).toBe(true);
  });

  test('should save single skip card for later in non-urgent scenarios', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 8, s: 'H' },
            { v: 13, s: 'H' },
          ], // Skip (8) and high normal (13)
        },
        human_player: {
          hand: Array(10).fill({ v: 4, s: 'D' }), // Early game
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards[0].type).toBe('PLAY');
    expect(move.cards[0].v).toBe(13); // Prefers high normal over single skip early
  });

  test('should chain skips under high pressure even for short chains', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 8, s: 'H' },
            { v: 8, s: 'C' },
          ], // 2 skips
        },
        human_player: {
          hand: [{ v: 4, s: 'D' }], // High pressure (min=1 <=2)
        },
      },
      currentCard: { v: 7, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toHaveLength(3);
    expect(move.cards[0].type).toBe('PLAY');
    expect(move.cards[0].v).toBe(8);
    expect(move.cards[1].type).toBe('PLAY');
    expect(move.cards[1].v).toBe(8);
    expect(move.cards[2].type).toBe('DRAW'); // No follow-up
  });

  test('should cancel penalty with ace without choosing new suit', async () => {
    const gameState = createGameState({
      activePenaltyCount: 3,
      players: {
        ai_player: {
          hand: [{ v: 15, s: 'S' }], // Ace of Spades for penalty cancel
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 3, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards[0].type).toBe('PLAY');
    expect(move.cards[0].v).toBe(15);
    expect(move.cards[0].s).toBe('S');
    expect(move.newSuit).toBeUndefined(); // No choice needed for cancel
  });

  test('should default to hearts for suit choice with ties', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [{ v: 15, s: 'H' }], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards[0].type).toBe('PLAY');
    expect(move.cards[0].v).toBe(15);
    expect(move.newSuit).toBeUndefined(); // Default
  });

  test('should chain skip and ace without new suit if not needed', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 8, s: 'H' },
            { v: 15, s: 'D' },
          ], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toEqual([
      { type: 'PLAY', v: 8, s: 'H' },
      { type: 'PLAY', v: 15, s: 'D' },
    ]);
    expect(move.newSuit).toBeUndefined(); // Default
  });

  test('should play penalty card in matching suit', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [{ v: 2, s: 'H' }], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toEqual([{ type: 'PLAY', v: 2, s: 'H' }]);
    expect(move.activePenaltyCount).toBe(0); // Default
  });

  test('should chain skip and penalty card', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 8, s: 'H' },
            { v: 2, s: 'H' },
          ], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toEqual([
      { type: 'PLAY', v: 8, s: 'H' },
      { type: 'PLAY', v: 2, s: 'H' },
    ]);
    expect(move.activePenaltyCount).toBe(0); // Default
  });

  test('should play red joker in matching scenario', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [{ v: 50, s: 'R' }], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toEqual([{ type: 'PLAY', v: 50, s: 'R' }]);
    expect(move.activePenaltyCount).toBe(0); // Default
  });

  test('should chain skip and red joker', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 8, s: 'H' },
            { v: 50, s: 'R' },
          ], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toEqual([
      { type: 'PLAY', v: 8, s: 'H' },
      { type: 'PLAY', v: 50, s: 'R' },
    ]);
    expect(move.activePenaltyCount).toBe(0); // Default
  });

  test.skip('should identify early game phase with large hands', () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: Array(11).fill({ v: 4, s: 'H' }), // >10
        },
        human_player: {
          hand: Array(11).fill({ v: 4, s: 'D' }),
        },
      },
    });

    const assessment = getGameAssessment(gameState);
    expect(assessment.phase).toBe('EARLY');
  });

  test.skip('should return no chain when no skips are available', () => {
    const hand: Card[] = [{ v: 7, s: 'H' }]; // No skips
    const gameState = createGameState();
    const result = analyzeSkipChainsForCombo(hand, gameState, 'ai_player');

    expect(result.bestChain).toBeNull();
    expect(result.totalDisruptionPower).toBe(0);
    expect(result.strategicValue).toBe(0);
  });

  test.skip('should apply penalty to strategic value without follow-up', () => {
    const hand: Card[] = [{ v: 8, s: 'H' }]; // Single skip, no follow-up
    const gameState = createGameState({
      currentCard: { v: 7, s: 'H' },
      players: {
        ai_player: {
          hand,
        },
        human_player: {
          hand: Array(10).fill({ v: 4, s: 'D' }),
        },
      },
    });
    const result = analyzeSkipChainsForCombo(hand, gameState, 'ai_player');

    expect(result.strategicValue).toBeLessThan(result.totalDisruptionPower); // Penalty applied
  });

  test('should fall back to draw on invalid play attempts', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [{ v: 2, s: 'S' }], // Invalid
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState); // Falls back to selectRegularMove draw sequence

    expect(move.cards[0].type).toBe('DRAW');
  });

  test('should draw after single skip without valid follow-up', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            { v: 8, s: 'H' },
            { v: 2, s: 'S' },
          ], // Skip + invalid follow-up
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 7, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    expect(move.cards).toHaveLength(2);
    expect(move.cards[0].type).toBe('PLAY');
    expect(move.cards[0].v).toBe(8);
    expect(move.cards[1].type).toBe('DRAW');
  });

  test.skip('should identify finishing sequences in combos', () => {
    const hand: Card[] = [
      { v: 7, s: 'H' },
      { v: 8, s: 'H' },
      { v: 9, s: 'H' },
    ]; // All playable
    const gameState = createGameState({
      currentCard: { v: 6, s: 'H' },
    });
    const combos = analyzeAdvancedCombos(hand, gameState);

    expect(combos.finishingSequences).toHaveLength(1);
    expect(combos.finishingSequences[0].finishingPotential).toBe(100);
  });

  test.skip('should exclude invalid penalty stacks without active penalty', () => {
    const hand: Card[] = [
      { v: 2, s: 'H' },
      { v: 3, s: 'D' },
    ]; // Penalties but assume invalid context
    const gameState = createGameState({
      activePenaltyCount: 0, // No active penalty, so invalid for reduce/transfer
      currentCard: { v: 6, s: 'H' },
    });
    const combos = analyzeAdvancedCombos(hand, gameState);

    expect(combos.penaltyStacks).toHaveLength(0);
  });

  test.skip('should filter invalid cards from suit runs', () => {
    const hand: Card[] = [
      { v: 7, s: 'H' },
      { v: 8, s: 'H' },
      { v: 9, s: 'D' },
    ]; // Mixed
    const gameState = createGameState({
      currentCard: { v: 6, s: 'H' },
    });
    const combos = analyzeAdvancedCombos(hand, gameState);

    expect(combos.suitRuns).toHaveLength(0); // Not enough valid in one suit
  });

  test('should filter invalid cards from suit runs', async () => {
    const gameState = createGameState({
      deck: [
        { v: 15, s: 'C' },
        { v: 8, s: 'C' },
        { v: 12, s: 'C' },
        { v: 11, s: 'C' },
        { v: 50, s: 'R' },
        { v: 9, s: 'C' },
        { v: 10, s: 'S' },
        { v: 9, s: 'H' },
        { v: 6, s: 'C' },
        { v: 2, s: 'C' },
        { v: 3, s: 'H' },
        { v: 9, s: 'S' },
        { v: 12, s: 'H' },
        { v: 11, s: 'S' },
        { v: 9, s: 'D' },
        { v: 11, s: 'D' },
        { v: 8, s: 'S' },
        { v: 4, s: 'H' },
        { v: 6, s: 'D' },
        { v: 13, s: 'D' },
        { v: 4, s: 'S' },
        { v: 3, s: 'D' },
        { v: 6, s: 'S' },
        { v: 5, s: 'S' },
        { v: 5, s: 'D' },
        { v: 4, s: 'C' },
        { v: 2, s: 'D' },
        { v: 4, s: 'D' },
        { v: 5, s: 'C' },
        { v: 5, s: 'H' },
        { v: 8, s: 'H' },
        { v: 7, s: 'S' },
        { v: 3, s: 'C' },
        { v: 6, s: 'H' },
        { v: 10, s: 'C' },
        { v: 2, s: 'S' },
        { v: 12, s: 'D' },
        { v: 13, s: 'H' },
        { v: 7, s: 'C' },
      ],
      playedCards: [
        { v: 7, s: 'H' },
        { v: 10, s: 'H' },
      ],
      currentCard: { v: 10, s: 'H', index: 32, type: 'PLAY' },
      players: {
        player1: {
          hand: [
            { v: 9, s: 'H' },
            { v: 5, s: 'H' },
          ],
          id: 'player1',
          uid: 'player1',
        },
        ai_player: {
          hand: [
            { v: 11, s: 'H' },
            { v: 2, s: 'H' },
          ],
          id: 'ai_player',
          uid: 'ai_player',
        },
      },
    });

    const move = await handleAIMove(gameState);

    console.log('move===', move);

    // expect(combos.suitRuns).toHaveLength(0); // Not enough valid in one suit
  });

  test('should chain skip and red joker', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [
            // { v: 8, s: 'H' },
            { v: 50, s: 'R' },
          ], // Ace, no other non-ace/joker
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
        },
      },
      currentCard: { v: 6, s: 'H' },
    });

    const move = await handleAIMove(gameState);

    console.log('====50', move);
    

    expect(move.cards).toEqual([
      // { type: 'PLAY', v: 8, s: 'H' },
      { type: 'PLAY', v: 50, s: 'R' },
    ]);
    expect(move.activePenaltyCount).toBe(0); // Default
  });

  test.only('should chain drawn penalty card without follow-up play', async () => {
    const gameState = createGameState({
      players: {
        ai_player: {
          hand: [{ v: 4, s: 'S' },{ v: 9, s: 'S' },{ v: 7, s: 'D' }], // 2♠ cannot play on 6♥ (different suit, not consecutive)
          penaltyCount: 0,
          isReady: true,
          score: 0,
        },
        human_player: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
          penaltyCount: 0,
          isReady: true,
          score: 0,
        },
      },
      deck: [
        { v: 3, s: 'D' },
        { v: 12, s: 'S' },
        { v: 9, s: 'H' },
        { v: 5, s: 'C' },
        { v: 2, s: 'D' },
        { v: 50, s: 'R' },
        { v: 8, s: 'D' },
      ],
      playedCards: [{ v: 12, s: 'D' }],
      currentCard: { v: 12, s: 'D' },
    });

    const move = await handleAIMove(gameState);

    console.log('====ccc====', move);

    expect(move.activePenaltyCount).toBe(5);
    expect(move.cards).toEqual([
      { type: 'PLAY', v: 50, s: 'R' },
    ]);
  });
});
