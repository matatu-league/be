// @ts-nocheck
import { getNextAction, NextActionType, GameRules } from '../../rules/rules';

interface Card {
  v: number;
  s: string;
}

interface GameState {
  gameId: string;
  players: Record<string, PlayerState>;
  userId: string;
  currentTurn: string;
  cuttingCard?: Card;
  deck: Card[];
  playedCards: Card[];
  currentCard: Card;
  chosenSuit?: string;
  activePenaltyCount: number;
  actions: Card[];
  status: string;
  rules?: GameRules;
}

interface PlayerState {
  hand: Card[];
  penaltyCount: number;
  isReady: boolean;
  score: number;
}

interface ActionCard {
  type: 'PLAY' | 'DRAW';
  v: number;
  s: string;
  count?: number;
}

interface PlayabilityResult {
  canPlay: boolean;
  nextActionType: NextActionType;
  requiresSuitChoice: boolean;
  willEndTurn: boolean;
  willSkipNextTurn: boolean;
  willTransferPenalty: boolean;
  willReducePenalty: boolean;
  penaltyCardsToTransfer: number;
  penaltyCardsToReduce: number;
  message: string;
  isLastCard: boolean;
  recommendedFollowUp: 'CHOOSE_SUIT' | 'DRAW_PENALTY' | 'END_TURN' | 'CONTINUE_TURN' | 'INVALID';
  strategicValue: number;
}

// Enhanced card playability checker with AI guidance
export const canPlayCardWithGuidance = (
  card: Card,
  gameState: GameState,
  playerId: string,
  selectedSuit?: string
): PlayabilityResult => {
  const playerHand = gameState.players[playerId]?.hand || [];
  const isLastCard = playerHand.length === 1;
  const prevCard = gameState.currentCard;
  const chosenSuit = selectedSuit || gameState.chosenSuit;
  const isPenaltyActive = !!gameState.activePenaltyCount;
  const currentPenaltyCount = gameState.activePenaltyCount;
  const rules = gameState.rules || 'JOKERS';

  // Get the next action result from the rules engine
  const nextAction = getNextAction({
    prevCard,
    playedCard: card,
    selectedSuit: chosenSuit,
    isPenaltyActive,
    currentPenaltyCount,
    nextPlayerPenaltyCount: 0,
    rules: rules
  });

  // Base result structure
  const result: PlayabilityResult = {
    canPlay: nextAction.valid,
    nextActionType: nextAction.type,
    requiresSuitChoice: false,
    willEndTurn: false,
    willSkipNextTurn: false,
    willTransferPenalty: false,
    willReducePenalty: false,
    penaltyCardsToTransfer: 0,
    penaltyCardsToReduce: 0,
    message: nextAction.message || '',
    isLastCard,
    recommendedFollowUp: 'INVALID',
    strategicValue: 0,
  };

  // If move is invalid, return early
  if (!nextAction.valid) {
    return result;
  }

//   NextActionType.SKIP_TURN,NextActionType.CHOOSE_SUIT,NextActionType.END_TURN,NextActionType.SKIP_TURN

  // Analyze the next action type and set appropriate flags
  switch (nextAction.type) {
    case NextActionType.CHOOSE_SUIT:
      result.requiresSuitChoice = !isLastCard; // No suit choice for last card
      result.willEndTurn = isLastCard;
      result.recommendedFollowUp = isLastCard ? 'END_TURN' : 'CHOOSE_SUIT';
      result.strategicValue = calculateAceStrategicValue(card, gameState, playerId);
      break;

    case NextActionType.REDUCE_PENALTY:
      result.willReducePenalty = true;
      result.penaltyCardsToReduce = nextAction.drawCards || 0;
      result.willEndTurn = isLastCard;
      result.recommendedFollowUp = isLastCard ? 'END_TURN' : 'DRAW_PENALTY';
      result.strategicValue = calculatePenaltyReductionValue(nextAction, currentPenaltyCount);
      break;

    case NextActionType.TRANSFER_PENALTY:
      result.willTransferPenalty = true;
      result.penaltyCardsToTransfer = nextAction.nextPlayerPenaltyCount || 0;
      result.willEndTurn = true; // Penalty transfers always end turn
      result.recommendedFollowUp = 'END_TURN';
      result.strategicValue = calculatePenaltyTransferValue(nextAction);
      break;

    case NextActionType.END_TURN:
      result.willEndTurn = true;
      result.recommendedFollowUp = 'END_TURN';
      result.strategicValue = calculateRegularCardValue(card, gameState, playerId);
      break;

    case NextActionType.SKIP_TURN:
      result.willSkipNextTurn = true;
      result.recommendedFollowUp = 'CONTINUE_TURN'; // AI continues playing after skip
      result.strategicValue = calculateSkipCardValue(card, gameState, playerId);
      break;

    default:
      result.recommendedFollowUp = 'INVALID';
      break;
  }

  return result;
};

