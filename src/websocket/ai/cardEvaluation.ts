import { CardType, GameState, CardEvaluation, GamePhase, OpponentModel, Suit, SimulationResult } from '../types';
import { isNormalCard, isControlCard, isHighValueCard, isSkipCard, isMasterCard, isCuttingCard, getCardValue, calculateHandValue, isPenaltyDefenseCard } from './cardUtils';
import { analyzeSkipCombo } from './playStrategies';
import { getNextAction } from '../../../rules/rules';

// Enhanced helper function to detect skip combo scenarios
const analyzeSkipCardStrategy = (
  aiHand: CardType[],
  gameState: GameState
): {
  shouldPlayNormalFirst: boolean;
  canSkipComboCompletelyFinish: boolean;
  normalCardToPlay: CardType | null;
  skipComboDetails: {
    matchingSkips: CardType[];
    totalSkips: number;
    canClearHand: boolean;
    hasValidFollowUp: boolean;
  };
} => {
  // Get all playable cards
  const playableCards = aiHand.filter(c => {
    const result = getNextAction({
      prevCard: gameState.currentCard,
      playedCard: c,
      isPenaltyActive: (gameState.activePenaltyCount || 0) > 0,
      selectedSuit: gameState.chosenSuit,
      currentPenaltyCount: gameState.activePenaltyCount || 0,
      nextPlayerPenaltyCount: 0,
    });
    return result.valid;
  });
  
  const skipCards = playableCards.filter(isSkipCard);
  const normalCards = playableCards.filter(isNormalCard);
  
  // If no skip cards or no normal cards, no special logic needed
  if (skipCards.length === 0 || normalCards.length === 0) {
    return {
      shouldPlayNormalFirst: false,
      canSkipComboCompletelyFinish: false,
      normalCardToPlay: null,
      skipComboDetails: {
        matchingSkips: [],
        totalSkips: skipCards.length,
        canClearHand: false,
        hasValidFollowUp: false
      }
    };
  }
  
  // Find matching skip cards (same value)
  const skipValues = [...new Set(skipCards.map(c => c.v))];
  let bestMatchingSkips: CardType[] = [];
  
  for (const skipValue of skipValues) {
    const matchingSkips = skipCards.filter(c => c.v === skipValue);
    if (matchingSkips.length > bestMatchingSkips.length) {
      bestMatchingSkips = matchingSkips;
    }
  }
  
  // Check if playing all matching skips can completely clear the hand
  const canSkipComboCompletelyFinish = bestMatchingSkips.length >= aiHand.length;
  
  // Check if there are valid follow-up cards after playing all matching skips
  const remainingAfterSkips = aiHand.filter(card => 
    !bestMatchingSkips.some(skip => skip.v === card.v && skip.s === card.s)
  );
  
  const hasValidFollowUp = remainingAfterSkips.some(card => {
    // A follow-up card is valid if it's a normal card, control card, or can be played after skips
    return isNormalCard(card) || isControlCard(card) || 
           card.s === bestMatchingSkips[0]?.s || // Same suit as skip
           ['R', 'B'].includes(card.s); // Jokers
  });
  
  // UPDATED LOGIC: Only play normal first if:
  // 1. There are multiple matching skips (2+)
  // 2. Skip combo cannot completely finish the game
  // 3. There's no valid follow-up after the skips (would end on skip alone)
  const shouldPlayNormalFirst = bestMatchingSkips.length >= 2 && 
                               !canSkipComboCompletelyFinish && 
                               !hasValidFollowUp;
  
  // Select the best normal card to play (lowest value for setup)
  const normalCardToPlay = shouldPlayNormalFirst ? 
    normalCards.sort((a, b) => a.v - b.v)[0] : null;
  
  return {
    shouldPlayNormalFirst,
    canSkipComboCompletelyFinish,
    normalCardToPlay,
    skipComboDetails: {
      matchingSkips: bestMatchingSkips,
      totalSkips: skipCards.length,
      canClearHand: canSkipComboCompletelyFinish,
      hasValidFollowUp
    }
  };
};

