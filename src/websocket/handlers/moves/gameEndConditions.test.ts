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
    ai_bot: {
      hand: [
        { v: 11, s: 'H' },
        { v: 2, s: 'H' },
      ],
      id: 'ai_bot',
      uid: 'ai_bot',
    },
  },
  currentTurn: 'ai_bot',
  status: 'PLAYING',
};

describe('Player + AI draw flow', () => {
  beforeEach(() => {
    // Reset all mocks
    jest.clearAllMocks();
    mockPlayerWs.send.mockReset();
    mockAIWs.send.mockReset();
    (startTimeout as jest.Mock).mockReset();
    (manageAIMove as jest.Mock).mockReset();

    // Reset game state to initial state
    const resetGameState = JSON.parse(JSON.stringify(persistentGameState));
    resetGameState.players.player1.hand = [
      { v: 9, s: 'H' },
      { v: 5, s: 'H' },
    ];
    resetGameState.players.ai_bot.hand = [
      { v: 11, s: 'H' },
      { v: 2, s: 'H' },
    ];
    resetGameState.currentTurn = 'player1';
    resetGameState.activePenaltyCount = 0;
    resetGameState.deck = [...persistentGameState.deck]; // Fresh deck copy

    gameStates.set(gameId, resetGameState);
  });

  afterEach(() => {
    // Clean up any pending timers
    jest.clearAllTimers();
  });

  it('should allow human to draw then AI to draw after timeout', async () => {
    // Don't use fake timers for this test since we're dealing with promises
    jest.useRealTimers();

    const gameState = gameStates.get(gameId)!;

    // Mock manageAIMove to resolve immediately
    const mockManageAI = jest.fn().mockResolvedValue(undefined);
    (manageAIMove as jest.Mock).mockImplementation(async ({ gameId }) => {
      const state = gameStates.get(gameId);
      if (state && state.deck.length > 0) {
        // Simulate AI drawing the top card
        const drawnCard = state.deck.shift()!;
        state.players.ai_bot.hand.push(drawnCard);
        state.currentTurn = 'player1'; // AI turn ends, back to player
      }
      return Promise.resolve();
    });

    console.log(gameState.players);

    // Player draws top card
    await handleMove({
      ws: mockPlayerWs,
      data: {
        gameId,
        from: 'player1',
        to: 'ai_bot',
        cards: [{ v: 7, s: 'C', type: 'DRAW' }], // Use actual top card from deck
      },
    });

    console.log('After player move:', {
      playerHand: gameState.players.player1.hand.length,
      aiHand: gameState.players.ai_bot.hand.length,
      deckSize: gameState.deck.length,
      currentTurn: gameState.currentTurn,
    });

    // Human draw assertions
    expect(gameState.players.player1.hand.length).toBeGreaterThan(2); // Original 2 + drawn card
    expect(gameState.currentTurn).toBe('ai_bot');

    // Wait a bit for the setTimeout to trigger the AI move
    await new Promise((resolve) => setTimeout(resolve, 600)); // Wait longer than the 500ms timeout

    console.log('After AI timeout:', {
      playerHand: gameState.players.player1.hand.length,
      aiHand: gameState.players.ai_bot.hand.length,
      deckSize: gameState.deck.length,
      currentTurn: gameState.currentTurn,
      manageAICallCount: (manageAIMove as jest.Mock).mock.calls.length,
    });

    // AI move assertions
    expect(manageAIMove).toHaveBeenCalledWith({
      ws: mockPlayerWs,
      data: expect.any(Object),
    });
    expect(gameState.currentTurn).toBe('ai_bot');

    // Reset back to fake timers for other tests
    jest.useFakeTimers();
  }, 10000); // Increase timeout to 10 seconds

  it.only('should handle multiple AI timeouts in sequence', async () => {
    // Use real timers for this test too
    jest.useRealTimers();

    const gameState = gameStates.get(gameId)!;
    let aiMoveCount = 0;

    // Mock manageAIMove to simulate AI actions
    (manageAIMove as jest.Mock).mockImplementation(async ({ gameId }) => {
      const state = gameStates.get(gameId);
      if (state && state.deck.length > 0) {
        const drawnCard = state.deck.shift()!;
        state.players.ai_bot.hand.push(drawnCard);
        state.currentTurn = 'player1';
        aiMoveCount++;
      }
      return Promise.resolve();
    });

    // First move - player draws
    await handleMove({
      ws: mockPlayerWs,
      data: {
        gameId,
        from: 'player1',
        to: 'ai_bot',
        cards: [{ v: 7, s: 'C', type: 'DRAW' }],
      },
    });

    console.log('===1====', gameState.players.ai_bot.hand);

    // ===AI==== [ { v: 11, s: 'H' }, { v: 2, s: 'H' } ]

    // { v: 13, s: 'H' }, { v: 7, s: 'C' }
    // Wait for first AI move
    await new Promise((resolve) => setTimeout(resolve, 600));

    console.log('===2====', gameState.players.ai_bot.hand);

    expect(aiMoveCount).toBe(1);
    expect(gameState.players.ai_bot.hand.length).toBeGreaterThan(2);

    // Reset current turn for second move
    gameState.currentTurn = 'player1';

    // Second move - player draws again
    await handleMove({
      ws: mockPlayerWs,
      data: {
        gameId,
        from: 'player1',
        to: 'ai_bot',
        cards: [{ v: 8, s: 'C', type: 'DRAW' }], // Next card in deck
      },
    });

    // Wait for second AI move
    await new Promise((resolve) => setTimeout(resolve, 600));

    console.log('Final state:', {
      aiMoveCount,
      currentTurn: gameState.currentTurn,
      manageAICallCount: (manageAIMove as jest.Mock).mock.calls.length,
    });

    expect(aiMoveCount).toBe(2);
    expect(manageAIMove as jest.Mock).toHaveBeenCalledTimes(2);

    // Reset back to fake timers
    jest.useFakeTimers();
  }, 15000); // Even longer timeout for multiple operations
});