// Strategic value calculators for different card types
const calculateAceStrategicValue = (card: Card, gameState: GameState, playerId: string): number => {
  let value = 15; // Base ace value

  const isAceOfSpades = card.v === 15 && card.s === 'S';
  const isPenaltyActive = !!gameState.activePenaltyCount;
  const rules = gameState.rules || 'JOKERS';

  // Only consider Ace of Spades as penalty cleanser in JOKERS mode
  if (isAceOfSpades && isPenaltyActive && rules === 'JOKERS') {
    // High value for neutralizing penalties
    value += gameState.activePenaltyCount * 5;
  }

  // Value for suit control
  const playerHand = gameState.players[playerId]?.hand || [];
  const suitCounts = new Map<string, number>();
  
  playerHand.forEach(c => {
    if (!['R', 'B'].includes(c.s)) { // Exclude jokers
      suitCounts.set(c.s, (suitCounts.get(c.s) || 0) + 1);
    }
  });

  const maxSuitCount = Math.max(...Array.from(suitCounts.values()));
  value += maxSuitCount * 2; // Bonus for suit control potential

  return value;
};

const calculatePenaltyReductionValue = (nextAction: any, currentPenalty: number): number => {
  const cardsToReduce = nextAction.drawCards || 0;
  const reductionAmount = currentPenalty - cardsToReduce;
  
  // Higher value for greater penalty reduction
  return reductionAmount * 3;
};

const calculatePenaltyTransferValue = (nextAction: any): number => {
  const transferAmount = nextAction.nextPlayerPenaltyCount || 0;
  
  // Value based on penalty size transferred
  return transferAmount * 4;
};

const calculateRegularCardValue = (card: Card, gameState: GameState, playerId: string): number => {
  // Basic card value with strategic modifiers
  let value = card.v;

  const playerHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));

  // Bonus for playing high-value cards when ahead
  if (playerHand.length < minOpponentCards) {
    value += card.v * 0.5;
  }

  return value;
};

const calculateSkipCardValue = (card: Card, gameState: GameState, playerId: string): number => {
  let value = card.v;

  const opponents = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));

  // High value if opponent is close to winning
  if (minOpponentCards <= 2) {
    value += 20;
  }

  // Bonus for potential skip chains
  const playerHand = gameState.players[playerId]?.hand || [];
  const skipCards = playerHand.filter(c => c.v === 8 || c.v === 11);
  if (skipCards.length > 1) {
    value += 10;
  }

  return value;
};

// Enhanced move validation that considers all possible follow-up actions
export const validateMoveSequence = (
  cards: Card[],
  gameState: GameState,
  playerId: string,
  requestedSuit?: string
): {
  isValid: boolean;
  sequence: PlayabilityResult[];
  totalValue: number;
  finalState: 'GAME_CONTINUES' | 'TURN_ENDS' | 'INVALID';
} => {
  const sequence: PlayabilityResult[] = [];
  let currentGameState = { ...gameState };
  let totalValue = 0;
  let currentCard = gameState.currentCard;
  let chosenSuit = gameState.chosenSuit;

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const isFirst = i === 0;
    const suitToUse = isFirst && requestedSuit ? requestedSuit : chosenSuit;

    const result = canPlayCardWithGuidance(card, currentGameState, playerId, suitToUse);
    sequence.push(result);

    if (!result.canPlay) {
      return {
        isValid: false,
        sequence,
        totalValue: 0,
        finalState: 'INVALID'
      };
    }

    totalValue += result.strategicValue;

    // Update state for next card
    currentCard = card;
    if (result.requiresSuitChoice && requestedSuit) {
      chosenSuit = requestedSuit;
    }

    // If this card ends the turn, no more cards can be played
    if (result.willEndTurn && i < cards.length - 1) {
      return {
        isValid: false,
        sequence,
        totalValue: 0,
        finalState: 'INVALID'
      };
    }
  }

  const lastResult = sequence[sequence.length - 1];
  const finalState = lastResult.willEndTurn ? 'TURN_ENDS' : 'GAME_CONTINUES';

  return {
    isValid: true,
    sequence,
    totalValue,
    finalState
  };
};

