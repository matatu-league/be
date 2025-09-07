import { handleMove } from '.';
import { manageAIMove } from '../../aiPlayer';
import { gameStates, clients } from '../../state';
import { GameState } from '../../types';
import { startTimeout } from '../../wsUtil';
import { WebSocketMessageType } from '../../../types/messageTypes';

// Mock all external dependencies
// jest.mock('../../../utils/pushNotifications', () => ({
//   sendPushNotification: jest.fn(),
// }));

// sendPushNotification

jest.mock('../../wsUtil', () => ({
  startTimeout: jest.fn(),
}));

jest.mock('../../aiPlayer', () => ({
  manageAIMove: jest.fn(),
}));

// Mock the separated modules
jest.mock('./reshuffle', () => ({
  drawCards: jest.fn(),
  validateDeckState: jest.fn(),
}));

jest.mock('./validation', () => ({
  validateMove: jest.fn(),
}));

jest.mock('./gameEndValidations', () => ({
  checkGameEndConditions: jest.fn(),
}));

jest.mock('../../../rules/rules', () => ({
  getNextAction: jest.fn(),
}));

describe('handleMove', () => {
  let gameId: string;
  let initialGameState: GameState;
  let mockWs: any;
  let mockClient: any;

  beforeEach(() => {
    gameId = 'test-game-1';

    // Create mock WebSocket
    mockWs = {
      send: jest.fn(),
      readyState: 1, // WebSocket.OPEN
    };

    // Create mock client
    mockClient = {
      ws: mockWs,
      uid: 'player1',
    };

    // Set up initial game state
    initialGameState = {
      id: gameId,
      deck: [
        { v: 2, s: 'H' },
        { v: 5, s: 'S' },
        { v: 7, s: 'C' },
        { v: 9, s: 'D' },
      ],
      playedCards: [{ v: 10, s: 'H' }],
      players: {
        player1: {
          hand: [{ v: 3, s: 'D' }],
          id: 'player1',
          uid: 'player1',
        },
        ai_bot: {
          hand: [{ v: 4, s: 'S' }],
          id: 'ai_bot',
          uid: 'ai_bot',
        },
      },
      currentTurn: 'player1',
      status: 'PLAYING',
      currentCard: { v: 10, s: 'H' },
      chosenSuit: null,
      activePenaltyCount: 0,
      actions: [],
      cuttingCard: { v: 7, s: 'S' },
      turnExpiresAt: Date.now() + 30000,
      waitTimeout: null,
      moveTimeout: null,
    };

    // Set up game state and clients
    gameStates.set(gameId, initialGameState);
    clients.set('player1', mockClient);

    // Reset all mocks
    jest.clearAllMocks();

    // Set up default mock returns
    const { validateMove } = require('./validation');
    const { drawCards, validateDeckState } = require('./reshuffle');
    const { checkGameEndConditions } = require('./gameEndValidations');
    const { getNextAction } = require('../../../rules/rules');

    validateMove.mockReturnValue({ isValid: true });
    validateDeckState.mockReturnValue({ isValid: true });
    checkGameEndConditions.mockReturnValue(false);
    getNextAction.mockReturnValue({
      allowSuitChoice: false,
      // other properties as needed
    });
    drawCards.mockReturnValue({ success: true });
  });

  afterEach(() => {
    // Clean up
    gameStates.clear();
    clients.clear();
  });

  describe('Draw Actions', () => {
    it('should handle player draw action successfully', async () => {
      const { drawCards } = require('./reshuffle');
      drawCards.mockReturnValue({ success: true });

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 2, s: 'H', type: 'DRAW' }],
        },
      });

      const gameState = gameStates.get(gameId)!;

      // Verify drawCards was called with correct parameters
      expect(drawCards).toHaveBeenCalledWith(gameState, 'player1', [
        { v: 2, s: 'H', type: 'DRAW' },
      ]);

      // Verify game state updates
      expect(gameState.currentTurn).toBe('ai_bot');
      expect(gameState.actions).toEqual([{ v: 2, s: 'H', type: 'DRAW' }]);
      expect(startTimeout).toHaveBeenCalledWith(gameId);
    });

    it('should handle draw failure', async () => {
      const { drawCards } = require('./reshuffle');
      drawCards.mockReturnValue({ success: false });

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 2, s: 'H', type: 'DRAW' }],
        },
      });

      expect(mockWs.send).toHaveBeenCalledWith(
        JSON.stringify({
          type: 'ERROR',
          message: 'Not enough cards in deck to draw',
        }),
      );
    });
  });

  describe('Play Actions', () => {
    // it('should handle single card play', async () => {
    //   const gameState = gameStates.get(gameId)!;
    //   gameState.players.player1.hand = [{ v: 3, s: 'D' }];

    //   await handleMove({
    //     ws: mockWs,
    //     data: {
    //       gameId,
    //       from: 'player1',
    //       to: 'ai_bot',
    //       cards: [{ v: 3, s: 'D', type: 'PLAY' }],
    //     },
    //   });

    //   // Verify card was removed from hand
    //   expect(gameState.players.player1.hand).toHaveLength(0);

    //   // Verify card was added to played cards
    //   expect(gameState.playedCards).toContainEqual({
    //     v: 3,
    //     type: 'PLAY',
    //     s: 'D',
    //   });

    //   // Verify current card was updated
    //   expect(gameState.currentCard).toEqual({ v: 3, type: 'PLAY', s: 'D' });

    //   // Verify turn was passed
    //   expect(gameState.currentTurn).toBe('ai_bot');
    // });

    it('should handle multiple card play', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.players.player1.hand = [
        { v: 3, s: 'D' },
        { v: 3, s: 'H' },
        { v: 3, s: 'S' },
      ];

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [
            { v: 3, s: 'D', type: 'PLAY' },
            { v: 3, s: 'H', type: 'PLAY' },
            { v: 3, s: 'S', type: 'PLAY' },
          ],
        },
      });

      expect(gameState.players.player1.hand).toHaveLength(0);
      expect(gameState.playedCards).toHaveLength(4); // original + 3 new
      expect(gameState.currentCard).toEqual({ v: 3, type: 'PLAY', s: 'S' }); // last played
    });

    it('should handle suit selection with joker/ace', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.players.player1.hand = [{ v: 15, s: 'S' }];

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 15, s: 'S', type: 'PLAY' }],
          newSuit: 'H',
        },
      });

      expect(gameState.chosenSuit).toBe('H');
      expect(gameState.currentCard).toEqual({ v: 15, type: 'PLAY', s: 'S' });
    });
  });

  describe('Cutting Card Logic', () => {
    it('should detect cutting card (7 of same suit as cutting card)', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.cuttingCard = { v: 7, s: 'S' };
      gameState.players.player1.hand = [{ v: 7, s: 'S' }];

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 7, s: 'S', type: 'PLAY' }],
        },
      });

      // The cutting card logic should be tested through checkGameEndConditions
      const { checkGameEndConditions } = require('./gameEndValidations');
      expect(checkGameEndConditions).toHaveBeenCalledWith(
        gameState,
        gameId,
        'player1',
        true, // cuttingCardPlayed should be true
        expect.any(Object),
      );
    });

    it('should detect cutting card (black 7 combinations)', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.cuttingCard = { v: 7, s: 'B' }; // Black cutting card
      gameState.players.player1.hand = [{ v: 7, s: 'S' }]; // Spades (black)

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 7, s: 'S', type: 'PLAY' }],
        },
      });

      const { checkGameEndConditions } = require('./gameEndValidations');
      expect(checkGameEndConditions).toHaveBeenCalledWith(
        gameState,
        gameId,
        'player1',
        true, // Should detect as cutting card
        expect.any(Object),
      );
    });
  });

  describe('Human + AI Draw Flow Integration', () => {
    let mockAIWs: any;
    let mockAIClient: any;

    beforeEach(() => {
      // Set up AI WebSocket and client
      mockAIWs = {
        send: jest.fn(),
        readyState: 1,
      };

      mockAIClient = {
        ws: mockAIWs,
        uid: 'ai_bot',
      };

      clients.set('ai_bot', mockAIClient);

      // Reset AI move mock to actually simulate AI drawing
      const { manageAIMove } = require('../../aiPlayer');
      manageAIMove.mockImplementation(async ({ ws, gameId }) => {
        // Simulate AI drawing a card
        const gameState = gameStates.get(gameId);
        if (gameState && gameState.currentTurn === 'ai_bot') {
          // Simulate AI decision to draw
          await handleMove({
            ws: mockAIWs,
            data: {
              gameId,
              from: 'ai_bot',
              to: 'player1',
              cards: [{ v: 5, s: 'S', type: 'DRAW' }],
            },
          });
        }
      });
    });

    it('should handle human draw followed by AI draw in sequence', async () => {
      const { drawCards } = require('./reshuffle');
      let drawCallCount = 0;

      // Mock drawCards to simulate successful draws and update game state
      drawCards.mockImplementation((gameState, playerId, drawActions) => {
        drawCallCount++;

        if (drawCallCount === 1) {
          // First call - human draws
          expect(playerId).toBe('player1');
          expect(drawActions).toEqual([{ v: 2, s: 'H', type: 'DRAW' }]);

          // Simulate adding card to human player's hand
          gameState.players.player1.hand.push({ v: 2, s: 'H' });
          gameState.deck = gameState.deck.filter(
            (card) => !(card.v === 2 && card.s === 'H'),
          );
        } else if (drawCallCount === 2) {
          // Second call - AI draws
          expect(playerId).toBe('ai_bot');
          expect(drawActions).toEqual([{ v: 5, s: 'S', type: 'DRAW' }]);

          // Simulate adding card to AI player's hand
          gameState.players.ai_bot.hand.push({ v: 5, s: 'S' });
          gameState.deck = gameState.deck.filter(
            (card) => !(card.v === 5 && card.s === 'S'),
          );
        }

        return { success: true };
      });

      const gameState = gameStates.get(gameId)!;
      const initialHumanHandSize = gameState.players.player1.hand.length;
      const initialAIHandSize = gameState.players.ai_bot.hand.length;
      const initialDeckSize = gameState.deck.length;

      console.log('=== INITIAL STATE ===');
      console.log('Human hand:', gameState.players.player1.hand);
      console.log('AI hand:', gameState.players.ai_bot.hand);
      console.log('Deck size:', gameState.deck.length);
      console.log('Current turn:', gameState.currentTurn);

      // STEP 1: Human draws a card
      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 2, s: 'H', type: 'DRAW' }],
        },
      });

      console.log('=== AFTER HUMAN DRAW ===');
      console.log('Human hand:', gameState.players.player1.hand);
      console.log('AI hand:', gameState.players.ai_bot.hand);
      console.log('Deck size:', gameState.deck.length);
      console.log('Current turn:', gameState.currentTurn);

      // Verify human draw results
      expect(gameState.players.player1.hand).toHaveLength(
        initialHumanHandSize + 1,
      );
      expect(gameState.players.player1.hand).toContainEqual({ v: 2, s: 'H' });
      expect(gameState.deck).toHaveLength(initialDeckSize - 1);
      expect(gameState.currentTurn).toBe('ai_bot');
      expect(gameState.actions).toEqual([{ v: 2, s: 'H', type: 'DRAW' }]);

      // Verify drawCards was called for human
      expect(drawCards).toHaveBeenNthCalledWith(1, gameState, 'player1', [
        { v: 2, s: 'H', type: 'DRAW' },
      ]);

      // Wait for AI move to be triggered
      await new Promise((resolve) => setTimeout(resolve, 150));

      console.log('=== AFTER AI DRAW ===');
      console.log('Human hand:', gameState.players.player1.hand);
      console.log('AI hand:', gameState.players.ai_bot.hand);
      console.log('Deck size:', gameState.deck.length);
      console.log('Current turn:', gameState.currentTurn);

      // STEP 2: Verify AI also drew
      expect(manageAIMove).toHaveBeenCalledWith({
        ws: mockWs,
        gameId,
      });

      // Verify AI draw results
      expect(gameState.players.ai_bot.hand).toHaveLength(initialAIHandSize + 1);
      expect(gameState.players.ai_bot.hand).toContainEqual({ v: 5, s: 'S' });
      expect(gameState.deck).toHaveLength(initialDeckSize - 2); // Both players drew
      expect(gameState.currentTurn).toBe('player1'); // Turn back to human

      // Verify drawCards was called for both players
      expect(drawCards).toHaveBeenCalledTimes(2);
      expect(drawCards).toHaveBeenNthCalledWith(2, gameState, 'ai_bot', [
        { v: 5, s: 'S', type: 'DRAW' },
      ]);
    });

    it('should handle multiple consecutive draws by same player', async () => {
      const { drawCards } = require('./reshuffle');

      drawCards.mockImplementation((gameState, playerId, drawActions) => {
        // Simulate adding all drawn cards to player's hand
        drawActions.forEach((action) => {
          gameState.players[playerId].hand.push({ v: action.v, s: action.s });
          gameState.deck = gameState.deck.filter(
            (card) => !(card.v === action.v && card.s === action.s),
          );
        });
        return { success: true };
      });

      const gameState = gameStates.get(gameId)!;
      const initialHandSize = gameState.players.player1.hand.length;

      // Human draws multiple cards in one turn
      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [
            { v: 2, s: 'H', type: 'DRAW' },
            { v: 5, s: 'S', type: 'DRAW' },
          ],
        },
      });

      expect(gameState.players.player1.hand).toHaveLength(initialHandSize + 2);
      expect(gameState.players.player1.hand).toContainEqual({ v: 2, s: 'H' });
      expect(gameState.players.player1.hand).toContainEqual({ v: 5, s: 'S' });
      expect(drawCards).toHaveBeenCalledWith(gameState, 'player1', [
        { v: 2, s: 'H', type: 'DRAW' },
        { v: 5, s: 'S', type: 'DRAW' },
      ]);
    });

    // it('should handle human draw failure and not proceed to AI', async () => {
    //   const { drawCards } = require('./reshuffle');
    //   drawCards.mockReturnValue({ success: false });

    //   await handleMove({
    //     ws: mockWs,
    //     data: {
    //       gameId,
    //       from: 'player1',
    //       to: 'ai_bot',
    //       cards: [{ v: 2, s: 'H', type: 'DRAW' }],
    //     },
    //   });

    //   // Should send error to human
    //   expect(mockWs.send).toHaveBeenCalledWith(
    //     JSON.stringify({
    //       type: 'ERROR',
    //       message: 'Not enough cards in deck to draw',
    //     }),
    //   );

    //   // Should not trigger AI move
    //   await new Promise((resolve) => setTimeout(resolve, 150));
    //   expect(manageAIMove).not.toHaveBeenCalled();
    // });

    it('should handle penalty-induced draws for both players', async () => {
      const { drawCards } = require('./reshuffle');
      let drawCallCount = 0;

      drawCards.mockImplementation((gameState, playerId, drawActions) => {
        drawCallCount++;

        // Simulate penalty draws (multiple cards)
        drawActions.forEach((action) => {
          gameState.players[playerId].hand.push({ v: action.v, s: action.s });
          gameState.deck = gameState.deck.filter(
            (card) => !(card.v === action.v && card.s === action.s),
          );
        });

        return { success: true };
      });

      const gameState = gameStates.get(gameId)!;
      gameState.activePenaltyCount = 2; // Penalty situation

      // Human forced to draw due to penalty
      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [
            { v: 2, s: 'H', type: 'DRAW' },
            { v: 5, s: 'S', type: 'DRAW' },
          ],
          activePenaltyCount: 2,
        },
      });

      expect(gameState.players.player1.hand).toHaveLength(3); // original 1 + 2 drawn
      expect(gameState.activePenaltyCount).toBe(0); // Should reset after human turn

      // Wait for AI to potentially also draw
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(manageAIMove).toHaveBeenCalled();
    });

    it('should maintain game state consistency during alternating draws', async () => {
      const { drawCards } = require('./reshuffle');
      const { manageAIMove } = require('../../aiPlayer');

      let turnCount = 0;
      const maxTurns = 4; // Prevent infinite loops

      // Mock AI to alternate between drawing and passing turn back
      manageAIMove.mockImplementation(async ({ ws, gameId }) => {
        turnCount++;
        if (turnCount > maxTurns) return;

        const gameState = gameStates.get(gameId);
        if (gameState && gameState.currentTurn === 'ai_bot') {
          if (turnCount % 2 === 0) {
            // AI draws every other turn
            await handleMove({
              ws: mockAIWs,
              data: {
                gameId,
                from: 'ai_bot',
                to: 'player1',
                cards: [{ v: 7 + turnCount, s: 'D', type: 'DRAW' }],
              },
            });
          } else {
            // AI plays a card
            const cardToPlay = gameState.players.ai_bot.hand[0];
            if (cardToPlay) {
              await handleMove({
                ws: mockAIWs,
                data: {
                  gameId,
                  from: 'ai_bot',
                  to: 'player1',
                  cards: [{ ...cardToPlay, type: 'PLAY' }],
                },
              });
            }
          }
        }
      });

      drawCards.mockImplementation((gameState, playerId, drawActions) => {
        drawActions.forEach((action) => {
          if (gameState.deck.length > 0) {
            // Take first available card from deck instead of exact match
            const cardFromDeck = gameState.deck.shift();
            if (cardFromDeck) {
              gameState.players[playerId].hand.push(cardFromDeck);
            }
          }
        });
        return { success: true };
      });

      const gameState = gameStates.get(gameId)!;
      const initialDeckSize = gameState.deck.length;

      // Start the chain reaction
      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 2, s: 'H', type: 'DRAW' }],
        },
      });

      // Allow multiple AI turns
      for (let i = 0; i < maxTurns; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      // Verify game state consistency
      expect(gameState.deck.length).toBeLessThan(initialDeckSize);
      expect(gameState.players.player1.hand.length).toBeGreaterThan(1);
      expect(typeof gameState.currentTurn).toBe('string');
      expect(['player1', 'ai_bot']).toContain(gameState.currentTurn);

      console.log('=== FINAL STATE ===');
      console.log('Human hand size:', gameState.players.player1.hand.length);
      console.log('AI hand size:', gameState.players.ai_bot.hand.length);
      console.log('Deck size:', gameState.deck.length);
      console.log('Current turn:', gameState.currentTurn);
      console.log('Turn count:', turnCount);
    });
  });

  describe('AI Turn Handling', () => {
    it('should trigger AI move when turn passes to AI', async () => {
      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      // Wait for setTimeout to execute
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(manageAIMove).toHaveBeenCalledWith({
        ws: mockWs,
        gameId,
      });
    });

    it('should not trigger AI move when turn passes to human', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.currentTurn = 'ai_bot';

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'ai_bot',
          to: 'player1',
          cards: [{ v: 4, s: 'S', type: 'PLAY' }],
        },
      });

      expect(manageAIMove).not.toHaveBeenCalled();
    });
  });

  describe('Error Handling', () => {
    it('should handle game not found', async () => {
      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'nonexistent-game',
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(mockWs.send).toHaveBeenCalledWith(
        JSON.stringify({ type: 'ERROR', message: 'Game not found' }),
      );
    });

    it('should handle player not found', async () => {
      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'nonexistent-player',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(mockWs.send).toHaveBeenCalledWith(
        JSON.stringify({ type: 'ERROR', message: 'Player not found in game' }),
      );
    });

    it('should handle validation failure', async () => {
      const { validateMove } = require('./validation');
      validateMove.mockReturnValue({
        isValid: false,
        error: 'Invalid card play',
      });

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(mockWs.send).toHaveBeenCalledWith(
        JSON.stringify({ type: 'ERROR', message: 'Invalid card play' }),
      );
    });

    it('should handle deck validation failure', async () => {
      const { validateDeckState } = require('./reshuffle');
      validateDeckState.mockReturnValue({
        isValid: false,
        error: 'Not enough cards in deck',
      });

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 2, s: 'H', type: 'DRAW' }],
        },
      });

      expect(mockWs.send).toHaveBeenCalledWith(
        JSON.stringify({ type: 'ERROR', message: 'Not enough cards in deck' }),
      );
    });
  });

  // describe('Mixed Actions (Draw + Play)', () => {
  //   it('should handle both draw and play actions in same move', async () => {
  //     const { drawCards } = require('./reshuffle');
  //     drawCards.mockReturnValue({ success: true });

  //     const gameState = gameStates.get(gameId)!;
  //     gameState.players.player1.hand = [{ v: 3, s: 'D' }];

  //     await handleMove({
  //       ws: mockWs,
  //       data: {
  //         gameId,
  //         from: 'player1',
  //         to: 'ai_bot',
  //         cards: [
  //           { v: 2, s: 'H', type: 'DRAW' },
  //           { v: 3, s: 'D', type: 'PLAY' },
  //         ],
  //       },
  //     });

  //     // Verify both draw and play were processed
  //     expect(drawCards).toHaveBeenCalledWith(gameState, 'player1', [
  //       { v: 2, s: 'H', type: 'DRAW' },
  //     ]);

  //     // Verify play action
  //     expect(gameState.playedCards).toContainEqual({
  //       v: 3,
  //       type: 'PLAY',
  //       s: 'D',
  //     });
  //     expect(gameState.currentCard).toEqual({ v: 3, type: 'PLAY', s: 'D' });
  //   });
  // });

  describe('Game State Updates', () => {
    it('should update game state correctly after successful move', async () => {
      const gameState = gameStates.get(gameId)!;
      const initialTurnExpiresAt = gameState.turnExpiresAt;

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(gameState.currentTurn).toBe('ai_bot');
      expect(gameState.turnExpiresAt).toBeGreaterThan(initialTurnExpiresAt);
      expect(gameState.waitTimeout).toBeNull();
      expect(startTimeout).toHaveBeenCalledWith(gameId);
    });

    it('should reset penalty count after human move', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.activePenaltyCount = 2;

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(gameState.activePenaltyCount).toBe(0);
    });

    it('should update status from RESHUFFLING to PLAYING', async () => {
      const gameState = gameStates.get(gameId)!;
      gameState.status = 'RESHUFFLING';

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(gameState.status).toBe('PLAYING');
    });
  });

  describe('WebSocket Communication', () => {
    // it('should send game state to connected clients', async () => {
    //   // Set up multiple clients
    //   const mockWs2 = { send: jest.fn(), readyState: 1 };
    //   clients.set('ai_bot', { ws: mockWs2, uid: 'ai_bot' });

    //   await handleMove({
    //     ws: mockWs,
    //     data: {
    //       gameId,
    //       from: 'player1',
    //       to: 'ai_bot',
    //       cards: [{ v: 3, s: 'D', type: 'PLAY' }],
    //     },
    //   });

    //   // Should send to player1 (not AI turn)
    //   expect(mockWs.send).toHaveBeenCalledWith(
    //     expect.stringContaining(WebSocketMessageType.MOVE),
    //   );
    // });

    it('should not send to clients with closed connections', async () => {
      const mockClosedWs = { send: jest.fn(), readyState: 3 }; // WebSocket.CLOSED
      clients.set('player1', { ws: mockClosedWs, uid: 'player1' });

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      expect(mockClosedWs.send).not.toHaveBeenCalled();
    });
  });

  describe('Game End Conditions', () => {
    it('should return early when game ends', async () => {
      const { checkGameEndConditions } = require('./gameEndValidations');
      checkGameEndConditions.mockReturnValue(true); // Game ended

      await handleMove({
        ws: mockWs,
        data: {
          gameId,
          from: 'player1',
          to: 'ai_bot',
          cards: [{ v: 3, s: 'D', type: 'PLAY' }],
        },
      });

      // Should not proceed to set next turn or timeout
      expect(startTimeout).not.toHaveBeenCalled();
      expect(manageAIMove).not.toHaveBeenCalled();
    });
  });
});
