// Refactored Matatu AI Implementation - Leveraging Rules File for All Validation
// Simplified by removing duplicate validation and relying on getNextAction

import { getNextAction, NextActionType } from '../../../rules/rules';
import { ActionCardType,ActionCard, AIMove, Card, GameState } from '../types';

const PENALTY_VALUES = [2, 3, 50];
const JOKER_SUITS = ['R', 'B'];
const SKIP_VALUES = [8, 11];
const ACE_VALUE = 15;
const NORMAL_CARD_VALUES = [3, 4, 5, 6, 7, 9, 10, 12, 13]; // Normal cards excluding 8, 11 (skips), 2, 3 (penalties), 15 (ace)

// AI Configuration
const AI_CONFIG = {
  errorRate: 0.01,
  bluffFrequency: 0.35,
  lookaheadDepth: 5,
  riskTolerance: 0.9,
};

// Enhanced scoring weights
const SCORING_WEIGHTS = {
  handReduction: 10,
  comboSetup: 15,
  opponentDisruption: 25,
  finishingPotential: 30,
  valueReduction: 8,
  skipChainPotential: 20,
  aceControlValue: 18,
  penaltyNeutralization: 35,
  actionTypeBonus: {
    [NextActionType.CHOOSE_SUIT]: 15,
    [NextActionType.TRANSFER_PENALTY]: 30,
    [NextActionType.REDUCE_PENALTY]: 20,
    [NextActionType.SKIP_TURN]: 25,
    [NextActionType.END_TURN]: 5,
    [NextActionType.INVALID_MOVE]: -100,
  },
};

// Utility functions
const isJoker = (card: Card): boolean => JOKER_SUITS.includes(card.s);
const isPenaltyCard = (card: Card): boolean => PENALTY_VALUES.includes(card.v) || isJoker(card);
const isSkipCard = (card: Card): boolean => SKIP_VALUES.includes(card.v);
const isAce = (card: Card): boolean => card.v === ACE_VALUE;
const isAceOfSpades = (card: Card): boolean => card.v === ACE_VALUE && card.s === 'S';
const isNormalCard = (card: Card): boolean => NORMAL_CARD_VALUES.includes(card.v);

// Core validation using rules file
const canPlayCard = (card: Card, gameState: GameState): { canPlay: boolean; result: any } => {
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: card,
    selectedSuit: gameState.chosenSuit,
    isPenaltyActive: gameState.activePenaltyCount > 0,
    currentPenaltyCount: gameState.activePenaltyCount,
    nextPlayerPenaltyCount: 0,
  });

  return {
    canPlay: result.valid && result.type !== NextActionType.INVALID_MOVE,
    result
  };
};

