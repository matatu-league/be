// aiPlayer.test.js - Comprehensive tests for Enhanced Hard AI with Edge Cases
const {
  createAIPlayer,
  getNextPlayer,
  AIDifficulty,
  AI_CONFIGS,
} = require('./aiPlayer');
const { NextActionType } = require('../../../rules/rules');
const { makeAIMove } = require('.');

// Mock the rules module
jest.mock('../../../rules/rules', () => ({
  getNextAction: jest.fn(),
  NextActionType: {
    END_TURN: 'END_TURN',
    SKIP_TURN: 'SKIP_TURN',
    CHOOSE_SUIT: 'CHOOSE_SUIT',
    TRANSFER_PENALTY: 'TRANSFER_PENALTY',
    REDUCE_PENALTY: 'REDUCE_PENALTY',
  },
}));

const mockGetNextAction = jest.mocked(
  require('../../../rules/rules').getNextAction,
);

describe('Enhanced Hard AI Player', () => {
  let mockGameState;
  let aiPlayer;
  let humanPlayer;

  beforeEach(() => {
    jest.clearAllMocks();
    // Silence console logs during tests
    // jest.spyOn(console, 'log').mockImplementation(() => {});

    aiPlayer = createAIPlayer('ai_bot_1', 'Master AI');
    humanPlayer = {
      uid: 'human_1',
      username: 'Human Player',
      isAI: false,
      balance: 1000,
      lives: 3,
      ready: true,
    };

    mockGameState = {
      gameId: 'test-game',
      currentCard: { v: 7, s: 'H' }, // 7 of Hearts
      chosenSuit: undefined,
      activePenaltyCount: 0,
      reshuffleCount: 0,
      deck: [
        { v: 4, s: 'S' },
        { v: 6, s: 'D' },
        { v: 9, s: 'C' },
        { v: 10, s: 'H' },
        { v: 12, s: 'S' },
        { v: 13, s: 'D' },
        { v: 14, s: 'C' },
        { v: 15, s: 'H' },
        { v: 2, s: 'S' },
        { v: 3, s: 'D' }, // Adequate deck size
      ],
      players: {
        ai_bot_1: {
          ...aiPlayer,
          hand: [
            { v: 7, s: 'S' }, // Matching value
            { v: 5, s: 'H' }, // Matching suit
            { v: 8, s: 'D' }, // Skip card
            { v: 12, s: 'H' }, // High value card
            { v: 9, s: 'C' }, // Regular card
          ],
        },
        human_1: {
          ...humanPlayer,
          hand: [
            { v: 10, s: 'C' },
            { v: 11, s: 'D' },
            { v: 6, s: 'S' },
            { v: 4, s: 'H' },
            { v: 13, s: 'C' }, // 5 cards
          ],
        },
      },
    };

    // Default mock: cards are playable and end turn
    mockGetNextAction.mockReturnValue({
      valid: true,
      type: NextActionType.END_TURN,
      allowSuitChoice: false,
      nextPlayerPenaltyCount: 0,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('createAIPlayer', () => {
    it('should create an AI player with enhanced properties', () => {
      const ai = createAIPlayer('test_ai', 'Test Master Bot');

      expect(ai.uid).toBe('test_ai');
      expect(ai.username).toBe('Test Master Bot');
      expect(ai.isAI).toBe(true);
      expect(ai.balance).toBe(1000000);
      expect(ai.lives).toBe(999);
      expect(ai.ready).toBe(true);
    });

    it('should use default name if not provided', () => {
      const ai = createAIPlayer('test_ai');
      expect(ai.username).toBe('Master AI');
    });
  });

  describe('Game Phase Analysis', () => {
    it('should recognize EARLY game phase', async () => {
      mockGameState.players.ai_bot_1.hand = new Array(7).fill({ v: 5, s: 'H' });
      mockGameState.players.human_1.hand = new Array(7).fill({ v: 6, s: 'S' });

      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary?.gamePhase).toBe('EARLY');
    });

    it('should recognize ENDGAME phase', async () => {
      mockGameState.players.ai_bot_1.hand = [{ v: 7, s: 'S' }];
      mockGameState.players.human_1.hand = [
        { v: 10, s: 'C' },
        { v: 11, s: 'D' },
      ];

      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary?.gamePhase).toBe('ENDGAME');
    });
  });

  describe('Enhanced Strategic Priorities', () => {
    it('should prioritize finishing moves above all else', async () => {
      mockGameState.players.ai_bot_1.hand = [{ v: 7, s: 'S' }];

      mockGetNextAction.mockReturnValue({
        valid: true,
        type: NextActionType.END_TURN,
        allowSuitChoice: false,
        nextPlayerPenaltyCount: 0,
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0]).toEqual({
        type: 'PLAY',
        v: 7,
        s: 'S',
      });
      // expect(decision.decisionSummary?.chosenStrategy).toBe('SINGLE_PLAY');
    });

    it('should use emergency defense when opponent about to win', async () => {
      mockGameState.players.human_1.hand = [{ v: 10, s: 'C' }];
      mockGameState.players.ai_bot_1.hand = [
        { v: 15, s: 'S' }, // Master card for defense
        { v: 8, s: 'H' }, // Skip card for defense
        { v: 5, s: 'H' }, // Regular card
      ];

      const decision = await makeAIMove(mockGameState);

      expect([15, 8]).toContain(decision.cards[0].v);
      expect(decision.decisionSummary?.opponentThreat).toBe('CRITICAL');
    });

    it('should play normal high-value cards in early game', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 13, s: 'H' }, // High-value matching suit
        { v: 5, s: 'H' }, // Low-value matching suit
        { v: 15, s: 'S' }, // Master card
      ];

      const decision = await makeAIMove(mockGameState);
      expect(decision.cards[0].v).toBe(13);
    });
  });

  describe('Multiple Skip Card Handling', () => {
    it('should play all matching skip cards in a combo2', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'H' }, // Skip card
        { v: 8, s: 'S' }, // Matching skip card
        { v: 8, s: 'C' }, // Matching skip card
        { v: 5, s: 'H' }, // Follow-up card
      ];

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type:
            callCount <= 3 ? NextActionType.SKIP_TURN : NextActionType.END_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);

      console.log('==HHHHHH==', mockGameState, decision.cards);

      expect(decision.cards).toHaveLength(1); // 3 skips + 1 follow-up
      expect(decision.cards[0]).toEqual({ type: 'PLAY', v: 5, s: 'H' });
    });

    it('should play all matching skip cards in a combo 99', async () => {
      mockGameState.currentCard = { v: 10, s: 'S' };
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'H' },
        { v: 8, s: 'S' }, // Matching skip card
        { v: 8, s: 'C' }, // Matching skip card
        { v: 5, s: 'H' }, // Follow-up card
      ];

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type:
            callCount <= 3 ? NextActionType.SKIP_TURN : NextActionType.END_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);

      console.log('====VVVVX==', mockGameState, decision.cards);

      expect(decision.cards[3]).toEqual({ type: 'PLAY', v: 5, s: 'H' });
      expect(decision.decisionSummary?.skipComboUsed).toBe(true);
    });

    it('should draw after skip cards if no valid follow-up', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'H' }, // Skip card
        { v: 8, s: 'S' }, // Matching skip card
        { v: 10, s: 'C' }, // Non-matching card
      ];
      mockGameState.deck = [
        { v: 8, s: 'D' },
        { v: 10, s: 'D' },
      ]; // Drawable card

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        if (callCount <= 2) {
          return {
            valid: true,
            type: NextActionType.SKIP_TURN,
            allowSuitChoice: false,
            nextPlayerPenaltyCount: 0,
          };
        }
        return { valid: false };
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards).toHaveLength(6); // 2 skips + 1 draw
      expect(decision.cards[0]).toEqual({
        type: 'PLAY',
        v: 8,
        s: expect.any(String),
      });
      expect(decision.cards[1]).toEqual({
        type: 'PLAY',
        v: 8,
        s: expect.any(String),
      });
      expect(decision.cards[2]).toEqual({ type: 'DRAW', v: 8, s: 'D' });
      expect(decision.decisionSummary?.skipComboUsed).toBe(true);
      expect(decision.decisionSummary?.drawStrategy).toBe(
        'EXTENDED_SKIP_COMBO',
      );
    });

    it('should play high-value card alone in late stages to set up surprise finish', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 10, s: 'S' },
        { v: 5, s: 'S' },
        { v: 8, s: 'H' },
        { v: 8, s: 'S' },
        { v: 8, s: 'C' },
      ];
      mockGameState.deck = [
        { v: 8, s: 'D' },
        { v: 10, s: 'D' },
      ]; // Drawable cards

      // Simulate late game phase
      mockGameState.reshuffleCount = 1;
      mockGameState.deck.length = 2;

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return {
            valid: true,
            type: NextActionType.END_TURN,
            allowSuitChoice: false,
            nextPlayerPenaltyCount: 0,
          };
        }
        return {
          valid: true,
          type: NextActionType.SKIP_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards).toHaveLength(1); // Only play the high-value card
      expect(decision.cards).toEqual([{ type: 'PLAY', v: 10, s: 'S' }]);
    });

    it('should combine skip cards with master card for finishing', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'H' }, // Skip card
        { v: 15, s: 'S' }, // Master card
        { v: 8, s: 'S' }, // Matching skip card
      ];
      mockGameState.players.human_1.hand = [{ v: 10, s: 'C' }];

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        if (callCount <= 2) {
          return {
            valid: true,
            type: NextActionType.SKIP_TURN,
            allowSuitChoice: false,
            nextPlayerPenaltyCount: 0,
          };
        }
        return {
          valid: true,
          type: NextActionType.CHOOSE_SUIT,
          allowSuitChoice: true,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards).toHaveLength(3); // 2 skips + 1 master
      expect(decision.cards[0]).toEqual({
        type: 'PLAY',
        v: 8,
        s: expect.any(String),
      });
      expect(decision.cards[1]).toEqual({
        type: 'PLAY',
        v: 8,
        s: expect.any(String),
      });
      expect(decision.cards[2]).toEqual({ type: 'PLAY', v: 15, s: 'S' });
      expect(decision.decisionSummary?.finishingPotential).toBe('IMMEDIATE');
      expect(decision.decisionSummary?.skipComboUsed).toBe(true);
    });
  });

  describe('Game Ending Strategies', () => {
    it('should execute finishing move with single card', async () => {
      mockGameState.players.ai_bot_1.hand = [{ v: 7, s: 'S' }];

      mockGetNextAction.mockReturnValue({
        valid: true,
        type: NextActionType.END_TURN,
        allowSuitChoice: false,
        nextPlayerPenaltyCount: 0,
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0]).toEqual({ type: 'PLAY', v: 7, s: 'S' });
    });

    it('should use cutting card to finish in endgame', async () => {
      mockGameState.currentCard = { v: 10, s: 'S' };
      mockGameState.players.ai_bot_1.hand = [
        { v: 7, s: 'S' }, // Cutting card
        { v: 5, s: 'H' }, // Follow-up card
      ];
      mockGameState.players.human_1.hand = [{ v: 10, s: 'C' }];

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type:
            callCount === 1
              ? NextActionType.SKIP_TURN
              : NextActionType.END_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0]).toEqual({ type: 'PLAY', v: 7, s: 'S' });
    });

    it('should use penalty card to force opponent draw and win', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 2, s: 'H' }, // Penalty card
        { v: 5, s: 'H' }, // Follow-up
      ];
      mockGameState.players.human_1.hand = [{ v: 10, s: 'C' }];

      mockGetNextAction.mockImplementation((args) => {
        if (args.playedCard.v === 2) {
          return {
            valid: true,
            type: NextActionType.TRANSFER_PENALTY,
            allowSuitChoice: false,
            nextPlayerPenaltyCount: 5,
          };
        }
        return {
          valid: true,
          type: NextActionType.END_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);
      expect(decision.cards[0]).toEqual({ type: 'PLAY', v: 5, s: 'H' });
    });
  });

  describe('Edge Cases & Error Handling', () => {
    it('should handle empty deck gracefully', async () => {
      mockGameState.deck = [];
      mockGameState.activePenaltyCount = 3;

      mockGetNextAction.mockReturnValue({ valid: false });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards).toHaveLength(0); // Can't draw from empty deck
    });

    it('should handle first card of game', async () => {
      mockGameState.currentCard = null;
      mockGameState.players.ai_bot_1.hand = [{ v: 10, s: 'C' }];

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0]).toEqual({
        type: 'PLAY',
        v: 10,
        s: 'C',
      });
    });

    it('should handle all cards being unplayable', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 10, s: 'C' },
        { v: 11, s: 'D' },
      ];

      mockGetNextAction.mockReturnValue({ valid: false });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0]?.type).toBe('DRAW');
    });

    // it('should handle empty hand', async () => {
    //   mockGameState.players.ai_bot_1.hand = [];
    //   mockGameState.deck = [{ v: 5, s: 'H' }];

    //   mockGetNextAction.mockReturnValue({ valid: false });

    //   const decision = await makeAIMove(mockGameState);

    //   console.log('==================should handle empty hand==================', decision);

    //   // expect(decision.cards[0]?.type).toBe('DRAW');
    //   expect(decision.decisionSummary?.chosenStrategy).toBe('STRATEGIC_DRAW');
    // });

    it('should handle all skip cards with no follow-up or deck', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'H' },
        { v: 8, s: 'S' },
      ];
      mockGameState.deck = [];

      mockGetNextAction.mockReturnValue({
        valid: true,
        type: NextActionType.SKIP_TURN,
        allowSuitChoice: false,
        nextPlayerPenaltyCount: 0,
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards).toHaveLength(2); // Play both skips
      expect(decision.cards[0]).toEqual({
        type: 'PLAY',
        v: 8,
        s: expect.any(String),
      });
      expect(decision.cards[1]).toEqual({
        type: 'PLAY',
        v: 8,
        s: expect.any(String),
      });
      expect(decision.decisionSummary?.skipComboUsed).toBe(true);
    });
  });

  describe('Multi-Turn Simulation & Look-Ahead', () => {
    it('should simulate vulnerability after card plays', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 15, s: 'S' }, // Only control card
        { v: 13, s: 'H' }, // High-value card
        { v: 12, s: 'H' }, // High-value card
      ];

      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary?.lookAheadDepth).toBe(2);
      expect(decision.decisionSummary?.riskAssessment).toBeDefined();
    });

    it('should recognize two-turn win opportunities', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'H' }, // Skip card
        { v: 5, s: 'H' }, // Follow-up card
      ];

      mockGetNextAction
        .mockReturnValueOnce({
          valid: true,
          type: NextActionType.SKIP_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        })
        .mockReturnValueOnce({
          valid: true,
          type: NextActionType.END_TURN,
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        });

      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary?.finishingPotential).toBe('IMMEDIATE');
    });
  });

  describe('Penalty Forecasting & Avoidance', () => {
    it('should handle active penalties strategically', async () => {
      mockGameState.activePenaltyCount = 5;
      mockGameState.players.ai_bot_1.hand = [
        { v: 15, s: 'S' }, // Master card (cancels all)
        { v: 2, s: 'H' }, // Penalty card (transfers)
        { v: 7, s: 'S' }, // Regular card
      ];

      mockGetNextAction.mockImplementation((args) => {
        if (args.playedCard.v === 15 && args.playedCard.s === 'S') {
          return {
            valid: true,
            type: NextActionType.REDUCE_PENALTY,
            allowSuitChoice: false,
            nextPlayerPenaltyCount: 0,
          };
        }
        if (args.playedCard.v === 2) {
          return {
            valid: true,
            type: NextActionType.TRANSFER_PENALTY,
            allowSuitChoice: false,
            nextPlayerPenaltyCount: 5,
          };
        }
        return { valid: false };
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0]).toEqual({
        type: 'PLAY',
        v: 15,
        s: 'S',
      });
    });

    it('should consider strategic drawing', async () => {
      mockGameState.activePenaltyCount = 5;
      mockGameState.currentCard = { v: 50, s: 'R' };
      mockGameState.players.ai_bot_1.hand = [
        { v: 13, s: 'C' }, // High-value, no match
        { v: 2, s: 'H' },
        { v: 12, s: 'D' }, // High-value, no match
      ];
      mockGameState.deck = new Array(20).fill({ v: 5, s: 'H' }); // Good deck

      mockGetNextAction.mockReturnValue({ valid: false });

      const decision = await makeAIMove(mockGameState);
      console.log('===decision YYYZX ====', mockGameState, decision);

      expect(decision.decisionSummary?.chosenStrategy).toBe(
        'PARTIAL_PENALTY_DEFENSE',
      );
    });
  });

  describe('Cutting Strategy', () => {
    it('should execute cutting when advantageous', async () => {
      mockGameState.players.ai_bot_1.hand = [
        { v: 7, s: 'S' }, // Cutting card
        { v: 2, s: 'H' }, // Low value
        { v: 3, s: 'C' }, // Low value
      ];
      mockGameState.players.human_1.hand = new Array(6).fill({ v: 12, s: 'D' });

      mockGetNextAction.mockReturnValue({
        valid: true,
        type: NextActionType.END_TURN,
        allowSuitChoice: false,
        nextPlayerPenaltyCount: 0,
      });

      const decision = await makeAIMove(mockGameState);

      expect(decision.cards[0].v).toBeDefined();
    });
  });

  describe('Opponent Modeling', () => {
    it('should track opponent card count and adjust strategy', async () => {
      mockGameState.players.human_1.hand = new Array(10).fill({ v: 5, s: 'S' });

      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary?.opponentThreat).toBe('MEDIUM');
    });

    it('should detect high-threat opponents', async () => {
      mockGameState.players.human_1.hand = [{ v: 10, s: 'C' }];

      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary?.opponentThreat).toBe('CRITICAL');
    });
  });

  describe('Decision Summary & Learning', () => {
    it('should provide comprehensive decision summaries', async () => {
      const decision = await makeAIMove(mockGameState);

      expect(decision.decisionSummary).toBeDefined();
      expect(decision.decisionSummary?.gamePhase).toBeDefined();
      expect(decision.decisionSummary?.opponentThreat).toBeDefined();
      expect(decision.decisionSummary?.chosenStrategy).toBeDefined();
      expect(decision.decisionSummary?.alternativesConsidered).toBeGreaterThan(
        0,
      );
      expect(decision.decisionSummary?.lookAheadDepth).toBe(2);
      expect(decision.decisionSummary?.riskAssessment).toBeDefined();
      expect(decision.decisionSummary?.finishingPotential).toBeDefined();
    });
  });

  describe('Performance & Optimization', () => {
    it('should handle large hands efficiently', async () => {
      mockGameState.players.ai_bot_1.hand = new Array(15)
        .fill(0)
        .map((_, i) => ({
          v: (i % 13) + 2,
          s: ['H', 'D', 'S', 'C'][i % 4],
        }));

      const startTime = Date.now();
      const decision = await makeAIMove(mockGameState);
      const endTime = Date.now();

      expect(endTime - startTime).toBeLessThan(1000); // Should complete quickly
      expect(decision.cards).toBeDefined();
    });
  });

  describe('Integration Tests', () => {
    it('should make consistent strategic decisions across multiple games', async () => {
      const decisions = [];

      for (let i = 0; i < 5; i++) {
        const decision = await makeAIMove(mockGameState);
        decisions.push(decision);

        if (decision.cards[0]?.type === 'PLAY') {
          mockGameState.currentCard = {
            v: decision.cards[0].v,
            s: decision.cards[0].s,
          };
        }
      }

      decisions.forEach((decision) => {
        expect(decision.cards).toBeDefined();
        expect(decision.decisionSummary).toBeDefined();
      });
    });

    it('should adapt strategy based on game state changes', async () => {
      let decision1 = await makeAIMove(mockGameState);
      const strategy1 = decision1.decisionSummary?.chosenStrategy;

      mockGameState.players.ai_bot_1.hand = [
        { v: 7, s: 'S' },
        { v: 8, s: 'H' },
      ];
      mockGameState.players.human_1.hand = [{ v: 10, s: 'C' }];

      let decision2 = await makeAIMove(mockGameState);
      const strategy2 = decision2.decisionSummary?.chosenStrategy;

      expect(strategy1).toBeDefined();
      expect(strategy2).toBeDefined();
    });
  });

  describe('Integration Tests', () => {
    it('should make consistent strategic decisions across multiple games', async () => {
      const decisions = [];

      for (let i = 0; i < 5; i++) {
        const decision = await makeAIMove(mockGameState);
        decisions.push(decision);

        if (decision.cards[0]?.type === 'PLAY') {
          mockGameState.currentCard = {
            v: decision.cards[0].v,
            s: decision.cards[0].s,
          };
        }
      }

      decisions.forEach((decision) => {
        expect(decision.cards).toBeDefined();
        expect(decision.decisionSummary).toBeDefined();
      });
    });

    it('should chain skip cards from hand and deck, then end with a valid non-skip card', async () => {
      mockGameState.currentCard = { v: 10, s: 'S' };

      // AI has 2 skip cards and one non-skip in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'S' },
        { v: 11, s: 'D' },
        { v: 5, s: 'H' }, // Follow-up normal card
      ];

      // The deck will provide more skip cards before AI reaches the non-skip
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Draw skip
        { v: 11, s: 'C' }, // Draw another skip
        { v: 4, s: 'H' }, // Could be played to end if allowed
      ];

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type:
            callCount <= 4 ? NextActionType.SKIP_TURN : NextActionType.END_TURN, // Only allow turn to end after skip chain + normal
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);

      // Should play 4 skip cards (2 from hand, 2 from draw) then end with 1 non-skip card

      expect(decision.cards).toHaveLength(6);
      expect(decision.cards).toEqual([
        { s: 'S', type: 'PLAY', v: 8 },
        { s: 'C', type: 'DRAW', v: 8 },
        { s: 'C', type: 'PLAY', v: 8 },
        { s: 'C', type: 'DRAW', v: 11 },
        { s: 'C', type: 'PLAY', v: 11 },
        { s: 'H', type: 'DRAW', v: 4 },
      ]);
    });

    it('should chain skip cards from hand and deck, then end with a valid non-skip card 99', async () => {
      mockGameState.currentCard = { v: 10, s: 'S' };

      // AI has 2 skip cards and one non-skip in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'S' },
        { v: 11, s: 'D' },
        { v: 5, s: 'C' }, // Follow-up normal card
      ];

      // The deck will provide more skip cards before AI reaches the non-skip
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Draw skip
        { v: 11, s: 'C' }, // Draw another skip
        { v: 4, s: 'H' }, // Could be played to end if allowed
      ];

      

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;

        // if (callCount <= 4) {
        //   console.log('===XXXXS===', NextActionType);
        // }

        return {
          valid: true,
          type:
            callCount <= 4 ? NextActionType.SKIP_TURN : NextActionType.END_TURN, // Only allow turn to end after skip chain + normal
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);
console.log('====================================');
console.log('Decision Cardsaaaaaa:', decision);
console.log('====================================');

      // Should play 4 skip cards (2 from hand, 2 from draw) then end with 1 non-skip card
      expect(decision.cards).toEqual([
        { s: 'S', type: 'PLAY', v: 8 },
        { s: 'H', type: 'DRAW', v: 4 },
      ]);
    });

    it('should test possibilities', async () => {
      mockGameState.currentCard = { v: 10, s: 'H' };

      // AI has 2 skip cards and one non-skip in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 3, s: 'S' },
        { v: 8, s: 'S' },
        { v: 11, s: 'H' },
        { v: 8, s: 'H' }, // Follow-up normal card
      ];

      // The deck will provide more skip cards before AI reaches the non-skip
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Draw skip
        { v: 11, s: 'C' }, // Draw another skip
        { v: 4, s: 'H' }, // Could be played to end if allowed
      ];

      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type:
            callCount <= 4 ? NextActionType.SKIP_TURN : NextActionType.END_TURN, // Only allow turn to end after skip chain + normal
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });

      const decision = await makeAIMove(mockGameState);


      console.log('Decision Cards:===X', decision.cards);


    
      // Should play 4 skip cards (2 from hand, 2 from draw) then end with 1 non-skip card
      expect(decision.cards).toHaveLength(4);
      expect(decision.cards).toEqual([
        { v: 11,type: 'PLAY', s: 'H' },
        { v: 8,type: 'PLAY', s: 'H' },
        { v: 8,type: 'PLAY', s: 'S' },
        { v: 3,type: 'PLAY', s: 'S' },
      ]);
      expect(decision.decisionSummary?.skipComboUsed).toBe(true);
    });

    it('should test ending with skipping cards', async () => {
      mockGameState.currentCard = { v: 10, s: 'H' };
    
      // AI has 2 skip cards in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 8, s: 'S' },
        { v: 8, s: 'H' },
      ];
    
      // The deck provides additional cards, but AI should not draw
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Skip card (should not be drawn)
        { v: 11, s: 'C' }, // Skip card (should not be drawn)
        { v: 4, s: 'H' }, // Non-skip card (optional if needed to end)
      ];
    
      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type: callCount <= 2 ? NextActionType.SKIP_TURN : NextActionType.END_TURN, // End after 2 skip cards
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });
    
      const decision = await makeAIMove(mockGameState);
    
      // Should play 2 skip cards from hand and stop
      expect(decision.cards).toHaveLength(2);
      expect(decision.cards).toEqual([
        { type: 'PLAY', v: 8, s: 'H' },
        { type: 'PLAY', v: 8, s: 'S' },
      ]);
      expect(decision.decisionSummary?.skipComboUsed).toBe(true);
      expect(mockGameState.deck).toHaveLength(3); // Deck should not be modified
    });

    it('should game ending with ACE', async () => {
      mockGameState.currentCard = { v: 10, s: 'H' };
    
      // AI has 2 skip cards in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 15, s: 'H' },
      ];
    
      // The deck provides additional cards, but AI should not draw
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Skip card (should not be drawn)
        { v: 11, s: 'C' }, // Skip card (should not be drawn)
        { v: 4, s: 'H' }, // Non-skip card (optional if needed to end)
      ];
    
      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type: callCount <= 2 ? NextActionType.SKIP_TURN : NextActionType.END_TURN, // End after 2 skip cards
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });
    
      const decision = await makeAIMove(mockGameState);

      // Should play 2 skip cards from hand and stop
      expect(decision.cards).toHaveLength(1);
      expect(decision.cards).toEqual([
        { type: 'PLAY', v: 15, s: 'H' }
      ]);
      expect(decision.newSuit).toBeUndefined();
    });

    it('should game ending with Penalty Card', async () => {
      mockGameState.currentCard = { v: 10, s: 'H' };
    
      // AI has 2 skip cards in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 2, s: 'H' },
      ];
    
      // The deck provides additional cards, but AI should not draw
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Skip card (should not be drawn)
        { v: 11, s: 'C' }, // Skip card (should not be drawn)
        { v: 4, s: 'H' }, // Non-skip card (optional if needed to end)
      ];
    
      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type: callCount <= 2 ? NextActionType.SKIP_TURN : NextActionType.END_TURN, // End after 2 skip cards
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });
    
      const decision = await makeAIMove(mockGameState);

      // Should play 2 skip cards from hand and stop
      expect(decision.cards).toHaveLength(1);
      expect(decision.cards).toEqual([
        { type: 'PLAY', v: 2, s: 'H' }
      ]);
    });

    it('should test game drawing', async () => {
      mockGameState.currentCard = { v: 10, s: 'H' };
    
      // AI has 2 skip cards in hand
      mockGameState.players.ai_bot_1.hand = [
        { v: 2, s: 'D' },
      ];
    
      // The deck provides additional cards, but AI should not draw
      mockGameState.deck = [
        { v: 8, s: 'C' }, // Skip card (should not be drawn)
        { v: 11, s: 'C' }, // Skip card (should not be drawn)
        { v: 4, s: 'H' }, // Non-skip card (optional if needed to end)
      ];
    
      let callCount = 0;
      mockGetNextAction.mockImplementation(() => {
        callCount++;
        return {
          valid: true,
          type: NextActionType.END_TURN, // End after 2 skip cards
          allowSuitChoice: false,
          nextPlayerPenaltyCount: 0,
        };
      });
    
      const decision = await makeAIMove(mockGameState);

     
      console.log('===decision AAAAAAA===', mockGameState, decision); 

      // Should play 2 skip cards from hand and stop
      // expect(decision.cards).toHaveLength(1);
      expect(decision.cards).toEqual([
        { type: 'DRAW', v: 4, s: 'H' },
        { type: 'PLAY', v: 4, s: 'H' }
      ]);
    });
  });
});

