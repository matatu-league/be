import { handleMove } from '.'; // Adjust path as needed
import {
  GameState,
  CardType,
  ActionCardType,
  Suit,
  PlayerState,
} from '../../types';
import { clients, gameStates } from '../../state';
import { endGame } from '../endGame';

// Test utilities
class MockWebSocket {
  public messages: string[] = [];
  public readyState: number = 1; // OPEN

  send(data: string): void {
    this.messages.push(data);
  }

  getLastMessage(): any {
    return this.messages.length > 0
      ? JSON.parse(this.messages[this.messages.length - 1])
      : null;
  }

  getAllMessages(): any[] {
    return this.messages.map((msg) => JSON.parse(msg));
  }

  clearMessages(): void {
    this.messages = [];
  }
}

// Helper functions to create test data
const createTestCard = (value: number, suit: Suit): CardType => ({
  v: value,
  s: suit,
});

const createTestPlayer = (
  id: string,
  uid: string = id,
  hand: CardType[] = [],
): PlayerState => ({
  id,
  uid,
  hand,
  username: `Player${id}`,
  avatar: '1',
  balance: 1000,
  hasUsedLife: false,
  ready: true,
  stake: { charge: 5, amount: 100, points: 10 },
  lives: 3,
  isAI: false,
  status: 'PLAYING',
});

const createTestGameState = (
  gameId: string,
  players: Record<string, PlayerState>,
  currentTurn: string,
  currentCard: CardType | null = null,
  deck: CardType[] = [],
): GameState => ({
  gameId,
  players,
  userId: Object.keys(players)[0],
  currentTurn,
  cuttingCard: createTestCard(7, Suit.Hearts),
  deck,
  ready: new Set(),
  playedCards: currentCard ? [currentCard] : [],
  currentCard,
  chosenSuit: null,
  createdAt: new Date(),
  turnExpiresAt: Date.now() + 30000,
  stake: { charge: 5, amount: 100, points: 10 },
  activePenaltyCount: 0,
  type: 'NORMAL',
  actions: [],
  status: 'PLAYING',
});

const setupTestEnvironment = (gameState: GameState) => {
  // Clear previous state
  gameStates.clear();
  clients.clear();

  // Set up game state
  gameStates.set(gameState.gameId, gameState);

  // Set up clients for each player
  Object.keys(gameState.players).forEach((playerId) => {
    const mockWs = new MockWebSocket() as any;
    mockWs.uid = gameState.players[playerId].uid;

    clients.set(playerId, {
      ws: mockWs,
      username: gameState.players[playerId].username,
      avatar: gameState.players[playerId].avatar,
      balance: gameState.players[playerId].balance,
      stake: gameState.players[playerId].stake,
      uid: gameState.players[playerId].uid,
    });
  });

  return {
    getPlayerWs: (playerId: string) =>
      clients.get(playerId)?.ws as MockWebSocket,
    getGameState: () => gameStates.get(gameState.gameId)!,
  };
};

jest.mock('../../../utils/pushNotifications', () => ({
  sendPushNotification: jest.fn(),
  sendGameRequestNotification: jest.fn(),
}));

jest.mock('../endGame', () => ({
  endGame: jest.fn(),
}));

jest.mock('../../aiPlayer', () => ({
  manageAIMove: jest.fn(),
}));

