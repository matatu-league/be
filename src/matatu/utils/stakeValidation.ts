// utils/stakeValidation.ts

export interface StakeLevel {
  amount: number;
  charge: number;
}

export const STAKE_LEVELS: StakeLevel[] = [
  { amount: 50, charge: 0 },
  { amount: 200, charge: 25 },
  { amount: 500, charge: 25 },
  { amount: 1000, charge: 50 },
];

export const DEFAULT_STAKE = STAKE_LEVELS[1]; // 200 + 20 = 220

/**
 * Validates if user has sufficient balance for the requested stake
 */
export const canAffordStake = (balance: number, stake: StakeLevel): boolean => {
  const totalCost = stake.amount + stake.charge;
  return balance >= totalCost;
};

/**
 * Gets stake object by amount
 */
export const getStakeByAmount = (amount: number): StakeLevel | null => {
  return STAKE_LEVELS.find(s => s.amount === amount) || null;
};

/**
 * Validates and adjusts stake based on user balance
 * Returns the highest affordable stake or the lowest if none are affordable
 */
export const validateStake = (
  requestedStake: number | undefined,
  userBalance: number
): StakeLevel => {
  // If no stake requested, use default
  if (!requestedStake) {
    const defaultStake = DEFAULT_STAKE;
    
    // Check if user can afford default
    if (canAffordStake(userBalance, defaultStake)) {
      return defaultStake;
    }
    
    // Find highest affordable stake
    return getAffordableStake(userBalance);
  }

  // Validate requested stake exists
  const stake = getStakeByAmount(requestedStake);
  if (!stake) {
    console.warn(`⚠️ Invalid stake amount requested: ${requestedStake}. Using default.`);
    return validateStake(undefined, userBalance);
  }

  // Check if user can afford requested stake
  if (canAffordStake(userBalance, stake)) {
    return stake;
  }

  console.warn(
    `⚠️ User cannot afford requested stake ${requestedStake}. Balance: ${userBalance}. Finding affordable stake.`
  );
  
  // Find highest affordable stake
  return getAffordableStake(userBalance);
};

/**
 * Gets the highest stake the user can afford
 * Returns { amount: 0, charge: 0 } if user can't afford any stake
 */
export const getAffordableStake = (balance: number): StakeLevel => {
  // Check stakes from highest to lowest
  for (let i = STAKE_LEVELS.length - 1; i >= 0; i--) {
    const stake = STAKE_LEVELS[i];
    if (canAffordStake(balance, stake)) {
      return stake;
    }
  }
  
  // User can't afford any stake, return zero stake
  return { amount: 0, charge: 0 };
};

/**
 * Gets total cost of a stake (amount + charge)
 */
export const getStakeCost = (stake: StakeLevel): number => {
  return stake.amount + stake.charge;
};

/**
 * Checks if user has minimum balance to play
 */
export const hasMinimumBalance = (balance: number): boolean => {
  const lowestStake = STAKE_LEVELS[0];
  return canAffordStake(balance, lowestStake);
};

/**
 * Checks if stake is zero (user has no balance)
 */
export const isZeroStake = (stake: StakeLevel): boolean => {
  return stake.amount === 0 && stake.charge === 0;
};

/**
 * Validates stake for game join/creation
 */
export interface StakeValidationResult {
  valid: boolean;
  stake: StakeLevel;
  message?: string;
}

export const validateStakeForGame = (
  requestedStake: number | undefined,
  userBalance: number
): StakeValidationResult => {
  // Check minimum balance
  if (!hasMinimumBalance(userBalance)) {
    return {
      valid: false,
      stake: { amount: 0, charge: 0 }, // Zero stake for insufficient balance
      message: `Insufficient balance. Minimum required: ${getStakeCost(STAKE_LEVELS[0])}. Current balance: ${userBalance}`,
    };
  }

  // Validate and get appropriate stake
  const validatedStake = validateStake(requestedStake, userBalance);
  
  // Check if stake is zero (shouldn't happen after minimum balance check, but safety)
  if (isZeroStake(validatedStake)) {
    return {
      valid: false,
      stake: validatedStake,
      message: `Insufficient balance. Minimum required: ${getStakeCost(STAKE_LEVELS[0])}. Current balance: ${userBalance}`,
    };
  }
  
  // Check if we had to downgrade the stake
  const wasDowngraded = requestedStake && requestedStake !== validatedStake.amount;
  
  return {
    valid: true,
    stake: validatedStake,
    message: wasDowngraded 
      ? `Stake adjusted to ${validatedStake.amount} due to balance constraints`
      : undefined,
  };
};
