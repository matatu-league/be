import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { WebSocketMessageType } from '../../types/messageTypes';
import { endGame } from './endGame';

// Mock dependencies
jest.mock('../../models/User');
jest.mock('./handleNearbyPlayers');
jest.mock('../wsUtil');
jest.mock('../state', () => ({
  clients: new Map(),
  gameStates: new Map(),
  playerGameMap: new Map()
}));

import User from '../../models/User';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { validateNewStake } from '../wsUtil';
import { clients, gameStates, playerGameMap } from '../state';

// Type the mocked functions
const mockUser = User as jest.Mocked<typeof User>;
const mockHandleNearbyPlayers = handleNearbyPlayers as jest.MockedFunction<typeof handleNearbyPlayers>;
const mockValidateNewStake = validateNewStake as jest.MockedFunction<typeof validateNewStake>;

// Mock WebSocket
const createMockWebSocket = () => ({
  send: jest.fn(),
  close: jest.fn(),
  readyState: 1
});

describe('endGame', () => {
  let mockGameState: any;
  let mockWinnerUser: any;
  let mockLoserUser: any;
  let mockWinnerClient: any;
  let mockLoserClient: any;

  beforeEach(() => {
    jest.clearAllMocks();
    
    // Clear all maps
    clients.clear();
    gameStates.clear();
    playerGameMap.clear();

    // Setup mock game state
    mockGameState = {
      gameId: 'test-game-123',
      players: {
        'winner-123': {
          id: 'winner-123',
          uid: 'winner-123',
          username: 'Winner',
          hasUsedLife: false,
          hand: []
        },
        'loser-123': {
          id: 'loser-123',
          uid: 'loser-123',
          username: 'Loser',
          hasUsedLife: false,
          hand: []
        }
      },
      stake: {
        charge: 10,
        amount: 100,
        points: 50
      },
      moveTimeout: null,
      waitTimeout: null,
      status: 'PLAYING'
    };

    // Setup mock users
    mockWinnerUser = {
      uid: 'winner-123',
      username: 'Winner',
      balance: 1000,
      points: 500,
      lives: 3,
      gamesPlayed: 10,
      gamesWon: 7,
      winRate: 70,
      lastPlayed: new Date(),
      save: jest.fn().mockResolvedValue(true)
    };

    mockLoserUser = {
      uid: 'loser-123',
      username: 'Loser',
      balance: 800,
      points: 300,
      lives: 2,
      gamesPlayed: 15,
      gamesWon: 8,
      winRate: 53,
      lastPlayed: new Date(),
      save: jest.fn().mockResolvedValue(true)
    };

    // Setup mock clients
    mockWinnerClient = {
      ws: createMockWebSocket(),
      stake: mockGameState.stake
    };

    mockLoserClient = {
      ws: createMockWebSocket(),
      stake: mockGameState.stake
    };

    // Setup mocks
    mockUser.findOne
      .mockResolvedValueOnce(mockWinnerUser)
      .mockResolvedValueOnce(mockLoserUser);

    mockValidateNewStake.mockResolvedValue({ amount: 50, charge: 5 });
  });

  afterEach(() => {
    jest.clearAllTimers();
  });

  describe('Basic functionality', () => {
    it('should handle game not found scenario', async () => {
      gameStates.delete('test-game-123');

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(mockUser.findOne).not.toHaveBeenCalled();
    });

    it('should clean up player game mapping', async () => {
      gameStates.set('test-game-123', mockGameState);
      playerGameMap.set('winner-123', 'test-game-123');
      playerGameMap.set('loser-123', 'test-game-123');

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(playerGameMap.has('winner-123')).toBe(false);
      expect(playerGameMap.has('loser-123')).toBe(false);
    });

    it('should clear timeouts if they exist', async () => {
      const mockTimeout = setTimeout(() => {}, 1000);
      mockGameState.moveTimeout = mockTimeout;
      mockGameState.waitTimeout = mockTimeout;
      
      gameStates.set('test-game-123', mockGameState);

      const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(clearTimeoutSpy).toHaveBeenCalledTimes(2);
      expect(mockGameState.moveTimeout).toBe(null);
      expect(mockGameState.waitTimeout).toBe(null);

      clearTimeoutSpy.mockRestore();
    });

    it('should call handleNearbyPlayers for all players', async () => {
      gameStates.set('test-game-123', mockGameState);

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(mockHandleNearbyPlayers).toHaveBeenCalledWith('winner-123');
      expect(mockHandleNearbyPlayers).toHaveBeenCalledWith('loser-123');
    });
  });

  describe('Regular stake scenarios', () => {
    beforeEach(() => {
      gameStates.set('test-game-123', mockGameState);
    });

    it('should handle normal game completion without life usage', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Winner assertions
      expect(mockWinnerUser.balance).toBe(1090); // 1000 + 100 - 10
      expect(mockWinnerUser.points).toBe(550); // 500 + 50
      expect(mockWinnerUser.gamesPlayed).toBe(11);
      expect(mockWinnerUser.gamesWon).toBe(8);
      expect(mockWinnerUser.winRate).toBe(73); // Math.round(8/11 * 100)
      expect(mockWinnerUser.lives).toBe(3); // No life used

      // Loser assertions
      expect(mockLoserUser.balance).toBe(690); // 800 - 100 - 10
      expect(mockLoserUser.points).toBe(350); // 300 + 50
      expect(mockLoserUser.gamesPlayed).toBe(16);
      expect(mockLoserUser.winRate).toBe(50); // Math.round(8/16 * 100)
      expect(mockLoserUser.lives).toBe(2); // No life used

      expect(mockWinnerUser.save).toHaveBeenCalled();
      expect(mockLoserUser.save).toHaveBeenCalled();
    });

    it('should handle game completion with winner using life', async () => {
      mockGameState.players['winner-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Winner should lose a life and get reduced reward
      expect(mockWinnerUser.lives).toBe(2); // 3 - 1
      expect(mockWinnerUser.balance).toBe(1100); // 1000 + 100 + 10 (charge added back)
      expect(mockWinnerUser.points).toBe(550);

      // Loser should still lose money normally
      expect(mockLoserUser.balance).toBe(690);
      expect(mockLoserUser.lives).toBe(2); // No change
    });

    it('should handle game completion with loser using life', async () => {
      mockGameState.players['loser-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Winner should get normal reward
      expect(mockWinnerUser.balance).toBe(1090);
      expect(mockWinnerUser.lives).toBe(3);

      // Loser should lose a life but not lose money
      expect(mockLoserUser.lives).toBe(1); // 2 - 1
      expect(mockLoserUser.balance).toBe(800); // No change
    });

    it('should handle both players using lives', async () => {
      mockGameState.players['winner-123'].hasUsedLife = true;
      mockGameState.players['loser-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Winner loses life but gets charge back
      expect(mockWinnerUser.lives).toBe(2);
      expect(mockWinnerUser.balance).toBe(1100);

      // Loser loses life but no money
      expect(mockLoserUser.lives).toBe(1);
      expect(mockLoserUser.balance).toBe(800);
    });
  });

  describe('Special stake scenarios', () => {
    beforeEach(() => {
      // Set special stake amount
      mockGameState.stake.amount = 25; // Special stake
      gameStates.set('test-game-123', mockGameState);
    });

    it('should handle special stake without life usage', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Winner gets no money but gets points
      expect(mockWinnerUser.balance).toBe(1000); // No change
      expect(mockWinnerUser.points).toBe(550); // Gets points
      expect(mockWinnerUser.lives).toBe(3);

      // Loser still loses money
      expect(mockLoserUser.balance).toBe(765); // 800 - 25 - 10
      expect(mockLoserUser.points).toBe(350);
    });

    it('should handle special stake with winner using life', async () => {
      mockGameState.players['winner-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Winner loses life, gets no money but gets points
      expect(mockWinnerUser.lives).toBe(2);
      expect(mockWinnerUser.balance).toBe(1000); // No change for special stakes
      expect(mockWinnerUser.points).toBe(550);
    });

    it('should test all special stake amounts', async () => {
      const specialAmounts = [25, 50, 500];

      for (const amount of specialAmounts) {
        jest.clearAllMocks();
        mockGameState.stake.amount = amount;
        
        // Reset user balances
        mockWinnerUser.balance = 1000;
        mockLoserUser.balance = 800;
        
        mockUser.findOne
          .mockResolvedValueOnce(mockWinnerUser)
          .mockResolvedValueOnce(mockLoserUser);

        await endGame({
          gameId: 'test-game-123',
          winner: 'winner-123',
          loser: 'loser-123',
          reason: 'NO_CARDS'
        });

        // Winner should never get money for special stakes
        expect(mockWinnerUser.balance).toBe(1000);
        // Loser should always lose money
        expect(mockLoserUser.balance).toBe(800 - amount - 10);
      }
    });
  });

  describe('No-show scenarios', () => {
    beforeEach(() => {
      gameStates.set('test-game-123', mockGameState);
    });

    it('should handle opponent no-show scenario', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'OPPONENT_NO_SHOW'
      });

      // No balance changes for either player
      expect(mockWinnerUser.balance).toBe(1000);
      expect(mockLoserUser.balance).toBe(800);

      // No game stats updates
      expect(mockWinnerUser.gamesPlayed).toBe(10); // No change
      expect(mockLoserUser.gamesPlayed).toBe(15); // No change

      // validateNewStake should not be called
      expect(mockValidateNewStake).not.toHaveBeenCalled();
    });

    it('should handle player no-show scenario', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'PLAYER_NO_SHOW'
      });

      expect(mockWinnerUser.balance).toBe(1000);
      expect(mockLoserUser.balance).toBe(800);
      expect(mockValidateNewStake).not.toHaveBeenCalled();
    });

    it('should handle no-show with life usage', async () => {
      mockGameState.players['winner-123'].hasUsedLife = true;
      mockGameState.players['loser-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'OPPONENT_NO_SHOW'
      });

      // Lives should still be deducted
      expect(mockWinnerUser.lives).toBe(2);
      expect(mockLoserUser.lives).toBe(1);

      // But no money changes
      expect(mockWinnerUser.balance).toBe(1000);
      expect(mockLoserUser.balance).toBe(800);
    });
  });

  describe('WebSocket notifications', () => {
    beforeEach(() => {
      gameStates.set('test-game-123', mockGameState);
      clients.set('winner-123', mockWinnerClient);
      clients.set('loser-123', mockLoserClient);
    });

    it('should send game over messages to all players', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS',
        additionalData: { cardTotals: { 'winner-123': 0, 'loser-123': 50 } }
      });

      expect(mockWinnerClient.ws.send).toHaveBeenCalledWith(
        expect.stringContaining('"type":"GAME_OVER"')
      );
      expect(mockLoserClient.ws.send).toHaveBeenCalledWith(
        expect.stringContaining('"type":"GAME_OVER"')
      );

      // Verify message structure
      const winnerMessage = JSON.parse(mockWinnerClient.ws.send.mock.calls[0][0]);
      expect(winnerMessage.type).toBe(WebSocketMessageType.GAME_OVER);
      expect(winnerMessage.data.gameState.status).toBe('GAME_OVER');
      expect(winnerMessage.data.gameState.gameOverState.winner).toBe('winner-123');
      expect(winnerMessage.data.gameState.gameOverState.loser).toBe('loser-123');
      expect(winnerMessage.data.gameState.gameOverState.reason).toBe('NO_CARDS');
    });

    it('should include all game over state information', async () => {
      mockGameState.players['winner-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'CUTTING_CARD',
        additionalData: { cardTotals: { 'winner-123': 25, 'loser-123': 50 } }
      });

      const message = JSON.parse(mockWinnerClient.ws.send.mock.calls[0][0]);
      const gameOverState = message.data.gameState.gameOverState;

      expect(gameOverState).toMatchObject({
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'CUTTING_CARD',
        isNoShowScenario: false,
        isSpecialStake: false,
        winnerUsedLife: true,
        loserUsedLife: false,
        cardTotals: { 'winner-123': 25, 'loser-123': 50 }
      });
    });

    it('should handle clients that are not found', async () => {
      clients.delete('loser-123'); // Remove loser client

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Should only send to winner
      expect(mockWinnerClient.ws.send).toHaveBeenCalled();
    });

    it('should exclude timeout properties from game state', async () => {
      const mockTimeout = setTimeout(() => {}, 1000);
      mockGameState.moveTimeout = mockTimeout;
      mockGameState.waitTimeout = mockTimeout;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      const message = JSON.parse(mockWinnerClient.ws.send.mock.calls[0][0]);
      const gameState = message.data.gameState;

      expect(gameState.moveTimeout).toBeUndefined();
      expect(gameState.waitTimeout).toBeUndefined();
    });
  });

  describe('Error handling', () => {
    beforeEach(() => {
      gameStates.set('test-game-123', mockGameState);
    });

    it('should handle database errors gracefully', async () => {
      mockUser.findOne.mockRejectedValueOnce(new Error('Database error'));
      
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(consoleSpy).toHaveBeenCalledWith(
        'Failed to update balances:',
        expect.any(Error)
      );

      consoleSpy.mockRestore();
    });

    it('should handle missing winner user', async () => {
      mockUser.findOne
        .mockResolvedValueOnce(null) // Winner not found
        .mockResolvedValueOnce(mockLoserUser);

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Should not crash and should still process loser
      expect(mockLoserUser.save).toHaveBeenCalled();
    });

    it('should handle missing loser user', async () => {
      mockUser.findOne
        .mockResolvedValueOnce(mockWinnerUser)
        .mockResolvedValueOnce(null); // Loser not found

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      // Should not crash and should still process winner
      expect(mockWinnerUser.save).toHaveBeenCalled();
    });
  });

  describe('Game state cleanup', () => {
    it('should schedule game state deletion', async () => {
      gameStates.set('test-game-123', mockGameState);
      
      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(setTimeoutSpy).toHaveBeenCalledWith(
        expect.any(Function),
        5000
      );

      // Verify the callback deletes the game state
      const callback = setTimeoutSpy.mock.calls[0][0] as Function;
      callback();
      
      expect(gameStates.has('test-game-123')).toBe(false);

      setTimeoutSpy.mockRestore();
    });
  });

  describe('Single player scenarios', () => {
    it('should handle winner-only scenario', async () => {
      mockUser.findOne.mockResolvedValueOnce(mockWinnerUser);
      gameStates.set('test-game-123', mockGameState);

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        reason: 'OPPONENT_DISCONNECT'
      });

      expect(mockUser.findOne).toHaveBeenCalledTimes(1);
      expect(mockWinnerUser.save).toHaveBeenCalled();
      expect(mockHandleNearbyPlayers).toHaveBeenCalledWith('winner-123');
      expect(mockHandleNearbyPlayers).toHaveBeenCalledTimes(1);
    });
  });

  describe('validateNewStake integration', () => {
    beforeEach(() => {
      gameStates.set('test-game-123', mockGameState);
    });

    it('should call validateNewStake for loser in normal games', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(mockValidateNewStake).toHaveBeenCalledWith(
        690, // Expected new balance
        false // Loser didn't use life
      );
    });

    it('should not call validateNewStake for no-show scenarios', async () => {
      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'OPPONENT_NO_SHOW'
      });

      expect(mockValidateNewStake).not.toHaveBeenCalled();
    });

    it('should call validateNewStake with correct life usage status', async () => {
      mockGameState.players['loser-123'].hasUsedLife = true;

      await endGame({
        gameId: 'test-game-123',
        winner: 'winner-123',
        loser: 'loser-123',
        reason: 'NO_CARDS'
      });

      expect(mockValidateNewStake).toHaveBeenCalledWith(
        800, // No balance change when life is used
        true // Loser used life
      );
    });
  });
});