// Simplified card evaluation using rules file results - Enhanced for normal card prioritization
// Simplified card evaluation using rules file results - Enhanced for normal card prioritization
const evaluateCard = (card: Card, gameState: GameState, playerId: string): number => {
  const { canPlay, result } = canPlayCard(card, gameState);
  
  if (!canPlay) return -1000;

  const phase = getGamePhase(gameState, playerId);
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== playerId)
    .map(([, player]) => player);
  const minOpponentCards = Math.min(...opponents.map((p) => p.hand.length));

  let score = SCORING_WEIGHTS.handReduction; // Base score for playing a card

  // HIGHEST PRIORITY: Normal cards get massive bonus, especially high-value ones
  if (isNormalCard(card)) {
    // Base bonus for being a normal card
    score += 100;
    
    // Higher value normal cards get significantly higher priority
    const normalCardBonus = (card.v / 13) * 150; // Scale 0-150 based on card value
    score += normalCardBonus;
    
    // Extra bonus for getting rid of high-value cards early
    if (card.v >= 10) {
      score += 75; // Additional bonus for 10, 12, 13
    }
    
    // In early/mid game, prioritize normal cards even more aggressively
    if (phase === 'EARLY' || phase === 'MID') {
      score += 50;
      if (card.v >= 10) {
        score += 50; // Extra bonus in early/mid game for high values
      }
    }
  } else {
    // PENALTY for special cards unless they're strategically needed
    score -= 50;
    
    // Only give bonuses to special cards in specific strategic situations
    if (isAce(card)) {
      // Ace of Spades gets bonus only during penalties
      if (isAceOfSpades(card) && gameState.activePenaltyCount > 0) {
        score += SCORING_WEIGHTS.aceControlValue;
      }
      // Regular aces get bonus only in late game or for suit control when needed
      else if (phase === 'LATE' || aiHand.length <= 3) {
        score += SCORING_WEIGHTS.aceControlValue * 0.5;
      }
      // Otherwise, aces get penalty for being special cards
    }
    
    if (isPenaltyCard(card) && !isAce(card)) {
      // Penalty cards only get bonus during active penalties
      if (gameState.activePenaltyCount > 0) {
        score += SCORING_WEIGHTS.penaltyNeutralization;
      }
    }
    
    if (isSkipCard(card)) {
      // Skip cards only get bonus in late game or against opponents with few cards
      if (minOpponentCards <= 3 || phase === 'LATE') {
        score += SCORING_WEIGHTS.skipChainPotential;
      }
    }
  }

  // Action type bonus from rules (reduced for special cards)
  const actionBonus = SCORING_WEIGHTS.actionTypeBonus[result.type] || 0;
  if (isNormalCard(card)) {
    score += actionBonus;
  } else {
    score += actionBonus * 0.5; // Reduced bonus for special cards
  }

  // Strategic bonuses based on game state (only for special cards when appropriate)
  if (!isNormalCard(card)) {
    if (result.type === NextActionType.TRANSFER_PENALTY) {
      score += (result.penaltyCards || 0) * 5;
    }

    if (result.type === NextActionType.REDUCE_PENALTY) {
      score += (result.drawCards || 0) * 3;
    }

    if (result.type === NextActionType.SKIP_TURN) {
      score += minOpponentCards <= 2 ? SCORING_WEIGHTS.opponentDisruption * 2 : SCORING_WEIGHTS.skipChainPotential;
    }
  }

  // Finishing potential
  if (aiHand.length === 1) {
    score += SCORING_WEIGHTS.finishingPotential * 2;
  }

  // Phase-specific adjustments for normal cards
  if (isNormalCard(card)) {
    if (phase === 'EARLY') {
      score += SCORING_WEIGHTS.handReduction * 1.5;
      // In early game, prioritize getting rid of high-value normal cards even more
      if (card.v >= 10) {
        score += 100;
      }
    } else if (phase === 'LATE') {
      score += SCORING_WEIGHTS.finishingPotential;
      // In late game, still prioritize high-value normal cards
      if (card.v >= 10) {
        score += 50;
      }
    }
  }

  return score;
};