describe('handleMove', () => {
  beforeEach(() => {
    gameStates.clear();
    clients.clear();
  });

  describe('Basic Validations', () => {
    test('should reject move when game not found', async () => {
      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'nonexistent',
          from: 'player1',
          to: 'player2',
          cards: [],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response.type).toBe('ERROR');
      expect(response.message).toBe('Game not found');
    });

    test('should reject move when player not found', async () => {
      const players = {
        player1: createTestPlayer('player1'),
        player2: createTestPlayer('player2'),
      };
      const gameState = createTestGameState('game1', players, 'player1');
      const { getPlayerWs } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'nonexistent',
          to: 'player2',
          cards: [],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response.type).toBe('ERROR');
      expect(response.message).toBe('Player not found in game');
    });

    test('should reject move when not player turn', async () => {
      const players = {
        player1: createTestPlayer('player1'),
        player2: createTestPlayer('player2'),
      };
      const gameState = createTestGameState('game1', players, 'player1'); // player1's turn
      const { getPlayerWs } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player2', // player2 trying to move on player1's turn
          to: 'player1',
          cards: [{ v: 5, s: Suit.Hearts, type: 'PLAY' }],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response.type).toBe('ERROR');
      expect(response.message).toContain('Not your turn');
    });
  });

  describe('Valid Single Card Plays', () => {
    test('should allow valid single card play', async () => {
      const hand1 = [
        createTestCard(5, Suit.Hearts),
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(4, Suit.Hearts); // 5 of hearts should be playable
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [{ v: 5, s: Suit.Hearts, type: 'PLAY' }],
          activePenaltyCount: 0,
        },
      });

      // Should not have error response
      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');

      // Check game state was updated
      const updatedGameState = getGameState();
      expect(updatedGameState.currentTurn).toBe('player2');
      expect(updatedGameState.players.player1.hand).toHaveLength(1);
      expect(updatedGameState.currentCard).toEqual({
        v: 5,
        type: 'PLAY',
        s: Suit.Hearts,
      });
    });

    test('should allow joker play with suit selection', async () => {
      const hand1 = [
        createTestCard(1, Suit.Red), // Red joker
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(4, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [{ v: 1, s: Suit.Red, type: 'PLAY' }],
          newSuit: Suit.Spades,
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');

      const updatedGameState = getGameState();
      expect(updatedGameState.chosenSuit).toBe(Suit.Spades);
    });
  });

  describe('Draw Actions', () => {
    test.skip('should allow drawing cards when deck has enough cards', async () => {
      const deck = [
        createTestCard(2, Suit.Hearts),
        createTestCard(3, Suit.Diamonds),
        createTestCard(4, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', [
          createTestCard(5, Suit.Hearts),
        ]),
        player2: createTestPlayer('player2'),
      };
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        null,
        deck,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [
            { v: 0, s: Suit.Hearts, type: 'DRAW' },
            { v: 0, s: Suit.Hearts, type: 'DRAW' },
          ],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');

      const updatedGameState = getGameState();
      expect(updatedGameState.players.player1.hand).toHaveLength(3); // 1 + 2 drawn
      expect(updatedGameState.deck).toHaveLength(1); // 3 - 2 drawn
    });

    test('should reject draw when deck has insufficient cards', async () => {
      const deck = [createTestCard(2, Suit.Hearts)]; // Only 1 card
      const players = {
        player1: createTestPlayer('player1', 'player1', [
          createTestCard(5, Suit.Hearts),
        ]),
        player2: createTestPlayer('player2'),
      };
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        null,
        deck,
      );
      const { getPlayerWs } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [
            { v: 0, s: Suit.Hearts, type: 'DRAW' },
            { v: 0, s: Suit.Hearts, type: 'DRAW' },
          ], // Trying to draw 2 cards
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response.type).toBe('ERROR');
      expect(response.message).toContain('Not enough cards in deck to draw');
    });
  });

  describe('Skip Card Combinations', () => {
    test('should allow skip card followed by regular card', async () => {
      const hand1 = [
        createTestCard(8, Suit.Hearts), // Skip card
        createTestCard(5, Suit.Hearts),
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(7, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [
            { v: 8, s: Suit.Hearts, type: 'PLAY' },
            { v: 5, s: Suit.Hearts, type: 'PLAY' },
          ],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');

      const updatedGameState = getGameState();
      expect(updatedGameState.players.player1.hand).toHaveLength(1);
      expect(updatedGameState.currentCard).toEqual({
        v: 5,
        type: 'PLAY',
        s: Suit.Hearts,
      });
    });

    test('should reject skip card played alone', async () => {
      const hand1 = [
        createTestCard(8, Suit.Hearts), // Skip card
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(7, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [{ v: 8, s: Suit.Hearts, type: 'PLAY' }], // Skip card alone
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response.type).toBe('ERROR');
      expect(response.message).toContain('Skip card');
    });

    test('should allow skip card followed by draw', async () => {
      const deck = [
        createTestCard(2, Suit.Hearts),
        createTestCard(3, Suit.Diamonds),
      ];
      const hand1 = [
        createTestCard(8, Suit.Hearts), // Skip card
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(7, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
        deck,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [
            { v: 8, s: Suit.Hearts, type: 'PLAY' },
            { v: 0, s: Suit.Hearts, type: 'DRAW' },
          ],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');

      const updatedGameState = getGameState();
      expect(updatedGameState.players.player1.hand).toHaveLength(2); // 2 original - 1 played + 1 drawn
    });
  });

  describe('Penalty Scenarios', () => {
    // test('should handle penalty count correctly', async () => {
    //   const hand1 = [createTestCard(2, Suit.Hearts)]; // +2 card
    //   const players = {
    //     player1: createTestPlayer('player1', 'player1', hand1),
    //     player2: createTestPlayer('player2'),
    //   };
    //   const currentCard = createTestCard(4, Suit.Hearts);
    //   const gameState = createTestGameState(
    //     'game1',
    //     players,
    //     'player1',
    //     currentCard,
    //   );
    //   gameState.activePenaltyCount = 2; // Existing penalty
    //   const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);
    //   const mockWs = new MockWebSocket() as any;
    //   await handleMove({
    //     ws: mockWs,
    //     data: {
    //       gameId: 'game1',
    //       from: 'player1',
    //       to: 'player2',
    //       cards: [{ v: 2, s: Suit.Hearts, type: 'PLAY' }],
    //       activePenaltyCount: 5, // Passing penalty to next player
    //     },
    //   });
    //   const response = mockWs.getLastMessage();
    //   expect(response?.type).not.toBe('ERROR');
    //   const updatedGameState = getGameState();
    //   expect(updatedGameState.activePenaltyCount).toBe(0); // Should be reset after processing
    // });
  });

  describe('Card Ownership Validation', () => {
    test('should validate player owns the cards they play', async () => {
      const hand1 = [createTestCard(5, Suit.Hearts)];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(4, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      // Try to play a card the player doesn't have
      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [{ v: 6, s: Suit.Clubs, type: 'PLAY' }], // Player doesn't have this card
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response.type).toBe('ERROR');
      expect(response.message).toContain('Invalid');
    });
  });

  describe('Game State Updates', () => {
    test('should update all game state properties correctly after valid move', async () => {
      const hand1 = [
        createTestCard(5, Suit.Hearts),
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(4, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;
      const initialTurnExpiresAt = gameState.turnExpiresAt;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [{ v: 5, s: Suit.Hearts, type: 'PLAY' }],
          activePenaltyCount: 0,
        },
      });

      const updatedGameState = getGameState();

      // Check all expected updates
      expect(updatedGameState.currentTurn).toBe('player2');
      expect(updatedGameState.currentCard).toEqual({
        v: 5,
        type: 'PLAY',
        s: Suit.Hearts,
      });
      expect(updatedGameState.playedCards).toContainEqual({
        v: 5,
        s: Suit.Hearts,
      });
      expect(updatedGameState.players.player1.hand).toHaveLength(1);
      expect(updatedGameState.turnExpiresAt).toBeGreaterThan(
        initialTurnExpiresAt!,
      );
      expect(updatedGameState.actions).toEqual([
        { v: 5, s: Suit.Hearts, type: 'PLAY' },
      ]);
    });
  });

  describe('Cutting Card Detection', () => {
    test('should detect cutting card correctly', async () => {
      const cuttingCard = createTestCard(7, Suit.Hearts);
      const hand1 = [cuttingCard, createTestCard(6, Suit.Clubs)];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(4, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      gameState.cuttingCard = cuttingCard; // Set the cutting card
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [{ v: 7, s: Suit.Hearts, type: 'PLAY' }], // Playing the cutting card
          activePenaltyCount: 0,
        },
      });

      // The cutting card logic should be processed (exact behavior depends on game end conditions)
      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');
    });
  });

  describe('Complex Multi-Card Sequences', () => {
    test('should handle multiple skip cards in sequence', async () => {
      const hand1 = [
        createTestCard(8, Suit.Hearts), // Skip card
        createTestCard(11, Suit.Hearts), // Skip card
        createTestCard(5, Suit.Hearts), // Regular card
        createTestCard(6, Suit.Clubs),
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(7, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [
            { v: 8, s: Suit.Hearts, type: 'PLAY' },
            { v: 11, s: Suit.Hearts, type: 'PLAY' },
            { v: 5, s: Suit.Hearts, type: 'PLAY' },
          ],
          activePenaltyCount: 0,
        },
      });

      const response = mockWs.getLastMessage();
      expect(response?.type).not.toBe('ERROR');

      const updatedGameState = getGameState();
      expect(updatedGameState.players.player1.hand).toHaveLength(1);
      expect(updatedGameState.currentCard).toEqual({
        v: 5,
        type: 'PLAY',
        s: Suit.Hearts,
      });
    });

    test.only('should handle draw-play combinations', async () => {
      const deck = [
        createTestCard(2, Suit.Hearts),
        createTestCard(3, Suit.Diamonds),
      ];
      const hand1 = [
        createTestCard(5, Suit.Hearts),
        createTestCard(6, Suit.Clubs)
      ];
      const players = {
        player1: createTestPlayer('player1', 'player1', hand1),
        player2: createTestPlayer('player2'),
      };
      const currentCard = createTestCard(4, Suit.Hearts);
      const gameState = createTestGameState(
        'game1',
        players,
        'player1',
        currentCard,
        deck,
      );
      const { getPlayerWs, getGameState } = setupTestEnvironment(gameState);

      const mockWs = new MockWebSocket() as any;

      await handleMove({
        ws: mockWs,
        data: {
          gameId: 'game1',
          from: 'player1',
          to: 'player2',
          cards: [
            { v: 8, s: Suit.Hearts, type: 'PLAY' },
            { v: 2, s: Suit.Hearts, type: 'PLAY' },
          ],
          activePenaltyCount: 2,
        },
      });

      const response = mockWs.getLastMessage();
      console.log('====================================');
      console.log(response);
      console.log('====================================');
      expect(response?.type).not.toBe('ERROR');

      const updatedGameState = getGameState();
      expect(updatedGameState.players.player1.hand).toHaveLength(2); // 2 original - 1 played + 1 drawn
      expect(updatedGameState.deck).toHaveLength(1); // 2 - 1 drawn
    });
  });
});
