import { validateNewStake } from "../wsUtil";

// Mock the Prize model
jest.mock('../../models/Prize', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
  },
}));

import Prize from '../../models/Prize';

// Type the mocked Prize
const mockedPrize = Prize as jest.Mocked<typeof Prize>;

// Prize configuration without level 10
const mockPrizeConfig = {
  levels: [
    { amount: 25, charge: 2 },   // Total: 27
    { amount: 50, charge: 3 },   // Total: 53
    { amount: 100, charge: 5 },  // Total: 105
    { amount: 250, charge: 10 }, // Total: 260
    { amount: 500, charge: 15 }, // Total: 515
    { amount: 1000, charge: 20 },// Total: 1020
  ],
};

describe('validateNewStake', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrize.findOne.mockResolvedValue(mockPrizeConfig);
  });

  describe('when hasUsedLife is true', () => {
    it('should return the lowest stake level regardless of gameStake', async () => {
      const result = await validateNewStake({
        balance: 1000,
        userStake: 100,
        gameStake: 50,
        hasUsedLife: true,
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });

    it('should return lowest level even with insufficient balance', async () => {
      const result = await validateNewStake({
        balance: 5,
        userStake: 100,
        gameStake: 50,
        hasUsedLife: true,
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });
  });

  describe('when prize config is not found', () => {
    it('should return null', async () => {
      mockedPrize.findOne.mockResolvedValue(null);

      const result = await validateNewStake({
        balance: 100,
        userStake: 50,
        gameStake: 25,
      });

      expect(result).toBeNull();
    });
  });

  describe('when gameStake is valid and affordable', () => {
    it('should return the gameStake level', async () => {
      const result = await validateNewStake({
        balance: 53,
        userStake: 50,
        gameStake: 50,
      });

      expect(result).toEqual({ amount: 50, charge: 3 });
    });

    it('should return gameStake when balance is high', async () => {
      const result = await validateNewStake({
        balance: 1000,
        userStake: 25,
        gameStake: 50,
      });

      expect(result).toEqual({ amount: 50, charge: 3 });
    });
  });

  describe('when gameStake is not affordable but userStake is', () => {
    it('should return the userStake level', async () => {
      const result = await validateNewStake({
        balance: 30,
        userStake: 25, // Total: 27 (affordable)
        gameStake: 50, // Total: 53 (not affordable)
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });
  });

  describe('when gameStake is not valid', () => {
    it('should return userStake if affordable', async () => {
      const result = await validateNewStake({
        balance: 60,
        userStake: 50, // Total: 53 (affordable)
        gameStake: 75, // Not in levels
      });

      expect(result).toEqual({ amount: 50, charge: 3 });
    });

    it('should return highest affordable stake if userStake not affordable', async () => {
      const result = await validateNewStake({
        balance: 30,
        userStake: 50, // Total: 53 (not affordable)
        gameStake: 75, // Not in levels
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });

    it('should return smallest stake if neither is affordable', async () => {
      const result = await validateNewStake({
        balance: 5,
        userStake: 50, // Total: 53 (not affordable)
        gameStake: 999, // Not in levels
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });
  });

  describe('when neither gameStake nor userStake is affordable', () => {
    it('should return the smallest stake level', async () => {
      const result = await validateNewStake({
        balance: 15,
        userStake: 100, // Total: 105 (not affordable)
        gameStake: 50, // Total: 53 (not affordable)
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });
  });

  describe('edge cases', () => {
    it('should handle zero balance', async () => {
      const result = await validateNewStake({
        balance: 0,
        userStake: 50,
        gameStake: 25,
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });

    it('should handle negative balance', async () => {
      const result = await validateNewStake({
        balance: -10,
        userStake: 50,
        gameStake: 25,
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });

    it('should return gameStake when balance exactly matches gameStake cost', async () => {
      const result = await validateNewStake({
        balance: 53,
        userStake: 25,
        gameStake: 50, // Total: 53 (affordable)
      });

      expect(result).toEqual({ amount: 50, charge: 3 });
    });
  });

  describe('boundary conditions', () => {
    it('should handle balance exactly at gameStake boundary', async () => {
      const result = await validateNewStake({
        balance: 53,
        userStake: 25,
        gameStake: 50,
      });

      expect(result).toEqual({ amount: 50, charge: 3 });
    });

    it('should handle balance one unit below gameStake boundary, return userStake if affordable', async () => {
      const result = await validateNewStake({
        balance: 52,
        userStake: 25, // Total: 27 (affordable)
        gameStake: 50, // Total: 53 (not affordable)
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });

    it('should handle balance one unit below smallest stake boundary', async () => {
      const result = await validateNewStake({
        balance: 26,
        userStake: 50,
        gameStake: 25,
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });
  });

  describe('findHighestAffordableLevel logic verification', () => {
    it('should return gameStake when affordable over userStake', async () => {
      const result = await validateNewStake({
        balance: 100,
        userStake: 25, // Total: 27 (affordable)
        gameStake: 50, // Total: 53 (affordable)
      });

      expect(result).toEqual({ amount: 50, charge: 3 });
    });

    it('should return smallest level when no level is affordable', async () => {
      const result = await validateNewStake({
        balance: 20,
        userStake: 100, // Total: 105 (not affordable)
        gameStake: 50, // Total: 53 (not affordable)
      });

      expect(result).toEqual({ amount: 25, charge: 2 });
    });
  });
});