// penaltyManager.ts
import { GameState, CardType } from '../../types';
import { getNextAction } from '../../../../rules/rules';

export interface PenaltyContext {
  shouldClearPenalty: boolean;
  shouldAccumulatePenalty: boolean;
  newPenaltyCount: number;
  reason: string;
}

/**
 * Determines how penalties should be handled based on the played cards
 */
export const analyzePenaltyContext = (
  gameState: GameState,
  playedCards: CardType[],
  currentPenaltyCount: number,
  fromPlayer: string
): PenaltyContext => {
  if (playedCards.length === 0) {
    return {
      shouldClearPenalty: false,
      shouldAccumulatePenalty: false,
      newPenaltyCount: currentPenaltyCount,
      reason: 'No cards played'
    };
  }

  const lastPlayedCard = playedCards[playedCards.length - 1];
  const prevCard = gameState.playedCards[gameState.playedCards.length - 1] || null;

  // Get the next action to understand the card's effect
  const nextAction = getNextAction({
    prevCard: prevCard,
    playedCard: lastPlayedCard,
    isPenaltyActive: currentPenaltyCount > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: currentPenaltyCount,
    nextPlayerPenaltyCount: 0,
  });

  // Check if any played card is a penalty card (2s, Jacks, etc.)
  const hasPenaltyCards = playedCards.some(card => 
    isPenaltyCard(card) || isSkipCard(card)
  );

  // Check if any played card can defend against penalties
  const hasDefenseCards = playedCards.some(card => 
    canDefendAgainstPenalty(card, currentPenaltyCount > 0)
  );

  // Determine penalty handling logic
  if (currentPenaltyCount > 0) {
    if (hasDefenseCards) {
      // Player defended against penalty - clear it
      return {
        shouldClearPenalty: true,
        shouldAccumulatePenalty: false,
        newPenaltyCount: 0,
        reason: 'Player defended against penalty'
      };
    } else if (hasPenaltyCards) {
      // Player added to the penalty chain
      const additionalPenalty = calculatePenaltyFromCards(playedCards);
      return {
        shouldClearPenalty: false,
        shouldAccumulatePenalty: true,
        newPenaltyCount: currentPenaltyCount + additionalPenalty,
        reason: 'Player added to penalty chain'
      };
    } else {
      // Player took the penalty (drew cards) - clear it
      return {
        shouldClearPenalty: true,
        shouldAccumulatePenalty: false,
        newPenaltyCount: 0,
        reason: 'Penalty resolved by drawing cards'
      };
    }
  } else {
    // No active penalty
    if (hasPenaltyCards) {
      // Player initiated a new penalty
      const newPenalty = calculatePenaltyFromCards(playedCards);
      return {
        shouldClearPenalty: false,
        shouldAccumulatePenalty: true,
        newPenaltyCount: newPenalty,
        reason: 'New penalty initiated'
      };
    } else {
      // Normal move - no penalty changes
      return {
        shouldClearPenalty: false,
        shouldAccumulatePenalty: false,
        newPenaltyCount: 0,
        reason: 'Normal move'
      };
    }
  }
};

/**
 * Helper functions for penalty logic
 */
const isPenaltyCard = (card: CardType): boolean => {
  // 2s force draw cards
  if (card.v === 2) return true;
  
  // Add other penalty cards as needed
  return false;
};

const isSkipCard = (card: CardType): boolean => {
  // Jacks skip turns
  return card.v === 11;
};

const canDefendAgainstPenalty = (card: CardType, isPenaltyActive: boolean): boolean => {
  if (!isPenaltyActive) return false;
  
  // 2s can defend against 2s
  if (card.v === 2) return true;
  
  // Add other defense logic
  return false;
};

const calculatePenaltyFromCards = (cards: CardType[]): number => {
  return cards.reduce((total, card) => {
    if (card.v === 2) return total + 2; // 2s add 2 to penalty
    if (card.v === 11) return total + 1; // Jacks add skip
    return total;
  }, 0);
};

/**
 * Main penalty management function to be called after move processing
 */
export const managePenalties = (
  gameState: GameState,
  playedCards: CardType[],
  fromPlayer: string,
  isAiBot: boolean = false
): void => {
  const currentPenalty = gameState.activePenaltyCount || 0;
  
  const context = analyzePenaltyContext(
    gameState,
    playedCards,
    currentPenalty,
    fromPlayer
  );

  console.log(`Penalty management: ${context.reason}`);
  
  if (context.shouldClearPenalty) {
    gameState.activePenaltyCount = 0;
    console.log('Penalty cleared');
  } else if (context.shouldAccumulatePenalty) {
    gameState.activePenaltyCount = context.newPenaltyCount;
    console.log(`Penalty updated to: ${context.newPenaltyCount}`);
  }

  // Special handling for AI bots - don't clear penalties immediately
  // as they might need to process the penalty in their next move
  if (isAiBot && context.shouldClearPenalty) {
    // Delay penalty clearing for AI bots
    console.log('Delaying penalty clear for AI bot');
    // You might want to set a flag here instead of clearing immediately
  }
};