// Enhanced drawing logic using rules validation - Fixed for test compatibility
const drawAndPlaySequence = (
  gameState: GameState,
  playerId: string,
  maxDraws: number = 20
): ActionCard[] => {
  const actions: ActionCard[] = [];
  let deckIndex = 0;
  let currentState = { ...gameState };
  let playerHand = [...gameState.players[playerId].hand];
  let continueTurn = true;

  while (continueTurn && deckIndex < maxDraws && deckIndex < gameState.deck.length) {
    continueTurn = false;

    // First check if any card in current hand can be played
    const playableCard = findBestPlayableCard(playerHand, currentState, playerId);
    
    if (playableCard) {
      // Play the card
      actions.push({ type: 'PLAY', v: playableCard.v, s: playableCard.s });
      
      // Get the action result from rules
      const actionResult = getNextAction({
        prevCard: currentState.currentCard,
        playedCard: playableCard,
        selectedSuit: currentState.chosenSuit,
        isPenaltyActive: currentState.activePenaltyCount > 0,
        currentPenaltyCount: currentState.activePenaltyCount,
        nextPlayerPenaltyCount: 0,
      });

      // Update game state based on rules result
      currentState.currentCard = playableCard;
      playerHand = playerHand.filter(c => !(c.v === playableCard.v && c.s === playableCard.s));
      
      // Handle suit choice for Aces
      if (actionResult.type === NextActionType.CHOOSE_SUIT) {
        currentState.chosenSuit = selectOptimalSuit(gameState, playerId);
      }

      // Update penalty count based on rules result
      if (actionResult.nextPlayerPenaltyCount !== undefined) {
        currentState.activePenaltyCount = actionResult.nextPlayerPenaltyCount;
      }

      // Check if turn should continue (skip cards in certain conditions)
      if (actionResult.type === NextActionType.SKIP_TURN && currentState.activePenaltyCount === 0) {
        continueTurn = true; // Skip cards can continue when no penalty
      } else {
        continueTurn = false; // Most other actions end the sequence
      }
    } else {
      // No playable cards, draw one
      if (deckIndex >= gameState.deck.length) break;
      
      const drawnCard = gameState.deck[deckIndex++];
      actions.push({ type: 'DRAW', v: drawnCard.v, s: drawnCard.s });
      playerHand.push(drawnCard);

      // Check if drawn card can be played immediately
      const { canPlay, result } = canPlayCard(drawnCard, currentState);
      if (canPlay) {
        // Play the drawn card immediately
        actions.push({ type: 'PLAY', v: drawnCard.v, s: drawnCard.s });
        
        // Update state after playing drawn card
        currentState.currentCard = drawnCard;
        playerHand = playerHand.filter(c => !(c.v === drawnCard.v && c.s === drawnCard.s));

        // Handle suit choice for drawn Aces
        if (result.type === NextActionType.CHOOSE_SUIT) {
          currentState.chosenSuit = selectOptimalSuit(gameState, playerId);
        }

        // Update penalty count
        if (result.nextPlayerPenaltyCount !== undefined) {
          currentState.activePenaltyCount = result.nextPlayerPenaltyCount;
        }

        // Check if turn should continue after playing drawn card
        if (result.type === NextActionType.SKIP_TURN && currentState.activePenaltyCount === 0) {
          continueTurn = true;
        } else {
          continueTurn = false;
        }
      } else {
        // Drawn card cannot be played, stop drawing
        break;
      }
    }
  }

  return actions;
};

// Find best playable card using rules validation
const findBestPlayableCard = (hand: Card[], gameState: GameState, playerId: string): Card | null => {
  const playableCards = hand.filter(card => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableCards.length === 0) return null;

  // Score and select best card
  const scoredCards = playableCards.map(card => ({
    card,
    score: evaluateCard(card, gameState, playerId)
  }));

  scoredCards.sort((a, b) => b.score - a.score);
  return scoredCards[0].card;
};

// Handle penalty situations using rules
const handlePenaltyMove = (gameState: GameState, playerId: string): AIMove | null => {
  if (gameState.activePenaltyCount === 0) return null;

  const hand = gameState.players[playerId].hand;

  // Check for Ace of Spades (master card)
  const aceOfSpades = hand.find(card => isAceOfSpades(card));
  if (aceOfSpades) {
    const { canPlay, result } = canPlayCard(aceOfSpades, gameState);
    if (canPlay && result.type === NextActionType.END_TURN) {
      return {
        cards: [{ type: 'PLAY', v: aceOfSpades.v, s: aceOfSpades.s }],
        reasoning: `Ace of Spades neutralizes ${gameState.activePenaltyCount} penalty cards`,
        confidence: 0.95,
        expectedOutcome: NextActionType.END_TURN,
      };
    }
  }

  // Find penalty cards that can help
  const penaltyCards = hand.filter(card => isPenaltyCard(card));
  let bestCard: Card | null = null;
  let bestResult: any = null;
  let bestScore = -1;

  for (const card of penaltyCards) {
    const { canPlay, result } = canPlayCard(card, gameState);
    if (canPlay && (result.type === NextActionType.REDUCE_PENALTY || 
                    result.type === NextActionType.TRANSFER_PENALTY)) {
      const score = evaluateCard(card, gameState, playerId);
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
        bestResult = result;
      }
    }
  }

  if (bestCard && bestResult) {
    const cards: ActionCard[] = [{ type: 'PLAY', v: bestCard.v, s: bestCard.s }];
    
    // If reducing penalty, draw remaining cards
    if (bestResult.type === NextActionType.REDUCE_PENALTY && bestResult.drawCards > 0) {
      for (let i = 0; i < bestResult.drawCards && i < gameState.deck.length; i++) {
        const drawnCard = gameState.deck[i];
        cards.push({ type: 'DRAW', v: drawnCard.v, s: drawnCard.s });
      }
    }

    return {
      cards,
      reasoning: bestResult.message,
      confidence: 0.8,
      expectedOutcome: bestResult.type,
    };
  }

  // Must draw penalty cards
  const drawActions: ActionCard[] = [];
  for (let i = 0; i < gameState.activePenaltyCount && i < gameState.deck.length; i++) {
    const drawnCard = gameState.deck[i];
    drawActions.push({ type: 'DRAW', v: drawnCard.v, s: drawnCard.s });
  }

  return {
    cards: drawActions,
    reasoning: `Drawing ${gameState.activePenaltyCount} penalty cards`,
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN,
  };
};