// AI decision helper that suggests the best action based on game state
export const getAIActionRecommendation = (
  playableCards: Card[],
  gameState: GameState,
  playerId: string
): {
  recommendedCard: Card | null;
  recommendedSuit?: string;
  reasoning: string;
  alternativeOptions: Array<{ card: Card; value: number; reason: string }>;
} => {
  if (playableCards.length === 0) {
    return {
      recommendedCard: null,
      reasoning: 'No playable cards available, must draw',
      alternativeOptions: []
    };
  }

  // Analyze each playable card
  const cardAnalyses = playableCards.map(card => {
    const result = canPlayCardWithGuidance(card, gameState, playerId);
    return {
      card,
      result,
      value: result.strategicValue
    };
  });

  // Sort by strategic value
  cardAnalyses.sort((a, b) => b.value - a.value);
  
  const bestCard = cardAnalyses[0];
  let recommendedSuit: string | undefined;
  let reasoning = `Playing ${bestCard.card.v} of ${bestCard.card.s}`;

  // Add specific reasoning based on action type
  switch (bestCard.result.nextActionType) {
    case NextActionType.CHOOSE_SUIT:
      if (bestCard.result.requiresSuitChoice) {
        recommendedSuit = selectOptimalSuitForAI(gameState, playerId);
        reasoning += ` and choosing ${recommendedSuit} suit for strategic advantage`;
      }
      break;
    
    case NextActionType.TRANSFER_PENALTY:
      reasoning += ` to transfer ${bestCard.result.penaltyCardsToTransfer} penalty cards to opponent`;
      break;
    
    case NextActionType.REDUCE_PENALTY:
      reasoning += ` to reduce penalty by drawing only ${bestCard.result.penaltyCardsToReduce} cards`;
      break;
    
    case NextActionType.SKIP_TURN:
      reasoning += ' to skip opponent\'s turn and maintain control';
      break;
    
    default:
      reasoning += ' for optimal hand management';
  }

  const alternativeOptions = cardAnalyses.slice(1, 4).map(analysis => ({
    card: analysis.card,
    value: analysis.value,
    reason: `${analysis.result.nextActionType} action with value ${analysis.value}`
  }));

  return {
    recommendedCard: bestCard.card,
    recommendedSuit,
    reasoning,
    alternativeOptions
  };
};

// Helper function to select optimal suit for AI
const selectOptimalSuitForAI = (gameState: GameState, playerId: string): string => {
  const playerHand = gameState.players[playerId]?.hand || [];
  const suitCounts = new Map<string, number>();
  const suitValues = new Map<string, number>();

  // Count cards and values by suit (excluding jokers and the ace being played)
  playerHand.forEach(card => {
    if (!['R', 'B'].includes(card.s) && card.v !== 15) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);
      suitValues.set(card.s, (suitValues.get(card.s) || 0) + card.v);
    }
  });

  // Find AI's strongest suit
  let bestSuit = 'H';
  let bestScore = 0;

  ['H', 'D', 'S', 'C'].forEach(suit => {
    const count = suitCounts.get(suit) || 0;
    const value = suitValues.get(suit) || 0;
    const score = count * 3 + value / 50; // Prioritize quantity over value

    if (score > bestScore) {
      bestScore = score;
      bestSuit = suit;
    }
  });

  return bestSuit;
};

// Utility function for checking if a specific action sequence is possible
export const canExecuteActionSequence = (
  actions: Array<{ card: Card; expectedAction: NextActionType }>,
  gameState: GameState,
  playerId: string
): boolean => {
  let currentState = { ...gameState };
  
  for (const action of actions) {
    const result = canPlayCardWithGuidance(action.card, currentState, playerId);
    
    if (!result.canPlay || result.nextActionType !== action.expectedAction) {
      return false;
    }
    
    // Update state simulation would go here
    // For now, we just check if each step is valid
  }
  
  return true;
};