export const simulateCardPlay = (
  card: CardType,
  gameState: GameState,
  aiPlayerId: string,
  depth: number = 1
): SimulationResult => {
  if (depth <= 0) {
    return {
      finalHandSize: gameState.players[aiPlayerId].hand.length,
      finalHandValue: calculateHandValue(gameState.players[aiPlayerId].hand),
      opponentPenalty: 0,
      winProbability: 0.5,
      riskLevel: 'MEDIUM',
      vulnerabilityScore: 50
    };
  }
  
  const aiHand = gameState.players[aiPlayerId].hand;
  const afterPlayHand = aiHand.filter(c => c !== card);
  const afterPlayHandValue = calculateHandValue(afterPlayHand);
  
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: card,
    isPenaltyActive: (gameState.activePenaltyCount || 0) > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
  });
  
  let opponentPenalty = 0;
  if (result.type === 'TRANSFER_PENALTY') {
    opponentPenalty = result.nextPlayerPenaltyCount;
  }
  
  let vulnerabilityScore = 0;
  
  const remainingControlCards = afterPlayHand.filter(isControlCard).length;
  if (remainingControlCards === 0 && afterPlayHand.length > 1) {
    vulnerabilityScore += 30;
  }
  
  const averageRemainingValue = afterPlayHand.length > 0 ? 
    afterPlayHandValue / afterPlayHand.length : 0;
  if (averageRemainingValue > 10) {
    vulnerabilityScore += 20;
  }
  
  let winProbability = 0.5;
  if (afterPlayHand.length === 0) {
    winProbability = 1.0;
  } else if (afterPlayHand.length === 1) {
    winProbability = 0.8;
  } else if (afterPlayHand.length <= 3 && remainingControlCards > 0) {
    winProbability = 0.7;
  }
  
  let riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' = 'MEDIUM';
  if (vulnerabilityScore > 40) riskLevel = 'HIGH';
  else if (vulnerabilityScore < 20) riskLevel = 'LOW';
  
  return {
    finalHandSize: afterPlayHand.length,
    finalHandValue: afterPlayHandValue,
    opponentPenalty,
    winProbability,
    riskLevel,
    vulnerabilityScore
  };
};