// Plan skip chain strategy
const planSkipChain = (gameState: GameState, playerId: string): AIMove | null => {
  const hand = gameState.players[playerId].hand;
  const skipCards = hand.filter(card => isSkipCard(card));
  
  if (skipCards.length === 0) return null;

  // Find best skip card using rules
  let bestCard: Card | null = null;
  let bestScore = -1;

  for (const card of skipCards) {
    const { canPlay, result } = canPlayCard(card, gameState);
    if (canPlay && result.type === NextActionType.SKIP_TURN) {
      const score = evaluateCard(card, gameState, playerId);
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
  }

  if (!bestCard) return null;

  const cards: ActionCard[] = [{ type: 'PLAY', v: bestCard.v, s: bestCard.s }];

  // Simulate state after skip and check for follow-up plays
  const remainingHand = hand.filter(c => !(c.v === bestCard.v && c.s === bestCard.s));
  const simulatedState = {
    ...gameState,
    currentCard: bestCard,
    chosenSuit: undefined,
    players: {
      ...gameState.players,
      [playerId]: { ...gameState.players[playerId], hand: remainingHand }
    }
  };

  const followUpCard = findBestPlayableCard(remainingHand, simulatedState, playerId);
  if (followUpCard) {
    cards.push({ type: 'PLAY', v: followUpCard.v, s: followUpCard.s });
  } else {
    // Use draw-and-play if no immediate follow-up
    const drawActions = drawAndPlaySequence(simulatedState, playerId, 5);
    cards.push(...drawActions);
  }

  return {
    cards,
    reasoning: `Skip turn with ${bestCard.v} of ${bestCard.s}`,
    confidence: 0.85,
    expectedOutcome: NextActionType.SKIP_TURN,
  };
};

// Plan Ace strategy using rules
const planAceStrategy = (gameState: GameState, playerId: string): AIMove | null => {
  const hand = gameState.players[playerId].hand;
  const aces = hand.filter(card => isAce(card));
  
  if (aces.length === 0) return null;

  // Prioritize Ace of Spades for penalty situations
  if (gameState.activePenaltyCount > 0) {
    const aceOfSpades = aces.find(ace => isAceOfSpades(ace));
    if (aceOfSpades) {
      const { canPlay, result } = canPlayCard(aceOfSpades, gameState);
      if (canPlay && result.type === NextActionType.END_TURN) {
        return {
          cards: [{ type: 'PLAY', v: aceOfSpades.v, s: aceOfSpades.s }],
          reasoning: 'Ace of Spades neutralizes penalty',
          confidence: 0.95,
          expectedOutcome: NextActionType.END_TURN,
        };
      }
    }
  }

  // Find best Ace for suit control
  let bestAce: Card | null = null;
  let bestScore = -1;

  for (const ace of aces) {
    const { canPlay, result } = canPlayCard(ace, gameState);
    if (canPlay) {
      const score = evaluateCard(ace, gameState, playerId);
      if (score > bestScore) {
        bestScore = score;
        bestAce = ace;
      }
    }
  }

  if (!bestAce) return null;

  const { result } = canPlayCard(bestAce, gameState);
  let newSuit: string | undefined;

  if (result.type === NextActionType.CHOOSE_SUIT) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  return {
    cards: [{ type: 'PLAY', v: bestAce.v, s: bestAce.s }],
    newSuit,
    reasoning: `Ace strategy${newSuit ? ` - selecting ${newSuit}` : ''}`,
    confidence: 0.8,
    expectedOutcome: result.type,
  };
};

// Regular move selection using rules validation - Fixed for proper draw-and-play behavior
const selectRegularMove = (gameState: GameState, playerId: string): AIMove => {
  const hand = gameState.players[playerId].hand;
  
  // Find all playable cards using rules
  const playableCards = hand.filter(card => {
    const { canPlay } = canPlayCard(card, gameState);
    return canPlay;
  });

  if (playableCards.length > 0) {
    // Score each card and select best
    const scoredCards = playableCards.map(card => ({
      card,
      score: evaluateCard(card, gameState, playerId)
    }));

    // Add slight randomization for unpredictability
    const shouldMakeError = Math.random() < AI_CONFIG.errorRate;
    if (shouldMakeError && scoredCards.length > 1) {
      scoredCards.sort((a, b) => b.score - a.score);
      return createMoveFromCard(scoredCards[1].card, gameState, playerId);
    }

    scoredCards.sort((a, b) => b.score - a.score);
    return createMoveFromCard(scoredCards[0].card, gameState, playerId);
  }

  // No playable cards - draw and play sequence
  const drawActions = drawAndPlaySequence(gameState, playerId);
  
  // Check if any Ace was played in the sequence for suit selection
  let newSuit: string | undefined;
  const lastPlayAction = drawActions.filter(action => action.type === 'PLAY').pop();
  if (lastPlayAction && lastPlayAction.v === ACE_VALUE) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  // Determine expected outcome based on actions
  let expectedOutcome = NextActionType.END_TURN;
  if (newSuit) {
    expectedOutcome = NextActionType.CHOOSE_SUIT;
  } else if (drawActions.some(action => action.type === 'PLAY' && isPenaltyCard({ v: action.v, s: action.s }))) {
    expectedOutcome = NextActionType.TRANSFER_PENALTY;
  }

  return {
    cards: drawActions.length > 0 ? drawActions : [{ type: 'DRAW', v: 2, s: 'H', count: 1 }],
    newSuit,
    reasoning: 'No playable cards - drawing and playing matching cards',
    confidence: 0.5,
    expectedOutcome,
  };
};

// Create move from selected card using rules
const createMoveFromCard = (card: Card, gameState: GameState, playerId: string): AIMove => {
  const { result } = canPlayCard(card, gameState);
  const cards: ActionCard[] = [{ type: 'PLAY', v: card.v, s: card.s }];
  
  let newSuit: string | undefined;
  if (result.type === NextActionType.CHOOSE_SUIT) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  // Handle skip cards with potential follow-up
  if (result.type === NextActionType.SKIP_TURN) {
    const remainingHand = gameState.players[playerId].hand.filter(
      c => !(c.v === card.v && c.s === card.s)
    );

    const simulatedState = {
      ...gameState,
      currentCard: card,
      chosenSuit: undefined,
      players: {
        ...gameState.players,
        [playerId]: { ...gameState.players[playerId], hand: remainingHand }
      }
    };

    const followUp = findBestPlayableCard(remainingHand, simulatedState, playerId);
    if (followUp) {
      cards.push({ type: 'PLAY', v: followUp.v, s: followUp.s });
    } else {
      const drawActions = drawAndPlaySequence(simulatedState, playerId, 3);
      cards.push(...drawActions);
    }
  }

  return {
    cards,
    newSuit,
    reasoning: result.message + (newSuit ? ` - selecting ${newSuit}` : ''),
    confidence: 0.8,
    expectedOutcome: result.type,
  };
};

// Optimal suit selection
const selectOptimalSuit = (gameState: GameState, playerId: string): string => {
  const hand = gameState.players[playerId].hand;
  const suitCounts = new Map<string, number>();

  // Count non-joker, non-ace cards by suit
  hand.forEach(card => {
    if (!JOKER_SUITS.includes(card.s) && card.v !== ACE_VALUE) {
      suitCounts.set(card.s, (suitCounts.get(card.s) || 0) + 1);
    }
  });

  // Find suit with most cards
  let bestSuit = 'H';
  let maxCount = 0;

  ['H', 'D', 'S', 'C'].forEach(suit => {
    const count = suitCounts.get(suit) || 0;
    if (count > maxCount) {
      maxCount = count;
      bestSuit = suit;
    }
  });

  return bestSuit;
};

// Game phase detection
const getGamePhase = (gameState: GameState, playerId: string): 'EARLY' | 'MID' | 'LATE' => {
  const aiHand = gameState.players[playerId]?.hand || [];
  const opponents = Object.values(gameState.players)
    .filter(p => p !== gameState.players[playerId]);
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));

  if (aiHand.length > 10 || minOpponentCards > 10) return 'EARLY';
  if (aiHand.length <= 3 || minOpponentCards <= 3) return 'LATE';
  return 'MID';
};

