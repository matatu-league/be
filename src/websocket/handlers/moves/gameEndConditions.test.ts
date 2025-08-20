import { handleMove } from '.';
import { manageAIMove } from '../../aiPlayer';
import { gameStates } from '../../state';
import { GameState } from '../../types';
import { startTimeout } from '../../wsUtil';

jest.mock('../../../utils/pushNotifications', () => ({
  sendPushNotification: jest.fn(),
}));

// Mock the AI player module
jest.mock('../../aiPlayer', () => ({
  manageAIMove: jest.fn(),
}));

jest.useFakeTimers();

jest.mock('../../wsUtil', () => ({
  sendToClient: jest.fn(),
  startTimeout: jest.fn(),
}));

// Mock WebSockets
const mockPlayerWs = { uid: 'player1', send: jest.fn() };
const mockAIWs = { uid: 'ai_bot', send: jest.fn() };

// Persistent game state for all tests
const gameId = 'test-game-1';
const persistentGameState: GameState = {
  id: gameId,
  deck: [
    { v: 15, s: 'C' }, { v: 8, s: 'C' },  { v: 12, s: 'C' },
    { v: 11, s: 'C' }, { v: 50, s: 'R' }, { v: 9, s: 'C' },
    { v: 10, s: 'S' }, { v: 9, s: 'H' },  { v: 6, s: 'C' },
    { v: 2, s: 'C' },  { v: 3, s: 'H' },  { v: 9, s: 'S' },
    { v: 12, s: 'H' }, { v: 11, s: 'S' }, { v: 9, s: 'D' },
    { v: 11, s: 'D' }, { v: 8, s: 'S' },  { v: 4, s: 'H' },
    { v: 6, s: 'D' },  { v: 13, s: 'D' }, { v: 4, s: 'S' },
    { v: 3, s: 'D' },  { v: 6, s: 'S' },  { v: 5, s: 'S' },
    { v: 5, s: 'D' },  { v: 4, s: 'C' },  { v: 2, s: 'D' },
    { v: 4, s: 'D' },  { v: 5, s: 'C' },  { v: 5, s: 'H' },
    { v: 8, s: 'H' },  { v: 7, s: 'S' },  { v: 3, s: 'C' },
    { v: 6, s: 'H' },  { v: 10, s: 'C' }, { v: 2, s: 'S' },
    { v: 12, s: 'D' }, { v: 13, s: 'H' }, { v: 7, s: 'C' }
  ],
  playedCards: [ { v: 7, s: 'H' }, { v: 10, s: 'H' } ],
  currentCard: { v: 10, s: 'H', index: 32, type: 'PLAY' },
  players: {
    player1: { hand: [ { v: 9, s: 'H' }, { v: 5, s: 'H' } ], id: 'player1', uid: 'player1' },
    ai_bot: { hand: [ { v: 11, s: 'H' }, { v: 2, s: 'H' } ], id: 'ai_bot', uid: 'ai_bot' },
  },
  currentTurn: 'ai_bot',
  status: 'PLAYING',
};

// Initialize once
gameStates.set(gameId, persistentGameState);

describe('Player + AI draw flow', () => {
  beforeEach(() => {
    // Reset only mocks
    mockPlayerWs.send.mockReset();
    mockAIWs.send.mockReset();
    (startTimeout as jest.Mock).mockReset();
    (manageAIMove as jest.Mock).mockReset();

    // Reset game state to initial state
    const gameState = gameStates.get(gameId)!;
    gameState.players.player1.hand = [];
    gameState.players.ai_bot.hand = [];
    gameState.currentTurn = 'player1';
    gameState.activePenaltyCount = 0;
  });

  it.only('should allow human to draw then AI to draw after timeout', async () => {
    const gameState = gameStates.get(gameId)!;

    // Mock manageAIMove to simulate AI drawing a card
    (manageAIMove as jest.Mock).mockImplementation(async ({ gameId }) => {
      const state = gameStates.get(gameId);
      if (state && state.deck.length > 0) {
        // Simulate AI drawing the top card
        const drawnCard = state.deck.shift()!;
        state.players.ai_bot.hand.push(drawnCard);
        state.currentTurn = 'player1'; // AI turn ends, back to player
      }
    });

    // Player draws top card
    await handleMove({
      ws: mockPlayerWs,
      data: {
        gameId,
        from: 'player1',
        to: 'ai_bot',
        cards: [{ v: 2, s: 'H', type: 'DRAW' }],
      },
    });

    console.log('============== XXXX=================');
    console.log(gameState, JSON.stringify(gameState.players), gameState);
    console.log('====================================');

    // Human draw assertions
    expect(gameState.players.player1.hand).toHaveLength(1);
    expect(gameState.deck).toHaveLength(3);
    expect(gameState.currentTurn).toBe('ai_bot');
    expect(gameState.actions).toEqual([{ v: 2, s: 'H', type: 'DRAW' }]);

    // Advance timers to trigger the AI timeout (100ms delay in the code)
    // jest.advanceTimersByTime(100);

    // // Wait for the AI move to complete
    // await new Promise((resolve) => setImmediate(resolve));

    console.log('============== XXXX=================');
    console.log(JSON.stringify(gameState.players), gameState);
    console.log('====================================');

    // AI move assertions
    // expect(manageAIMove).toHaveBeenCalledWith({ ws: mockPlayerWs, gameId });
    // expect(gameState.players.ai_bot.hand).toHaveLength(1);
    // expect(gameState.deck).toHaveLength(2);
    // expect(gameState.currentTurn).toBe('player1'); // Should be back to player after AI move
  });

  it('should handle multiple AI timeouts in sequence', async () => {
    const gameState = gameStates.get(gameId)!;

    // Mock manageAIMove to simulate AI actions
    (manageAIMove as jest.Mock).mockImplementation(async ({ gameId }) => {
      const state = gameStates.get(gameId);
      if (state && state.deck.length > 0) {
        const drawnCard = state.deck.shift()!;
        state.players.ai_bot.hand.push(drawnCard);
        state.currentTurn = 'player1';
      }
    });

    // First move - player draws
    await handleMove({
      ws: mockPlayerWs,
      data: {
        gameId,
        from: 'player1',
        to: 'ai_bot',
        cards: [{ v: 2, s: 'H', type: 'DRAW' }],
      },
    });

    // Trigger first AI timeout
    jest.advanceTimersByTime(200);
    await new Promise((resolve) => setImmediate(resolve));

    expect(manageAIMove).toHaveBeenCalledTimes(1);
    expect(gameState.players.ai_bot.hand).toHaveLength(1);

    // Second move - player draws again
    await handleMove({
      ws: mockPlayerWs,
      data: {
        gameId,
        from: 'player1',
        to: 'ai_bot',
        cards: [{ v: 5, s: 'S', type: 'DRAW' }],
      },
    });

    // Trigger second AI timeout
    jest.advanceTimersByTime(200);
    await new Promise((resolve) => setImmediate(resolve));

    expect(manageAIMove).toHaveBeenCalledTimes(2);
    expect(gameState.players.ai_bot.hand).toHaveLength(2);
    expect(gameState.deck).toHaveLength(0);
  });
});
