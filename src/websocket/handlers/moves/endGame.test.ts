// validateNewStake.test.js

import { validateNewStake } from "../../wsUtil";

// Mock the Prize model
const mockPrize = {
  findOne: jest.fn()
};

// The exact levels object from your code
const levels = [
  { amount: 25, charge: 0, points: 5, name: 'LOSER_PAY' },
  { amount: 50, charge: 0, points: 10, name: 'LOSER_PAY' },
  { amount: 100, charge: 0, points: 20, name: 'LOSER_PAY' },
  { amount: 200, charge: 25, points: 1, name: 'ALL_PAY' },
  { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
  { amount: 1000, charge: 100, points: 5, name: 'ALL_PAY' }
];



describe('validateNewStake', () => {
  beforeEach(() => {
    // Reset mock before each test
    jest.clearAllMocks();
    mockPrize.findOne.mockResolvedValue({ levels });
  });

  describe('Prize configuration handling', () => {
    test('should return null if no prize configuration found', async () => {
      mockPrize.findOne.mockResolvedValue(null);
      
      const result = await validateNewStake({
        balance: 100,
        userStake: 50,
        hasUsedLife: false
      });
      
      expect(result).toBeNull();
    });
  });

  describe('Life usage scenarios', () => {
    test('should return lowest stake level when hasUsedLife is true', async () => {
      const result = await validateNewStake({
        balance: 1500, // High balance to ensure it's not a balance issue
        userStake: 1000, // High current stake
        hasUsedLife: true
      });
      
      // Should return the level with lowest total cost (amount + charge)
      const expectedLevel = { amount: 25, charge: 0, points: 5, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should reset to lowest stake regardless of current balance when life used', async () => {
      const result = await validateNewStake({
        balance: 50,
        userStake: 200,
        hasUsedLife: true
      });
      
      const expectedLevel = { amount: 25, charge: 0, points: 5, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });
  });

  describe('Current stake affordability', () => {
    test('should keep current stake if user can afford it', async () => {
      const result = await validateNewStake({
        balance: 150,
        userStake: 100, // Total cost: 100 + 0 = 100
        hasUsedLife: false
      });
      
      const expectedLevel = { amount: 100, charge: 0, points: 20, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should keep current stake if balance exactly matches total cost', async () => {
      const result = await validateNewStake({
        balance: 225, // Exactly 200 + 25
        userStake: 200,
        hasUsedLife: false
      });
      
      const expectedLevel = { amount: 200, charge: 25, points: 1, name: 'ALL_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should downgrade if user cannot afford current stake', async () => {
      const result = await validateNewStake({
        balance: 80, // Cannot afford userStake 100 (total cost 100)
        userStake: 100,
        hasUsedLife: false
      });
      
      // Should return highest affordable stake (50, total cost 50)
      const expectedLevel = { amount: 50, charge: 0, points: 10, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should handle ALL_PAY levels correctly', async () => {
      const result = await validateNewStake({
        balance: 600, // Can afford 500 + 25 = 525
        userStake: 500,
        hasUsedLife: false
      });
      
      const expectedLevel = { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should downgrade from high ALL_PAY level when insufficient balance', async () => {
      const result = await validateNewStake({
        balance: 300, // Cannot afford 1000 + 100 = 1100
        userStake: 1000,
        hasUsedLife: false
      });
      
      // Should return highest affordable (100, total cost 100)
      const expectedLevel = { amount: 100, charge: 0, points: 20, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });
  });

  describe('Invalid user stake handling', () => {
    test('should find highest affordable stake for invalid userStake', async () => {
      const result = await validateNewStake({
        balance: 150,
        userStake: 999, // Not in levels array
        hasUsedLife: false
      });
      
      // Should return highest affordable stake (100, total cost 100)
      const expectedLevel = { amount: 100, charge: 0, points: 20, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should return null for invalid userStake with insufficient balance', async () => {
      const result = await validateNewStake({
        balance: 20, // Cannot afford any stake
        userStake: 999,
        hasUsedLife: false
      });
      
      expect(result).toBeNull();
    });
  });

  describe('Edge cases', () => {
    test('should return null when balance is zero', async () => {
      const result = await validateNewStake({
        balance: 0,
        userStake: 25,
        hasUsedLife: false
      });
      
      expect(result).toBeNull();
    });

    test('should return null when balance cannot afford any stake', async () => {
      const result = await validateNewStake({
        balance: 10, // Less than minimum stake of 25
        userStake: 50,
        hasUsedLife: false
      });
      
      expect(result).toBeNull();
    });

    test('should handle very high balance correctly', async () => {
      const result = await validateNewStake({
        balance: 5000,
        userStake: 200,
        hasUsedLife: false
      });
      
      // Should keep current stake as it's affordable
      const expectedLevel = { amount: 200, charge: 25, points: 1, name: 'ALL_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should find highest affordable when user can afford multiple levels', async () => {
      const result = await validateNewStake({
        balance: 600,
        userStake: 75, // Invalid stake, should find highest affordable
        hasUsedLife: false
      });
      
      // Should return highest affordable (500, total cost 525)
      const expectedLevel = { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' };
      expect(result).toEqual(expectedLevel);
    });
  });

  describe('Boundary testing', () => {
    test('should handle balance exactly at minimum stake', async () => {
      const result = await validateNewStake({
        balance: 25, // Exactly the lowest stake amount
        userStake: 50,
        hasUsedLife: false
      });
      
      const expectedLevel = { amount: 25, charge: 0, points: 5, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should handle balance one unit below stake requirement', async () => {
      const result = await validateNewStake({
        balance: 99, // One less than required for 100 stake
        userStake: 100,
        hasUsedLife: false
      });
      
      // Should downgrade to 50
      const expectedLevel = { amount: 50, charge: 0, points: 10, name: 'LOSER_PAY' };
      expect(result).toEqual(expectedLevel);
    });

    test('should handle balance at highest stake requirement', async () => {
      const result = await validateNewStake({
        balance: 1100, // Exactly 1000 + 100
        userStake: 1000,
        hasUsedLife: false
      });
      
      const expectedLevel = { amount: 1000, charge: 100, points: 5, name: 'ALL_PAY' };
      expect(result).toEqual(expectedLevel);
    });
  });
});

describe('findHighestAffordableStake helper function', () => {
  test('should return null when no levels are affordable', () => {
    const result = findHighestAffordableStake(levels, 10);
    expect(result).toBeNull();
  });

  test('should return highest affordable level', () => {
    const result = findHighestAffordableStake(levels, 600);
    const expectedLevel = { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' };
    expect(result).toEqual(expectedLevel);
  });

  test('should return only affordable level when balance is low', () => {
    const result = findHighestAffordableStake(levels, 30);
    const expectedLevel = { amount: 25, charge: 0, points: 5, name: 'LOSER_PAY' };
    expect(result).toEqual(expectedLevel);
  });

  test('should handle edge case where balance equals total cost', () => {
    const result = findHighestAffordableStake(levels, 225); // Exactly 200 + 25
    const expectedLevel = { amount: 200, charge: 25, points: 1, name: 'ALL_PAY' };
    expect(result).toEqual(expectedLevel);
  });
});

// Integration tests with different Prize mock scenarios
describe('validateNewStake integration tests', () => {
  test('should handle Prize.findOne rejection', async () => {
    mockPrize.findOne.mockRejectedValue(new Error('Database error'));
    
    await expect(validateNewStake({
      balance: 100,
      userStake: 50,
      hasUsedLife: false
    })).rejects.toThrow('Database error');
  });

  test('should handle empty levels array', async () => {
    mockPrize.findOne.mockResolvedValue({ levels: [] });
    
    const result = await validateNewStake({
      balance: 100,
      userStake: 50,
      hasUsedLife: true
    });
    
    // When hasUsedLife is true but levels is empty, reduce should return undefined
    expect(result).toBeUndefined();
  });

  test('should handle malformed levels data', async () => {
    const malformedLevels = [
      { amount: 25 }, // Missing charge, points, name
      { charge: 10 }, // Missing amount
      { amount: 50, charge: 0, points: 10, name: 'VALID' }
    ];
    
    mockPrize.findOne.mockResolvedValue({ levels: malformedLevels });
    
    const result = await validateNewStake({
      balance: 100,
      userStake: 50,
      hasUsedLife: false
    });
    
    // Should find the valid level
    const expectedLevel = { amount: 50, charge: 0, points: 10, name: 'VALID' };
    expect(result).toEqual(expectedLevel);
  });
});