// Emergency disruption for close games
const planEmergencyDisruption = (gameState: GameState, playerId: string): AIMove | null => {
  const opponents = Object.values(gameState.players)
    .filter(p => p !== gameState.players[playerId]);
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));

  if (minOpponentCards > 2) return null;

  // Try skip cards first for disruption
  const skipMove = planSkipChain(gameState, playerId);
  if (skipMove) return skipMove;

  // Try Aces for suit control
  const aceMove = planAceStrategy(gameState, playerId);
  if (aceMove) return aceMove;

  return null;
};

// Main decision engine
const makeAIDecision = (gameState: GameState, playerId: string): AIMove => {
  // 1. Handle active penalties
  const penaltyMove = handlePenaltyMove(gameState, playerId);
  if (penaltyMove) return penaltyMove;

  // 2. Emergency disruption
  const emergencyMove = planEmergencyDisruption(gameState, playerId);
  if (emergencyMove) return emergencyMove;

  // 3. Skip chain opportunities
  const opponents = Object.values(gameState.players)
    .filter(p => p !== gameState.players[playerId]);
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));
  
  if (minOpponentCards <= 4 || getGamePhase(gameState, playerId) === 'LATE') {
    const skipMove = planSkipChain(gameState, playerId);
    if (skipMove) return skipMove;
  }

  // 4. Ace strategy
  const aceMove = planAceStrategy(gameState, playerId);
  if (aceMove && shouldUseAce(gameState, playerId)) return aceMove;

  // 5. Regular move selection
  return selectRegularMove(gameState, playerId);
};

