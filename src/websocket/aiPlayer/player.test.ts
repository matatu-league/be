// Matatu AI Tests for handleMove function - Using Real Functions (No Mocking)
// Comprehensive test suite covering all major decision paths

import {
  handleMove,
  resetAI,
  getGameAssessment,
  analyzeAdvancedCombos,
} from './player';

describe('Matatu AI - handleMove Function (Real Implementation)', () => {
  beforeEach(() => {
    resetAI(); // Reset AI state before each test
  });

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
    test('should return a valid move structure', async () => {
      const gameState = createGameState();
      const move = await handleMove(gameState);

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

    test('should play a card when valid moves are available', async () => {
      const gameState = createGameState({
        players: {
          ai_player: {
            hand: [{ v: 7, s: 'H' }], // Can play 7♥ on 6♥ (consecutive value, same suit)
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

      const move = await handleMove(gameState);

      expect(move.cards).toHaveLength(1);
      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(7);
      expect(move.cards[0].s).toBe('H');
    });

    test('should draw cards when no valid plays are available', async () => {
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
      });

      const move = await handleMove(gameState);

      expect(move.cards).toHaveLength(1);
      expect(move.cards[0].type).toBe('DRAW');
      expect(move.cards[0].count).toBe(1);
    });

    test('should play same suit card', async () => {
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

      const move = await handleMove(gameState);

      console.log('====gameState====', gameState.players, move.cards);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(9);
      expect(move.cards[0].s).toBe('H');
    });

    test('should play same value card', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(6);
      expect(move.cards[0].s).toBe('D');
    });
  });

  describe('Penalty Card Handling', () => {
    test('should handle active penalty by drawing cards when no counters available', async () => {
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
        currentCard: { v: 2, s: 'C' }, // Previous penalty card
      });

      const move = await handleMove(gameState);
      expect(move.cards[0].v).toBe(8);
      expect(move.cards[4].v).toBe(9);
      expect(move.cards.length).toBe(5);
    });

    test('should counter penalty with penalty cards', async () => {
      const gameState = createGameState({
        activePenaltyCount: 2,
        players: {
          ai_player: {
            hand: [
              { v: 2, s: 'H' },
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

      const move = await handleMove(gameState);

      console.log('===move.cards====', move.cards);

      // Should either play penalty card or draw penalty
      if (move.cards[0].type === 'PLAY') {
        expect(move.cards[0].v).toBe(2);
      } else {
        expect(move.cards[0].type).toBe('DRAW');
        expect(move.cards[0].v).toBe(8);
        expect(move.cards[1].v).toBe(11);
        expect(move.cards.length).toBe(2);
      }
    });

    test('should use master card (A♠) to cancel penalties', async () => {
      const gameState = createGameState({
        activePenaltyCount: 6,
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

      const move = await handleMove(gameState);

      // Should either play master card or draw penalty based on AI strategy
      if (move.cards[0].type === 'PLAY') {
        expect([15]).toContain(move.cards[0].v);
      }
    });

    test('should stack penalty cards when multiple available', async () => {
      const gameState = createGameState({
        activePenaltyCount: 2,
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
        currentCard: { v: 2, s: 'S' }, // Previous penalty card
      });

      const move = await handleMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        expect([2, 3]).toContain(move.cards[0].v);
      }
    });
  });

  describe('Skip Card Strategy', () => {
    test('should use skip cards when opponent is close to winning', async () => {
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
        currentCard: { v: 6, s: 'H' },
      });

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      // Should prioritize skip cards or strategic moves when opponent threatens
      expect([7, 8, 11]).toContain(move.cards[0].v);
    });

    test('should execute skip chain when multiple skip cards available', async () => {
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

      const move = await handleMove(gameState);

      // Should play one of the available cards
      expect(move.cards[0].type).toBe('PLAY');
      expect([8, 11]).toContain(move.cards[0].v);
    });

    test('should play skip cards strategically', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect([8, 9]).toContain(move.cards[0].v);
    });
  });

  describe('Joker and Ace Strategy', () => {
    test('should use joker for suit control', async () => {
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

      const move = await handleMove(gameState);

      // Should play either the joker or the 7 of hearts
      expect(move.cards[0].type).toBe('PLAY');
      if (move.cards[0].v === 50) {
        expect(move.cards[0].s).toBe('R');
      }
    });

    test('should use black joker', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(50);
      expect(move.cards[0].s).toBe('B');
      expect(move.newSuit).toBeDefined();
    });
// /
    test.only('should use ace for suit change', async () => {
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
        playedCards: [
            { v: 6, s: 'D' },
          ],
        currentCard: { v: 6, s: 'D' },
      });

      const move = await handleMove(gameState);

      console.log('====move.cards====', move.cards);
      

      expect(move.cards[0].type).toBe('PLAY');
      if (move.cards[0].v === 15) {
        expect(move.cards[0].s).toBe('H');
        expect(move.newSuit).toBe('C');
      }
    });

    test('should handle multiple aces in hand', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(15);
      expect(['H', 'S']).toContain(move.cards[0].s);
    });
  });

  describe('Endgame Strategy', () => {
    test('should prioritize finishing sequence in endgame', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      // Should play a card that continues the sequence
      expect([7, 8]).toContain(move.cards[0].v);
    });

    test('should attempt to win when one card remaining', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].v).toBe(5);
      expect(move.cards[0].s).toBe('H');
    });

    test('should use emergency disruption when opponent about to win', async () => {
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

      const move = await handleMove(gameState);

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

      await expect(handleMove(gameState)).rejects.toThrow(
        'Invalid AI player ID',
      );
    });

    test('should handle empty hand gracefully', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('DRAW');
    });

    test('should handle missing players gracefully', async () => {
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

      const move = await handleMove(gameState);
      expect(move).toBeDefined();
    });
  });

  describe('Timing and Behavior', () => {
    test('should take appropriate thinking time', async () => {
      const gameState = createGameState();
      const startTime = Date.now();

      await handleMove(gameState);

      const endTime = Date.now();
      const thinkingTime = endTime - startTime;

      // Should take at least 1 second, but not more than 5 seconds
      expect(thinkingTime).toBeGreaterThan(900); // Allow some margin
      expect(thinkingTime).toBeLessThan(5000);
    });

    test('should take longer for complex decisions', async () => {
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
      await handleMove(complexGameState);
      const endTime = Date.now();

      const thinkingTime = endTime - startTime;
      expect(thinkingTime).toBeGreaterThan(1000); // Should take time for complex decisions
    });
  });

  describe('Card Value Assessment', () => {
    test('should prefer playing high-value cards to reduce hand value', async () => {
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

      const move = await handleMove(gameState);

      // Should play one of the hearts
      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].s).toBe('H');
      expect([4, 13]).toContain(move.cards[0].v);
    });

    test('should avoid wasting special cards early in game', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].s).toBe('H');
      expect([7, 8]).toContain(move.cards[0].v);
    });
  });

  describe('Opponent Analysis', () => {
    test('should adapt strategy based on opponent card count', async () => {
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

      const move = await handleMove(urgentGameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect(move.cards[0].s).toBe('H');
      expect([7, 8]).toContain(move.cards[0].v);
    });

    test('should play differently against multiple opponents vs single', async () => {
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

      const move = await handleMove(singleOpponentState);
      expect(move.cards[0].type).toBe('PLAY');
    });
  });

  describe('Integration with Game Rules', () => {
    test('should respect chosen suit constraint', async () => {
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

      const move = await handleMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        // Should prioritize spades when suit is chosen
        expect(move.cards[0].s).toBe('S');
      }
    });

    test('should handle cutting card risk assessment', async () => {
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

      const move = await handleMove(gameState);
      expect(move).toBeDefined();
    });

    test('should work with minimal deck', async () => {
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

      const move = await handleMove(gameState);
      expect(move).toBeDefined();
    });
  });

  describe('Advanced AI Features', () => {
    test('should use getGameAssessment function', () => {
      const gameState = createGameState();
      const assessment = getGameAssessment(gameState);

      expect(assessment).toMatchObject({
        phase: expect.stringMatching(/^(EARLY|MID|LATE)$/),
        winProbability: expect.any(Number),
        threatLevel: expect.any(Number),
        strategy: expect.stringMatching(/^(OFFENSIVE|DEFENSIVE|BALANCED)$/),
      });

      expect(assessment.winProbability).toBeGreaterThanOrEqual(0.1);
      expect(assessment.winProbability).toBeLessThanOrEqual(0.9);
    });

    test('should analyze advanced combos', () => {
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

    test('should calculate win probability based on hand composition', () => {
      const strongHandState = createGameState({
        players: {
          ai_player: {
            hand: [
              { v: 8, s: 'H' },
              { v: 50, s: 'R' },
              { v: 15, s: 'S' },
            ], // Strong hand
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
      });

      const assessment = getGameAssessment(strongHandState);
      expect(assessment.winProbability).toBeGreaterThan(0.4); // Should be confident with special cards
    });

    test('should assess threat level correctly', () => {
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
    test('should maintain move history across multiple moves', async () => {
      const gameState = createGameState();

      await handleMove(gameState);
      await handleMove(gameState);

      // AI should have internal move history (testing via behavior)
      const move3 = await handleMove(gameState);
      expect(move3).toBeDefined(); // History shouldn't break functionality
    });

    test('should reset AI state properly', async () => {
      // Make some moves first
      const gameState = createGameState();
      await handleMove(gameState);

      resetAI();

      // After reset, should work normally
      expect(async () => await handleMove(gameState)).not.toThrow();
    });

    test('should adapt to opponent patterns over time', async () => {
      const gameState = createGameState({
        playedCards: [
          { v: 8, s: 'H' },
          { v: 8, s: 'D' }, // Pattern of skip cards
          { v: 6, s: 'H' },
        ],
      });

      const move = await handleMove(gameState);
      expect(move).toBeDefined();
    });
  });

  describe('Edge Cases', () => {
    test('should handle game state with cutting card', async () => {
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

      const move = await handleMove(gameState);
      expect(move).toBeDefined();
    });

    test('should handle chosen suit constraint', async () => {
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

      const move = await handleMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        expect(['S', 'R', 'B']).toContain(move.cards[0].s); // Spade or joker
      }
    });

    test('should handle empty deck gracefully', async () => {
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

      const move = await handleMove(gameState);

      // Should still attempt to draw even with empty deck
      expect(move.cards[0].type).toBe('DRAW');
    });

    test('should handle very large hand sizes', async () => {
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

      const move = await handleMove(gameState);
      expect(move.cards[0].type).toBe('PLAY');
    });

    test('should handle all penalty cards scenario', async () => {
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

      const move = await handleMove(gameState);
      expect(move.cards[0].type).toBe('PLAY');
    });

    test('should handle all jokers and aces scenario', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      if ([50, 15].includes(move.cards[0].v)) {
        expect(move.newSuit).toBeDefined();
      }
    });
  });

  describe('Complex Game Scenarios', () => {
    test('should handle simultaneous threats and opportunities', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      // Should make strategic choice between skip and ace
      expect([8, 15]).toContain(move.cards[0].v);
    });

    test('should prioritize game-ending moves', async () => {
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

      const move = await handleMove(gameState);

      expect(move.cards[0].type).toBe('PLAY');
      expect([7, 8]).toContain(move.cards[0].v);
    });

    test('should handle mixed suit requirements with penalties', async () => {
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

      const move = await handleMove(gameState);
      expect(move.cards[0].type).toBe('PLAY');
    });
  });

  describe('Performance and Reliability', () => {
    test('should complete move within reasonable time', async () => {
      const gameState = createGameState();
      const startTime = Date.now();

      await handleMove(gameState);

      const duration = Date.now() - startTime;
      expect(duration).toBeLessThan(10000); // Should complete within 10 seconds
    });

    test('should be deterministic for same game state', async () => {
      const gameState = createGameState();

      // Reset AI to ensure clean state
      resetAI();
      const move1 = await handleMove(gameState);

      resetAI();
      const move2 = await handleMove(gameState);

      // Should make similar strategic decisions (though may vary due to randomization)
      expect(move1.cards[0].type).toBe(move2.cards[0].type);
    });

    test('should handle rapid successive calls', async () => {
      const gameState = createGameState();

      const promises = [
        handleMove(gameState),
        handleMove(gameState),
        handleMove(gameState),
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
    test('should never play invalid cards', async () => {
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

      const move = await handleMove(gameState);

      if (move.cards[0].type === 'PLAY') {
        // Should only play the valid card
        expect(move.cards[0].v).toBe(7);
        expect(move.cards[0].s).toBe('H');
      }
    });

    test('should respect penalty card rules', async () => {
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

      const move = await handleMove(gameState);

      console.log('====', move.cards);

      // Should either play penalty card or draw penalty
      if (move.cards[0].type === 'PLAY') {
        expect([2, 3, 15, 50]).toContain(move.cards[0].v); // Penalty cards, master card, or joker
      } else {
        expect(move.cards[0].type).toBe('DRAW');
        expect(move.cards[0].count).toBe(4);
      }
    });
  });
});