export const evaluateCardStrategically = (
    card: CardType,
    gameState: GameState,
    aiPlayerId: string,
    gamePhase: GamePhase,
    opponentModel: OpponentModel
  ): CardEvaluation => {
    const aiHand = gameState.players[aiPlayerId].hand;
    const handSize = aiHand.length;
    const isPenaltyActive = (gameState.activePenaltyCount || 0) > 0;
  
    let score = 0;
  
    const penaltyRisk = isPenaltyActive ? 0 : (opponentModel.likelyHasMasterCard ? 30 : 10);
    const afterPlayHandSize = handSize - 1;
    let finishingPotential = afterPlayHandSize === 0 ? 1000 :
                           (afterPlayHandSize <= 2 && isControlCard(card)) ? 800 :
                           (afterPlayHandSize <= 3 && [8, 11].includes(card.v)) ? 300 :
                           (afterPlayHandSize <= 5 && isHighValueCard(card) && !opponentModel.aboutToWin) ? 600 : 0;
  
    const winProbability = afterPlayHandSize === 0 ? 1.0 :
                          afterPlayHandSize === 1 ? 0.8 :
                          afterPlayHandSize <= 3 ? 0.6 : 0.4;
  
    const simulationResult: SimulationResult = {
      finalHandSize: afterPlayHandSize,
      finalHandValue: calculateHandValue(aiHand) - getCardValue(card),
      opponentPenalty: 0,
      winProbability,
      riskLevel: penaltyRisk > 25 ? 'HIGH' : penaltyRisk < 15 ? 'LOW' : 'MEDIUM',
      vulnerabilityScore: penaltyRisk,
    };
  
    const isNormalCardType = isNormalCard(card);
    const skipStrategy = analyzeSkipCardStrategy(aiHand, gameState);
  
    const isSurpriseFinishingScenario = (gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') &&
                                       isHighValueCard(card) &&
                                       !opponentModel.aboutToWin &&
                                       handSize <= 5;
  
    if (skipStrategy.shouldPlayNormalFirst && card === skipStrategy.normalCardToPlay) {
      score += 30000; // Increased boost to ensure normal card is selected
      finishingPotential = Math.max(finishingPotential, 600);
    } else if (finishingPotential >= 800) {
      score += finishingPotential;
    } else if (isPenaltyActive && isPenaltyDefenseCard(card)) {
      if (card.v === 15 && card.s === 'S') score += 1500;
      else if ([2, 3, 50].includes(card.v) || ['R', 'B'].includes(card.s)) score += 800;
    } else if (opponentModel.aboutToWin && !isPenaltyActive && isControlCard(card)) {
      score += 2000;
    } else if (isSurpriseFinishingScenario) {
      score += 3500;
      finishingPotential = Math.max(finishingPotential, 900);
      if (opponentModel.cardCount >= 4) score += 1200;
      if (opponentModel.cardCount >= 6) score += 500;
    } else if (isNormalCardType) {
      score += 2000; // Increased base score for normal cards
      if (gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') {
        score += card.v * 100;
        if (card.v >= 10) score += 2000;
        const hasHigherValueNormalCard = aiHand.some(c =>
          c !== card &&
          isNormalCard(c) &&
          c.v > card.v &&
          getNextAction({
            prevCard: gameState.currentCard,
            playedCard: c,
            isPenaltyActive: false,
            selectedSuit: gameState.chosenSuit,
            currentPenaltyCount: 0,
            nextPlayerPenaltyCount: 0,
          }).valid
        );
        if (hasHigherValueNormalCard && card.v < 10) score -= 1500;
        if (card.v === 10 && handSize === 5 && gamePhase.reshuffleCount >= 1) score += 5000;
      } else if (gamePhase.phase === 'EARLY') {
        score += card.v * 100;
        if (card.v >= 10) {
          score += 5000;
          if (card.v === 13) score += 2000;
          if (card.v === 12) score += 1500;
          if (card.v === 10) score += 1000;
        }
        const normalCards = aiHand.filter(isNormalCard);
        const isHighestNormalCard = normalCards.every(c => c === card || c.v <= card.v);
        if (isHighestNormalCard && card.v >= 10) score += 3000;
      } else {
        score += card.v * 20;
      }
    } else if (isSkipCard(card)) {
      const skipCombo = analyzeSkipCombo(card, aiHand, gameState, gamePhase, opponentModel);
      
      // UPDATED: Allow skip cards to be played if they have valid follow-up
      if (skipStrategy.shouldPlayNormalFirst && !skipStrategy.canSkipComboCompletelyFinish && !skipStrategy.skipComboDetails.hasValidFollowUp) {
        score += 100;
        score -= 20000; // Strong penalty only when no valid follow-up exists
      } else if (skipStrategy.canSkipComboCompletelyFinish) {
        score += skipCombo.comboScore + 3000;
      } else {
        score += skipCombo.comboScore;
        if (skipCombo.maxPossiblePlays >= 3) score += 2000;
        
        // Reduce penalty for skip cards when they have valid follow-up
        if (skipStrategy.skipComboDetails.hasValidFollowUp) {
          score += 1000; // Bonus for having follow-up
        } else if ((gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') && !opponentModel.aboutToWin) {
          const hasHighValueNormalCards = aiHand.some(c =>
            isNormalCard(c) &&
            c.v >= 10 &&
            c !== card &&
            getNextAction({
              prevCard: gameState.currentCard,
              playedCard: c,
              isPenaltyActive: false,
              selectedSuit: gameState.chosenSuit,
              currentPenaltyCount: 0,
              nextPlayerPenaltyCount: 0,
            }).valid
          );
          if (hasHighValueNormalCards) {
            score -= 3000;
          } else {
            score -= 800;
          }
        }
      }
    } else {
      score += winProbability * 200;
      score -= penaltyRisk;
      if (gamePhase.phase === 'EARLY' && card.v === 15) {
        const hasHighValueNormalCards = aiHand.some(c =>
          isNormalCard(c) &&
          c.v >= 10 &&
          c !== card &&
          getNextAction({
            prevCard: gameState.currentCard,
            playedCard: c,
            isPenaltyActive: false,
            selectedSuit: gameState.chosenSuit,
            currentPenaltyCount: 0,
            nextPlayerPenaltyCount: 0,
          }).valid
        );
        if (hasHighValueNormalCards || skipStrategy.shouldPlayNormalFirst) score -= 2000;
        else if (isHighValueCard(card)) score += 200;
      } else if (gamePhase.phase === 'EARLY' && isHighValueCard(card)) {
        score += 200;
      } else if (gamePhase.phase === 'ENDGAME' && isControlCard(card)) {
        score += 300;
      }
      const currentCard = gameState.currentCard;
      if (currentCard && !isPenaltyActive) {
        const targetSuit = gameState.chosenSuit || currentCard.s;
        if (card.s === targetSuit) score += 100;
        if (card.v === currentCard.v && card.v !== 15) score += 80;
      }
      score += (10 - handSize) * 15;
    }
  
    return {
      card,
      score,
      isControl: isControlCard(card),
      isHighValue: isHighValueCard(card),
      isCuttingCard: isCuttingCard(card),
      priority: skipStrategy.shouldPlayNormalFirst && card === skipStrategy.normalCardToPlay ? 1 : 0,
      strategicValue: getCardValue(card),
      simulationResult,
      penaltyRisk,
      finishingPotential,
    };
  };

export const chooseBestSuit = (
  aiHand: CardType[],
  playedCard: CardType,
  gameState: GameState,
  opponentModel: OpponentModel
): Suit => {
  const suitCounts = { H: 0, D: 0, S: 0, C: 0 };
  const suitStrengths = { H: 0, D: 0, S: 0, C: 0 };
  
  aiHand.forEach((card) => {
    if (['H', 'D', 'S', 'C'].includes(card.s)) {
      const suit = card.s as keyof typeof suitCounts;
      suitCounts[suit]++;
      suitStrengths[suit] += isControlCard(card) ? 5 : 1;
    }
  });
  
  const shouldBluff = Math.random() < 0.35 && 
    opponentModel.cardCount > 3 && 
    opponentModel.exhaustedSuits.length > 0;
  
  if (shouldBluff) {
    const bluffSuits = opponentModel.exhaustedSuits.length > 0 ? 
      opponentModel.exhaustedSuits : 
      Object.entries(suitCounts)
        .filter(([_, count]) => count <= 1)
        .map(([suit, _]) => suit as Suit);
    
    if (bluffSuits.length > 0) {
      const chosenBluff = bluffSuits[Math.floor(Math.random() * bluffSuits.length)];
      return chosenBluff;
    }
  }
  
  if (['R', 'B'].includes(playedCard.s)) {
    const allowedSuits = playedCard.s === 'R' ? ['H', 'D'] : ['S', 'C'];
    return allowedSuits.reduce((best, current) => {
      const currentKey = current as keyof typeof suitStrengths;
      const bestKey = best as keyof typeof suitStrengths;
      return suitStrengths[currentKey] > suitStrengths[bestKey] ? current : best;
    }) as Suit;
  }
  
  const suitScores = Object.entries(suitCounts).map(([suit, count]) => ({
    suit: suit as Suit,
    score: count * 2 + suitStrengths[suit as keyof typeof suitStrengths],
  }));
  
  suitScores.sort((a, b) => b.score - a.score);
  return suitScores[0].suit;
};

// Updated selectBestCard with skip strategy logic
export const selectBestCard = (
  playableCards: CardType[],
  hand: CardType[],
  gameState: GameState
): CardType => {
  const skipStrategy = analyzeSkipCardStrategy(hand, gameState);
  
  // Priority 1: Normal card that should go first in skip scenarios (only when no valid follow-up)
  if (skipStrategy.shouldPlayNormalFirst && skipStrategy.normalCardToPlay && !skipStrategy.skipComboDetails.hasValidFollowUp) {
    const isPlayable = playableCards.includes(skipStrategy.normalCardToPlay);
    if (isPlayable) {
      return skipStrategy.normalCardToPlay;
    }
  }
  
  const skipCards = playableCards.filter(isSkipCard);
  const normalCards = playableCards.filter(isNormalCard);
  const controlCards = playableCards.filter(isControlCard);
  
  // Priority 2: Skip combo that can finish the game
  if (skipStrategy.canSkipComboCompletelyFinish && skipCards.length > 0) {
    return skipCards[0];
  }
  
  // Priority 3: Skip cards with valid follow-up (allow skip combos)
  if (skipCards.length > 0 && skipStrategy.skipComboDetails.hasValidFollowUp) {
    return skipCards[0];
  }
  
  // Priority 4: Normal cards (when not in skip scenario)
  if (normalCards.length > 0 && !skipStrategy.shouldPlayNormalFirst) {
    return normalCards.sort((a, b) => b.v - a.v)[0];
  }
  
  // Priority 5: Skip cards (fallback)
  if (skipCards.length > 0) return skipCards[0];
  
  // Priority 6: Control cards
  if (controlCards.length > 0) return controlCards[0];
  
  return playableCards[0];
};