// Ace usage decision
const shouldUseAce = (gameState: GameState, playerId: string): boolean => {
  const phase = getGamePhase(gameState, playerId);
  const hand = gameState.players[playerId].hand;
  
  return (
    gameState.activePenaltyCount > 0 ||
    phase === 'LATE' ||
    hand.length <= 5
  );
};

// Create move data for game engine - Fixed penalty calculation
const createMoveData = (gameState: GameState, aiMove: AIMove, playerId: string): MoveData => {
  const opponentId = Object.keys(gameState.players).find(id => id !== playerId) || 'opponent';
  
  // Calculate new penalty count based on the actual cards played
  let newPenaltyCount = 0;
  
  // Check the last played card to determine penalty outcome
  const playActions = aiMove.cards.filter(card => card.type === 'PLAY');
  if (playActions.length > 0) {
    const lastPlayedCard = playActions[playActions.length - 1];
    
    // Use rules to determine the penalty outcome
    const actionResult = getNextAction({
      prevCard: gameState.currentCard,
      playedCard: { v: lastPlayedCard.v, s: lastPlayedCard.s },
      selectedSuit: aiMove.newSuit,
      isPenaltyActive: gameState.activePenaltyCount > 0,
      currentPenaltyCount: gameState.activePenaltyCount,
      nextPlayerPenaltyCount: 0,
    });

    // Use the penalty count from rules result
    if (actionResult.nextPlayerPenaltyCount !== undefined) {
      newPenaltyCount = actionResult.nextPlayerPenaltyCount;
    }
  }

  return {
    gameId: gameState.gameId,
    from: playerId,
    to: opponentId,
    cards: aiMove.cards,
    newSuit: aiMove.newSuit,
    activePenaltyCount: newPenaltyCount,
  };
};

