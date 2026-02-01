// src/common/constants/prizeConfig.ts
export const PRIZE_CONFIG = {
  tiers: [
    // Add trial/free tier
    {
      amount: 0,
      multiplier: 1,
      formats: [
        { gamesCount: 1, charge: 0, points: 0 },
        { gamesCount: 3, charge: 0, points: 0 },
      ]
    },
    {
      amount: 1000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 9 },
        { gamesCount: 5, charge: 125, points: 15 },
      ]
    },
    {
      amount: 2000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 9 },
        { gamesCount: 5, charge: 125, points: 15 },
        { gamesCount: 7, charge: 175, points: 21 },
        { gamesCount: 9, charge: 225, points: 27 },
      ]
    },
    {
      amount: 5000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 150, points: 9 },
        { gamesCount: 5, charge: 250, points: 15 },
        { gamesCount: 7, charge: 350, points: 21 },
        { gamesCount: 9, charge: 400, points: 27 },
        { gamesCount: 11, charge: 500, points: 33 },
        { gamesCount: 13, charge: 600, points: 39 },
      ]
    },
    {
      amount: 10000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 300, points: 9 },
        { gamesCount: 5, charge: 500, points: 15 },
        { gamesCount: 7, charge: 700, points: 21 },
        { gamesCount: 9, charge: 800, points: 27 },
        { gamesCount: 11, charge: 1000, points: 33 },
        { gamesCount: 13, charge: 1200, points: 39 },
      ]
    }
  ]
} as const;

export type PrizeTier = typeof PRIZE_CONFIG.tiers[number];
export type FormatConfig = PrizeTier['formats'][number];

export function findPrizeTier(amount: number): PrizeTier | null {
  return PRIZE_CONFIG.tiers.find(tier => tier.amount === amount) || null;
}

export function findStakeConfig(amount: number, gamesCount: number): FormatConfig | null {
  const tier = findPrizeTier(amount);
  if (!tier) return null;
  
  return tier.formats.find(format => format.gamesCount === gamesCount) || null;
}

export function getAvailableFormats(amount: number): number[] {
  const tier = findPrizeTier(amount);
  return tier ? tier.formats.map(f => f.gamesCount) : [];
}

export function isValidStakeConfig(amount: number, gamesCount: number): boolean {
  return findStakeConfig(amount, gamesCount) !== null;
}

export const AVAILABLE_PRIZE_AMOUNTS = PRIZE_CONFIG.tiers.map(t => t.amount);