// Thinking time calculation
const calculateThinkingTime = (gameState: GameState): number => {
  const hand = gameState.players[gameState.currentTurn]?.hand || [];
  const complexity = hand.length / 20 + (gameState.activePenaltyCount > 0 ? 0.5 : 0);
  const phase = getGamePhase(gameState, gameState.currentTurn);
  
  const baseTime = 1000;
  const complexityTime = complexity * 500;
  const phaseMultiplier = phase === 'LATE' ? 1.5 : 1;
  const randomVariation = Math.random() * 1000;

  return Math.min(baseTime + complexityTime * phaseMultiplier + randomVariation, 4000);
};

// Main AI function
export const handleAIMove = async (gameState: GameState): Promise<MoveData> => {
  const aiPlayerId = gameState.currentTurn;

  if (!gameState.players[aiPlayerId]) {
    throw new Error(`Invalid AI player ID: ${aiPlayerId}`);
  }

  // Simulate thinking time
  const thinkingTime = calculateThinkingTime(gameState);
  await new Promise(resolve => setTimeout(resolve, thinkingTime));

  // Make AI decision using rules-based approach
  const aiMove = makeAIDecision(gameState, aiPlayerId);
  
  // Create and return move data
  return createMoveData(gameState, aiMove, aiPlayerId);
};

// Game assessment for debugging
export const getGameAssessment = (gameState: GameState): {
  phase: string;
  winProbability: number;
  threatLevel: number;
  strategy: string;
} => {
  const aiPlayerId = gameState.currentTurn;
  const aiHand = gameState.players[aiPlayerId]?.hand || [];
  const opponents = Object.entries(gameState.players)
    .filter(([id]) => id !== aiPlayerId)
    .map(([, player]) => player);

  const phase = getGamePhase(gameState, aiPlayerId);
  const minOpponentCards = Math.min(...opponents.map(p => p.hand.length));
  const aiCards = aiHand.length;

  const specialCards = aiHand.filter(card => 
    isSkipCard(card) || isAce(card) || isPenaltyCard(card)
  ).length;

  let winProbability = 0.5;
  if (aiCards < minOpponentCards) winProbability += 0.2;
  else if (aiCards > minOpponentCards + 2) winProbability -= 0.2;
  
  winProbability += (specialCards / Math.max(aiCards, 1)) * 0.3;

  const threatLevel = minOpponentCards <= 2 ? 0.9 : minOpponentCards <= 5 ? 0.5 : 0.2;
  const strategy = threatLevel > 0.7 ? 'DEFENSIVE' : winProbability > 0.7 ? 'OFFENSIVE' : 'BALANCED';

  return {
    phase,
    winProbability: Math.max(0.1, Math.min(0.9, winProbability)),
    threatLevel,
    strategy,
  };
};

// Advanced combo analysis for compatibility with existing tests
interface ComboSequence {
  cards: Card[];
  probability: number;
  value: number;
  finishingPotential: number;
  actionTypes: NextActionType[];
}

export const analyzeAdvancedCombos = (
  hand: Card[],
  gameState: GameState,
): {
  skipChains: ComboSequence[];
  penaltyStacks: ComboSequence[];
  suitRuns: ComboSequence[];
  finishingSequences: ComboSequence[];
} => {
  const playerId = gameState.currentTurn;
  const skipChains: ComboSequence[] = [];
  const penaltyStacks: ComboSequence[] = [];
  const suitRuns: ComboSequence[] = [];
  const finishingSequences: ComboSequence[] = [];

  // Analyze skip chains
  const skipCards = hand.filter(card => isSkipCard(card));
  if (skipCards.length >= 2) {
    const actionTypes: NextActionType[] = [];
    let totalValue = 0;

    const validSkips = skipCards.filter(card => {
      const { canPlay, result } = canPlayCard(card, gameState);
      if (canPlay && result.type === NextActionType.SKIP_TURN) {
        actionTypes.push(result.type);
        totalValue += evaluateCard(card, gameState, playerId);
        return true;
      }
      return false;
    });

    if (validSkips.length >= 2) {
      skipChains.push({
        cards: validSkips,
        probability: 0.8,
        value: totalValue,
        finishingPotential: validSkips.length >= 3 ? 90 : 60,
        actionTypes,
      });
    }
  }

  // Analyze penalty stacks
  const penaltyCards = hand.filter(card => isPenaltyCard(card));
  if (penaltyCards.length >= 2) {
    const actionTypes: NextActionType[] = [];
    let totalValue = 0;

    const validPenalties = penaltyCards.filter(card => {
      const { canPlay, result } = canPlayCard(card, gameState);
      if (canPlay && (result.type === NextActionType.TRANSFER_PENALTY || 
                      result.type === NextActionType.REDUCE_PENALTY)) {
        actionTypes.push(result.type);
        totalValue += evaluateCard(card, gameState, playerId);
        return true;
      }
      return false;
    });

    if (validPenalties.length >= 2) {
      penaltyStacks.push({
        cards: validPenalties,
        probability: 0.7,
        value: totalValue,
        finishingPotential: 20,
        actionTypes,
      });
    }
  }

  // Analyze suit runs
  ['H', 'D', 'S', 'C'].forEach(suit => {
    const suitCards = hand.filter(card => card.s === suit).sort((a, b) => a.v - b.v);
    if (suitCards.length >= 3) {
      const actionTypes: NextActionType[] = [];
      let totalValue = 0;

      const validSuitCards = suitCards.filter(card => {
        const { canPlay, result } = canPlayCard(card, gameState);
        if (canPlay) {
          actionTypes.push(result.type);
          totalValue += evaluateCard(card, gameState, playerId);
          return true;
        }
        return false;
      });

      if (validSuitCards.length >= 3) {
        suitRuns.push({
          cards: validSuitCards,
          probability: 0.6,
          value: totalValue,
          finishingPotential: validSuitCards.length >= 5 ? 70 : 40,
          actionTypes,
        });
      }
    }
  });

  // Analyze finishing sequences
  if (hand.length <= 5) {
    const playableCards = hand.filter(card => {
      const { canPlay } = canPlayCard(card, gameState);
      return canPlay;
    });

    if (playableCards.length >= hand.length - 1) {
      const actionTypes = playableCards.map(card => {
        const { result } = canPlayCard(card, gameState);
        return result.type;
      });

      finishingSequences.push({
        cards: playableCards,
        probability: 0.8,
        value: SCORING_WEIGHTS.finishingPotential * 2,
        finishingPotential: 100,
        actionTypes,
      });
    }
  }

  return {
    skipChains: skipChains.sort((a, b) => b.value - a.value),
    penaltyStacks: penaltyStacks.sort((a, b) => b.value - a.value),
    suitRuns: suitRuns.sort((a, b) => b.value - a.value),
    finishingSequences: finishingSequences.sort((a, b) => b.finishingPotential - a.finishingPotential),
  };
};



// normarl cards should be  played first also normal cards with higer value must be played first
// special cards should be played atlast only when required here { v: 13, s: 'H' } must be played instead of  { v: 15, s: 'H' } since special cars are penaltycards[2,3,50] turnskipping cards [8,11]

// test.only('should play a high value normal cards first', async () => {
//  const gameState = createGameState({
//  players: {
//  ai_player: {
//  hand: [{ v: 9, s: 'H' },{ v: 4, s: 'H' },{ v: 13, s: 'H' },{ v: 15, s: 'H' }], (consecutive value, same suit)
//  penaltyCount: 0,
//  isReady: true,
//  score: 0,
//  },
//  human_player: {
//  hand: Array(5).fill({ v: 4, s: 'D' }),
//  penaltyCount: 0,
//  isReady: true,
//  score: 0,
//  },
//  },
//  currentCard: { v: 6, s: 'H' },
//  playedCards: [{ v: 6, s: 'H' }],
//  });
// const move = await handleAIMove(gameState);
//  expect(move.cards).toHaveLength(1);
//  expect(move.cards[0].type).toBe('PLAY');
//  expect(move.cards[0].v).toBe(13);
//  expect(move.cards[0].s).toBe('H');
//  });
