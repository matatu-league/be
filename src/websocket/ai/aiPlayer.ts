import { getNextAction, NextActionType } from '../../../rules/rules';

import { CardType, GameState, MoveData, PlayerInfo, Suit } from '../types';

enum AIDifficulty {
  HARD = 'HARD',
}

interface AIConfig {
  difficulty: AIDifficulty;
  thinkingDelay: number;
  errorProbability: number;
}

type ActionCardType = {
  v?: number;
  s?: Suit;
  type: 'PLAY' | 'DRAW';
};

interface AIDecision {
  cards?: ActionCardType[];
  newSuit?: Suit;
  activePenaltyCount?: number;
  drawCount?: number;
  decisionSummary?: DecisionSummary;
}

interface DecisionSummary {
  gamePhase: string;
  opponentThreat: string;
  chosenStrategy: string;
  alternativesConsidered: number;
  lookAheadDepth: number;
  riskAssessment: string;
  finishingPotential: string;
  drawStrategy?: string;
  skipComboUsed?: boolean;
}

interface GamePhase {
  phase: 'EARLY' | 'MID' | 'LATE' | 'ENDGAME';
  totalCardsPlayed: number;
  deckRemaining: number;
  reshuffleCount: number;
}

interface OpponentModel {
  cardCount: number;
  playedHighValue: boolean;
  requestedSuits: Suit[];
  passivePlays: number;
  likelyHasCuttingCard: boolean;
  likelyHasMasterCard: boolean;
  aboutToWin: boolean;
  exhaustedSuits: Suit[];
  likelyHasSuits: Suit[];
  estimatedHandValue: number;
  recentPenaltyPlays: number;
}

interface SimulationResult {
  finalHandSize: number;
  finalHandValue: number;
  opponentPenalty: number;
  winProbability: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  vulnerabilityScore: number;
}

interface CardEvaluation {
  card: CardType;
  score: number;
  isControl: boolean;
  isHighValue: boolean;
  isCuttingCard: boolean;
  priority: number;
  strategicValue: number;
  simulationResult: SimulationResult;
  penaltyRisk: number;
  finishingPotential: number;
}

interface DrawExpectation {
  expectedSuits: Suit[];
  expectedValues: number[];
  playabilityScore: number;
  immediatePlayChance: number;
  strategicValue: number;
}

interface SkipComboAnalysis {
  hasFollowUpCard: boolean;
  followUpCards: CardType[];
  comboScore: number;
  canPlayAbility: boolean;
  bestSuitChoice?: Suit;
  shouldDraw: boolean;
  drawAfterSkipChance: number;
  allMatchingSkips: CardType[];
  extendComboDraw: boolean;
}

const isNormalCard = (card: CardType): boolean => {
  return !isControlCard(card) && !isSkipCard(card) && !['R', 'B'].includes(card.s);
};

const isControlCard = (card: CardType): boolean => {
  return (
    ['R', 'B'].includes(card.s) ||
    card.v === 15 ||
    [8, 11].includes(card.v) ||
    [2, 3, 50].includes(card.v)
  );
};

const isCuttingCard = (card: CardType): boolean => {
  return card.v === 7;
};

const isHighValueCard = (card: CardType): boolean => {
  return card.v >= 10 && !isControlCard(card);
};

const isSkipCard = (card: CardType): boolean => {
  return [8, 11].includes(card.v);
};

const isMasterCard = (card: CardType): boolean => {
  return card.v === 15;
};

const isPenaltyDefenseCard = (card: CardType): boolean => {
  return (
    ['R', 'B'].includes(card.s) ||
    [2, 3, 50].includes(card.v) ||
    (card.v === 15 && card.s === 'S')
  );
};

const getCardValue = (card: CardType): number => {
  if (['R', 'B'].includes(card.s)) return 15;
  return card.v;
};

const calculateHandValue = (hand: CardType[]): number => {
  return hand.reduce((total, card) => total + getCardValue(card), 0);
};

const analyzeGamePhase = (gameState: GameState): GamePhase => {
  const totalCards = Object.values(gameState.players).reduce(
    (sum, player) => sum + player.hand.length, 0
  );
  const deckRemaining = gameState.deck.length;
  const reshuffleCount = gameState.reshuffleCount || 0;
  
  const totalCardsPlayed = Math.max(0, 14 - totalCards);
  
  let phase: GamePhase['phase'] = 'EARLY';
  
  if (totalCards <= 6 || reshuffleCount >= 1) phase = 'ENDGAME';
  else if (totalCards <= 12 || deckRemaining <= 5) phase = 'LATE';
  else if (totalCardsPlayed >= 8) phase = 'MID';
  
  return {
    phase,
    totalCardsPlayed,
    deckRemaining,
    reshuffleCount
  };
};

const buildEnhancedOpponentModel = (
  gameState: GameState,
  aiPlayerId: string,
  gamePhase: GamePhase
): OpponentModel => {
  const opponentId = Object.keys(gameState.players).find(id => id !== aiPlayerId)!;
  const cardCount = gameState.players[opponentId]?.hand.length || 3;
  
  return {
    cardCount,
    playedHighValue: gamePhase.totalCardsPlayed > 5,
    requestedSuits: gameState.chosenSuit ? [gameState.chosenSuit] : [],
    passivePlays: cardCount > 5 ? 2 : 0,
    likelyHasCuttingCard: gamePhase.reshuffleCount >= 1 || gamePhase.deckRemaining < 20,
    likelyHasMasterCard: cardCount >= 8 || gamePhase.phase === 'EARLY',
    aboutToWin: cardCount <= 2,
    exhaustedSuits: [],
    likelyHasSuits: ['H', 'D', 'S', 'C'],
    estimatedHandValue: cardCount * (gamePhase.phase === 'EARLY' ? 9 : 7),
    recentPenaltyPlays: 0
  };
};

const analyzeDrawingExpectation = (
  gameState: GameState,
  aiHand: CardType[],
  gamePhase: GamePhase,
  opponentModel: OpponentModel
): DrawExpectation => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;
  const deck = gameState.deck;
  
  const expectedSuits: Suit[] = [];
  const expectedValues: number[] = [];
  
  if (currentCard) {
    const targetSuit = chosenSuit || currentCard.s;
    if (!['R', 'B'].includes(targetSuit)) {
      expectedSuits.push(targetSuit);
    }
    
    if (![2, 3, 7, 8, 11, 15, 50].includes(currentCard.v)) {
      expectedValues.push(currentCard.v);
    }
    
    expectedValues.push(2, 3, 7, 8, 11, 15, 50);
    expectedSuits.push('R', 'B');
  }
  
  let playableCardsInDeck = 0;
  const totalCardsInDeck = deck.length;
  
  if (totalCardsInDeck > 0) {
    const suitsInHand = new Set(aiHand.map(c => c.s));
    const valuesInHand = new Set(aiHand.map(c => c.v));
    
    playableCardsInDeck = Math.floor(totalCardsInDeck * 0.3);
  }
  
  const immediatePlayChance = totalCardsInDeck > 0 ? 
    playableCardsInDeck / totalCardsInDeck : 0;
  
  let strategicValue = 0;
  
  if (gamePhase.phase === 'EARLY') strategicValue += 50;
  if (opponentModel.aboutToWin) strategicValue -= 200;
  const playableCards = getPlayableCards(aiHand, gameState);
  if (playableCards.length <= 1) strategicValue += 100;
  if (totalCardsInDeck > 15) strategicValue += 30;
  
  const playabilityScore = immediatePlayChance * 100 + strategicValue;
  
  return {
    expectedSuits,
    expectedValues,
    playabilityScore,
    immediatePlayChance,
    strategicValue
  };
};

const analyzeSkipCombo = (
  skipCard: CardType,
  aiHand: CardType[],
  gameState: GameState,
  gamePhase: GamePhase,
  opponentModel: OpponentModel
): SkipComboAnalysis => {
  const allMatchingSkips = aiHand.filter(card => 
    card.v === skipCard.v && isSkipCard(card)
  );
  
  const afterAllSkipsHand = aiHand.filter(card => 
    !allMatchingSkips.some(skip => skip.v === card.v && skip.s === card.s)
  );
  
  const followUpCards = afterAllSkipsHand.filter(card => 
    !isSkipCard(card) &&
    (allMatchingSkips.some(skip => card.s === skip.s) || 
     card.v === skipCard.v ||
     isControlCard(card) ||
     ['R', 'B'].includes(card.s))
  );
  
  const hasFollowUpCard = followUpCards.length > 0;
  
  let comboScore = allMatchingSkips.length * 100;
  
  if (followUpCards.some(isMasterCard)) {
    comboScore += 100;
  }
  
  if (followUpCards.length > 0) {
    comboScore += 100;
  }
  
  if (followUpCards.some(isCuttingCard) && afterAllSkipsHand.length <= 4) {
    comboScore += 100;
  }
  
  if (gamePhase.phase === 'ENDGAME' && hasFollowUpCard && afterAllSkipsHand.length <= 3) {
    comboScore += 50;
  }
  
  if (!hasFollowUpCard) {
    comboScore -= 50;
  }
  
  comboScore = Math.min(comboScore, 500);
  
  const canPlayAbility = followUpCards.some(isMasterCard) || allMatchingSkips.some(skip => ['R', 'B'].includes(skip.s));
  
  let bestSuitChoice: Suit | undefined;
  if (canPlayAbility) {
    bestSuitChoice = chooseBestSuitForCombo(afterAllSkipsHand, gameState, opponentModel);
  }
  
  const shouldDraw = gameState.deck.length > 0;
  
  const drawAfterSkipChance = shouldDraw ? 0.75 : 0;
  
  if (shouldDraw) {
    if (gameState.deck.length < 5) {
      comboScore -= 50;
    } else if (opponentModel.aboutToWin) {
      comboScore -= 100;
    } else {
      comboScore += drawAfterSkipChance * 100;
    }
  }
  
  const extendComboDraw = shouldDraw && gameState.deck.some(card => card.v === skipCard.v);
  
  const sortedSkips = [...allMatchingSkips].sort((a, b) => {
    const aEnablesFollowUp = followUpCards.some(f => 
      f.s === a.s || 
      (f.v === a.v && f.v !== 8 && f.v !== 11) || 
      ['R', 'B'].includes(f.s)
    );
    const bEnablesFollowUp = followUpCards.some(f => 
      f.s === b.s || 
      (f.v === b.v && f.v !== 8 && f.v !== 11) ||
      ['R', 'B'].includes(f.s)
    );
    
    if (aEnablesFollowUp && !bEnablesFollowUp) return 1;
    if (!aEnablesFollowUp && bEnablesFollowUp) return -1;
    
    const suitOrder: Suit[] = ['S', 'C', 'D', 'H'];
    return suitOrder.indexOf(a.s) - suitOrder.indexOf(b.s);
  });
  
  return {
    hasFollowUpCard,
    followUpCards,
    comboScore,
    canPlayAbility,
    bestSuitChoice,
    shouldDraw,
    drawAfterSkipChance,
    allMatchingSkips: sortedSkips,
    extendComboDraw
  };
};

const chooseBestSuitForCombo = (
  hand: CardType[],
  gameState: GameState,
  opponentModel: OpponentModel
): Suit => {
  const suitCounts = { H: 0, D: 0, S: 0, C: 0 };
  const suitStrengths = { H: 0, D: 0, S: 0, C: 0 };
  
  hand.forEach((card) => {
    if (['H', 'D', 'S', 'C'].includes(card.s)) {
      const suit = card.s as keyof typeof suitCounts;
      suitCounts[suit]++;
      suitStrengths[suit] += isControlCard(card) ? 5 : 1;
    }
  });
  
  const suitScores = Object.entries(suitCounts).map(([suit, count]) => ({
    suit: suit as Suit,
    score: count * 3 + suitStrengths[suit as keyof typeof suitStrengths],
  }));
  
  suitScores.forEach(entry => {
    if (opponentModel.exhaustedSuits.includes(entry.suit)) {
      entry.score += 5;
    }
  });
  
  suitScores.sort((a, b) => b.score - a.score);
  return suitScores[0].suit;
};

const executePenaltyDrawing = (
  gameState: GameState,
  penaltyCount: number
): { actions: ActionCardType[], remainingPenalty: number } => {
  const actions: ActionCardType[] = [];
  
  // Calculate how many cards we can actually draw
  const cardCount = Math.min(penaltyCount, gameState.deck.length);
  
  // Draw cards from the top of the deck (end of array)
  const drawnCards = gameState.deck.splice(-cardCount, cardCount);
  
  // Add each drawn card to actions
  drawnCards.forEach((drawnCard) => {
    actions.push({
      type: 'DRAW',
      s: drawnCard.s,
      v: drawnCard.v,
    });
  });
  
  // Remaining penalty is only if we couldn't draw enough cards
  const remainingPenalty = Math.max(0, penaltyCount - actions.length);
  
  return { actions, remainingPenalty };
};

const executeSmartDrawing = async (
  gameState: GameState,
  aiPlayerId: string,
  drawCount: number,
  expectation: DrawExpectation,
  isSkipCombo: boolean = false,
  skipValue?: number
): Promise<{ actions: ActionCardType[], shouldContinue: boolean, drawnCards: CardType[], playedCards: CardType[] }> => {
  const actions: ActionCardType[] = [];
  const drawnCards: CardType[] = [];
  const playedCards: CardType[] = [];
  let currentCard = gameState.currentCard;
  
  // Calculate how many cards to draw initially
  const initialDrawCount = Math.min(drawCount, gameState.deck.length);
  
  // Draw cards from the top of the deck (end of array)
  const initialDrawnCards = gameState.deck.splice(-initialDrawCount, initialDrawCount);
  
  for (const drawnCard of initialDrawnCards) {
    actions.push({
      type: 'DRAW',
      s: drawnCard.s,
      v: drawnCard.v,
    });
    
    drawnCards.push(drawnCard);
    
    const canPlayDrawnCard = getNextAction({
      prevCard: currentCard,
      playedCard: drawnCard,
      isPenaltyActive: false,
      selectedSuit: gameState.chosenSuit,
      currentPenaltyCount: 0,
      nextPlayerPenaltyCount: 0,
    }).valid;
    
    if (canPlayDrawnCard && (!isSkipCombo || (isSkipCombo && drawnCard.v === skipValue))) {
      actions.push({
        type: 'PLAY',
        s: drawnCard.s,
        v: drawnCard.v,
      });
      
      playedCards.push(drawnCard);
      currentCard = drawnCard;
      
      if (isSkipCombo && isSkipCard(drawnCard) && drawnCard.v === skipValue && gameState.deck.length > 0) {
        // Draw one more card for skip combo
        const nextDrawCount = Math.min(1, gameState.deck.length);
        const nextDrawnCards = gameState.deck.splice(-nextDrawCount, nextDrawCount);
        
        if (nextDrawnCards.length > 0) {
          const nextDraw = await executeSmartDrawing(
            gameState,
            aiPlayerId,
            1,
            expectation,
            isSkipCombo,
            skipValue
          );
          actions.push(...nextDraw.actions);
          drawnCards.push(...nextDraw.drawnCards);
          playedCards.push(...nextDraw.playedCards);
          return { actions, shouldContinue: true, drawnCards, playedCards };
        }
      }
      
      return { actions, shouldContinue: true, drawnCards, playedCards };
    }
  }
  
  return { actions, shouldContinue: false, drawnCards, playedCards };
};

const simulateCardPlay = (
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
  if (result.type === NextActionType.TRANSFER_PENALTY) {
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

const evaluateCardStrategically = (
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
    vulnerabilityScore: penaltyRisk
  };
  
  const isNormalCardType = isNormalCard(card);
  
  const isSurpriseFinishingScenario = (gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') && 
                                     isHighValueCard(card) && 
                                     !opponentModel.aboutToWin &&
                                     handSize <= 5;
  
  if (finishingPotential >= 800) {
    score += finishingPotential;
  }
  
  else if (isPenaltyActive && isPenaltyDefenseCard(card)) {
    if (card.v === 15 && card.s === 'S') score += 1500;
    else if ([2, 3, 50].includes(card.v) || ['R', 'B'].includes(card.s)) score += 800;
  }
  
  else if (opponentModel.aboutToWin && !isPenaltyActive && isControlCard(card)) {
    score += 2000;
  }
  
  else if (isSurpriseFinishingScenario) {
    score += 3500;
    finishingPotential = Math.max(finishingPotential, 900);
    
    if (opponentModel.cardCount >= 4) {
      score += 1200;
    }
    
    if (opponentModel.cardCount >= 6) {
      score += 500;
    }
  }
  
  else if (isNormalCardType) {
    score += 1000;
    
    if (gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') {
      score += card.v * 100;
      
      if (card.v >= 10) {
        score += 2000;
      }
      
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
      
      if (hasHigherValueNormalCard && card.v < 10) {
        score -= 1500;
      }
      
      if (card.v === 10 && handSize === 5 && gamePhase.reshuffleCount >= 1) {
        score += 5000;
      }
    }
    
    else {
      score += card.v * 20;
    }
  }
  
  else if (isSkipCard(card)) {
    const skipCombo = analyzeSkipCombo(card, aiHand, gameState, gamePhase, opponentModel);
    score += skipCombo.comboScore;
    
    if ((gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') && !opponentModel.aboutToWin) {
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
  
  else {
    score += winProbability * 200;
    score -= penaltyRisk;
    
    if (gamePhase.phase === 'EARLY' && isHighValueCard(card)) score += 200;
    else if (gamePhase.phase === 'ENDGAME' && isControlCard(card)) score += 300;
    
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
    priority: 0,
    strategicValue: getCardValue(card),
    simulationResult,
    penaltyRisk,
    finishingPotential
  };
};

const chooseBestSuit = (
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

const makeCompleteAIDecision = async (
  gameState: GameState,
  aiPlayerId: string,
): Promise<AIDecision> => {
  const actions: ActionCardType[] = [];
  let newSuit: Suit | undefined;
  let penalty = gameState.activePenaltyCount || 0;
  let skipComboUsed = false;
  let drawStrategy = '';

  const gamePhase = analyzeGamePhase(gameState);
  const opponentModel = buildEnhancedOpponentModel(gameState, aiPlayerId, gamePhase);
  const aiHand = gameState.players[aiPlayerId].hand;

  if (aiHand.length === 0) {
    return {
      cards: [],
      activePenaltyCount: penalty,
      decisionSummary: {
        gamePhase: 'ENDGAME',
        opponentThreat: opponentModel.aboutToWin ? 'HIGH' : 'LOW',
        chosenStrategy: 'FINISHED',
        alternativesConsidered: 0,
        lookAheadDepth: 0,
        riskAssessment: 'NONE',
        finishingPotential: 'COMPLETE',
      },
    };
  }

  const playableCards = getPlayableCards(aiHand, gameState);
  
  if (penalty > 0) {
    const penaltyDefenseCards = playableCards.filter(isPenaltyDefenseCard);
    
    if (penaltyDefenseCards.length > 0) {
      let bestDefense: CardType | null = null;
      let bestDefenseResult: any = null;
      
      for (const defenseCard of penaltyDefenseCards) {
        const result = getNextAction({
          prevCard: gameState.currentCard,
          playedCard: defenseCard,
          isPenaltyActive: true,
          selectedSuit: gameState.chosenSuit,
          currentPenaltyCount: penalty,
          nextPlayerPenaltyCount: 0,
        });
        
        if (result.valid) {
          if (defenseCard.v === 15 && defenseCard.s === 'S') {
            bestDefense = defenseCard;
            bestDefenseResult = result;
            break;
          } else if (!bestDefense || 
                    (result.type === 'REDUCE_PENALTY' && bestDefenseResult?.type !== 'REDUCE_PENALTY')) {
            bestDefense = defenseCard;
            bestDefenseResult = result;
          }
        }
      }
      
      if (bestDefense && bestDefenseResult) {
        actions.push({
          type: 'PLAY',
          v: bestDefense.v,
          s: bestDefense.s,
        });
        
        if (bestDefenseResult.allowSuitChoice) {
          newSuit = chooseBestSuit(
            aiHand.filter(c => c !== bestDefense),
            bestDefense,
            gameState,
            opponentModel
          );
        }
        
        const remainingPenalty = bestDefenseResult.currentPenaltyCount || 0;
        if (remainingPenalty > 0) {
          const { actions: drawActions } = executePenaltyDrawing(gameState, remainingPenalty);
          actions.push(...drawActions);
        }
        
        return {
          cards: actions,
          newSuit,
          activePenaltyCount: bestDefenseResult.nextPlayerPenaltyCount || 0,
          decisionSummary: {
            gamePhase: gamePhase.phase,
            opponentThreat: opponentModel.aboutToWin ? 'HIGH' : 'MEDIUM',
            chosenStrategy: remainingPenalty > 0 ? 'PARTIAL_PENALTY_DEFENSE' : 'PENALTY_DEFENSE',
            alternativesConsidered: penaltyDefenseCards.length,
            lookAheadDepth: 1,
            riskAssessment: 'DEFENSIVE',
            finishingPotential: 'BLOCKED',
            drawStrategy: remainingPenalty > 0 ? `DREW_${remainingPenalty}_CARDS` : undefined
          }
        };
      }
    }
    
    const { actions: penaltyDrawActions, remainingPenalty } = executePenaltyDrawing(gameState, penalty);
    actions.push(...penaltyDrawActions);
    
    return {
      cards: actions,
      activePenaltyCount: remainingPenalty,
      drawCount: penaltyDrawActions.length,
      decisionSummary: {
        gamePhase: gamePhase.phase,
        opponentThreat: opponentModel.aboutToWin ? 'HIGH' : 'LOW',
        chosenStrategy: 'MANDATORY_PENALTY_DRAW',
        alternativesConsidered: 0,
        lookAheadDepth: 0,
        riskAssessment: 'UNAVOIDABLE',
        finishingPotential: 'BLOCKED',
        drawStrategy: 'PENALTY_REQUIRED'
      }
    };
  }
  
  const drawExpectation = analyzeDrawingExpectation(gameState, aiHand, gamePhase, opponentModel);
  
  if (playableCards.length === 0 || 
      (playableCards.length === 1 && 
       drawExpectation.playabilityScore > 70 &&
       gameState.deck.length > 8 && 
       aiHand.length > 3 &&
       !opponentModel.aboutToWin)) {
    const drawCount = 1;
    const drawResult = await executeSmartDrawing(gameState, aiPlayerId, drawCount, drawExpectation);
    
    actions.push(...drawResult.actions);
    drawStrategy = drawResult.shouldContinue ? 'SMART_DRAW_AND_PLAY' : 'STRATEGIC_DRAW';
    
    if (drawResult.shouldContinue && drawResult.drawnCards.length > 0) {
      const playedCard = drawResult.playedCards[drawResult.playedCards.length - 1];
      
      const result = getNextAction({
        prevCard: gameState.currentCard,
        playedCard: playedCard,
        isPenaltyActive: false,
        selectedSuit: gameState.chosenSuit,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      });
      
      if (result.allowSuitChoice) {
        const updatedHand = aiHand.concat(drawResult.drawnCards).filter(c => !drawResult.playedCards.includes(c));
        newSuit = chooseBestSuit(updatedHand, playedCard, gameState, opponentModel);
      }
    }
    
    return { 
      cards: actions, 
      newSuit,
      activePenaltyCount: 0,
      decisionSummary: {
        gamePhase: gamePhase.phase,
        opponentThreat: opponentModel.aboutToWin ? 'HIGH' : 'LOW',
        chosenStrategy: drawStrategy,
        alternativesConsidered: playableCards.length,
        lookAheadDepth: 1,
        riskAssessment: drawExpectation.immediatePlayChance > 0.5 ? 'LOW' : 'MEDIUM',
        finishingPotential: 'BUILDING',
        drawStrategy: drawStrategy
      }
    };
  }
  
  const cardEvaluations = playableCards.map((card) => 
    evaluateCardStrategically(card, gameState, aiPlayerId, gamePhase, opponentModel)
  );
  
  cardEvaluations.sort((a, b) => b.score - a.score);
  
  const selectedCard = cardEvaluations[0].card;
  const evaluation = cardEvaluations[0];
  
  actions.push({
    type: 'PLAY',
    v: selectedCard.v,
    s: selectedCard.s,
  });
  
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: selectedCard,
    isPenaltyActive: penalty > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: penalty,
    nextPlayerPenaltyCount: 0,
  });
  
  if (result.allowSuitChoice) {
    newSuit = chooseBestSuit(
      aiHand.filter(c => c !== selectedCard), 
      selectedCard, 
      gameState, 
      opponentModel
    );
  }
  
  penalty = result.nextPlayerPenaltyCount;
  
  const shouldStopAfterHighValue = isHighValueCard(selectedCard) && 
                                  (gamePhase.phase === 'LATE' || gamePhase.phase === 'ENDGAME') && 
                                  !opponentModel.aboutToWin;
  
  const isNormalCardSelected = isNormalCard(selectedCard);
  
  if (shouldStopAfterHighValue || isNormalCardSelected) {
    return {
      cards: actions,
      newSuit,
      activePenaltyCount: penalty,
      decisionSummary: {
        gamePhase: gamePhase.phase,
        opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 
                       opponentModel.cardCount <= 4 ? 'HIGH' : 'MEDIUM',
        chosenStrategy: isNormalCardSelected ? 'SINGLE_PLAY' : 'FINISHING',
        alternativesConsidered: cardEvaluations.length,
        lookAheadDepth: 2,
        riskAssessment: evaluation.simulationResult.riskLevel,
        finishingPotential: evaluation.finishingPotential >= 400 ? 'HIGH' : 'MEDIUM',
        skipComboUsed: false
      }
    };
  }
  
  if (isSkipCard(selectedCard)) {
    skipComboUsed = true;
    const skipCombo = analyzeSkipCombo(selectedCard, aiHand, gameState, gamePhase, opponentModel);
    
    const remainingSkips = skipCombo.allMatchingSkips.filter(skip => skip !== selectedCard);
    
    remainingSkips.forEach((skipCard) => {
      actions.push({
        type: 'PLAY',
        v: skipCard.v,
        s: skipCard.s,
      });
    });
    
    const afterAllSkipsHand = aiHand.filter(card => 
      !skipCombo.allMatchingSkips.some(skip => skip.v === card.v && skip.s === card.s)
    );
    
    let currentCard = skipCombo.allMatchingSkips[skipCombo.allMatchingSkips.length - 1];
    let updatedGameState = { ...gameState, currentCard };
    let currentHand = [...afterAllSkipsHand];
    
    let foundMatchingCard = false;
    
    const potentialFollowUps = currentHand.filter(card => {
      const canPlay = getNextAction({
        prevCard: currentCard,
        playedCard: card,
        isPenaltyActive: false,
        selectedSuit: gameState.chosenSuit,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      }).valid;
      return canPlay;
    });
    
    if (potentialFollowUps.length > 0) {
      const sortedFollowUps = potentialFollowUps.sort((a, b) => {
        const lastSkip = currentCard;
        
        const aSameSuit = a.s === lastSkip.s ? 1000 : 0;
        const bSameSuit = b.s === lastSkip.s ? 1000 : 0;
        
        const aControl = isControlCard(a) ? 500 : 0;
        const bControl = isControlCard(b) ? 500 : 0;
        
        const aValue = -getCardValue(a);
        const bValue = -getCardValue(b);
        
        const aScore = aSameSuit + aControl + aValue;
        const bScore = bSameSuit + bControl + bValue;
        
        return bScore - aScore;
      });
      
      const bestFollowUp = sortedFollowUps[0];
      
      if (!isSkipCard(bestFollowUp)) {
        foundMatchingCard = true;
        
        actions.push({
          type: 'PLAY',
          v: bestFollowUp.v,
          s: bestFollowUp.s,
        });
        
        const followUpResult = getNextAction({
          prevCard: currentCard,
          playedCard: bestFollowUp,
          isPenaltyActive: false,
          selectedSuit: gameState.chosenSuit,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0,
        });
        
        if (followUpResult.allowSuitChoice) {
          newSuit = chooseBestSuit(
            currentHand.filter(c => c !== bestFollowUp),
            bestFollowUp,
            updatedGameState,
            opponentModel
          );
        }
        
        currentCard = bestFollowUp;
        updatedGameState = { ...gameState, currentCard };
        currentHand = currentHand.filter(c => c !== bestFollowUp);
      } else {
        actions.push({
          type: 'PLAY',
          v: bestFollowUp.v,
          s: bestFollowUp.s,
        });
        
        currentCard = bestFollowUp;
        updatedGameState = { ...gameState, currentCard };
        currentHand = currentHand.filter(c => c !== bestFollowUp);
        
        foundMatchingCard = false;
      }
    }
    
    while (!foundMatchingCard && gameState.deck.length > 0) {
      // Draw one card from the top of the deck (end of array)
      const drawnCards = gameState.deck.splice(-1, 1);
      const drawnCard = drawnCards[0];
      if (!drawnCard) break;
      
      actions.push({
        type: 'DRAW',
        s: drawnCard.s,
        v: drawnCard.v,
      });
      
      currentHand.push(drawnCard);
      
      const canPlayDrawnCard = getNextAction({
        prevCard: currentCard,
        playedCard: drawnCard,
        isPenaltyActive: false,
        selectedSuit: gameState.chosenSuit,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      }).valid;
      
      if (canPlayDrawnCard) {
        if (isSkipCard(drawnCard) && drawnCard.v === selectedCard.v) {
          actions.push({
            type: 'PLAY',
            s: drawnCard.s,
            v: drawnCard.v,
          });
          
          currentCard = drawnCard;
          updatedGameState = { ...gameState, currentCard };
          currentHand = currentHand.filter(c => c !== drawnCard);
          
          const newPotentialFollowUps = currentHand.filter(card => {
            const canPlay = getNextAction({
              prevCard: currentCard,
              playedCard: card,
              isPenaltyActive: false,
              selectedSuit: gameState.chosenSuit,
              currentPenaltyCount: 0,
              nextPlayerPenaltyCount: 0,
            }).valid;
            return canPlay && !isSkipCard(card);
          });
          
          if (newPotentialFollowUps.length > 0) {
            const bestNonSkip = newPotentialFollowUps.sort((a, b) => {
              const lastSkip = currentCard;
              
              const aSameSuit = a.s === lastSkip.s ? 1000 : 0;
              const bSameSuit = b.s === lastSkip.s ? 1000 : 0;
              
              const aValue = -getCardValue(a);
              const bValue = -getCardValue(b);
              
              return (bSameSuit + bValue) - (aSameSuit + aValue);
            })[0];
            
            actions.push({
              type: 'PLAY',
              v: bestNonSkip.v,
              s: bestNonSkip.s,
            });
            
            const nonSkipResult = getNextAction({
              prevCard: currentCard,
              playedCard: bestNonSkip,
              isPenaltyActive: false,
              selectedSuit: gameState.chosenSuit,
              currentPenaltyCount: 0,
              nextPlayerPenaltyCount: 0,
            });
            
            if (nonSkipResult.allowSuitChoice) {
              newSuit = chooseBestSuit(
                currentHand.filter(c => c !== bestNonSkip),
                bestNonSkip,
                updatedGameState,
                opponentModel
              );
            }
            
            foundMatchingCard = true;
            break;
          }
          
          continue;
        } else {
          actions.push({
            type: 'PLAY',
            s: drawnCard.s,
            v: drawnCard.v,
          });
          
          const drawnResult = getNextAction({
            prevCard: currentCard,
            playedCard: drawnCard,
            isPenaltyActive: false,
            selectedSuit: gameState.chosenSuit,
            currentPenaltyCount: 0,
            nextPlayerPenaltyCount: 0,
          });
          
          if (drawnResult.allowSuitChoice) {
            newSuit = chooseBestSuit(
              currentHand.filter(c => c !== drawnCard),
              drawnCard,
              updatedGameState,
              opponentModel
            );
          }
          
          foundMatchingCard = true;
          break;
        }
      }
      
      const drawActions = actions.filter(a => a.type === 'DRAW');
      if (drawActions.length >= 3) {
        foundMatchingCard = true;
        break;
      }
    }
    
    const lastAction = actions[actions.length - 1];
    if (lastAction && lastAction.type === 'PLAY' && isSkipCard({v: lastAction.v!, s: lastAction.s!})) {
      if (gameState.deck.length > 0) {
        const drawnCards = gameState.deck.splice(-1, 1);
        const drawnCard = drawnCards[0];
        if (drawnCard) {
          actions.push({
            type: 'DRAW',
            s: drawnCard.s,
            v: drawnCard.v,
          });
        }
      }
    }
  }
  
  const decisionSummary: DecisionSummary = {
    gamePhase: gamePhase.phase,
    opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 
                   opponentModel.cardCount <= 4 ? 'HIGH' : 'MEDIUM',
    chosenStrategy: evaluation.finishingPotential >= 400 ? 'FINISHING' :
                   skipComboUsed ? 'SKIP_COMBO' :
                   evaluation.simulationResult.riskLevel === 'HIGH' ? 'DEFENSIVE' :
                   isControlCard(selectedCard) ? 'CONTROL' : 'TACTICAL',
    alternativesConsidered: cardEvaluations.length,
    lookAheadDepth: 2,
    riskAssessment: evaluation.simulationResult.riskLevel,
    finishingPotential: evaluation.finishingPotential >= 800 ? 'IMMEDIATE' :
                       evaluation.finishingPotential >= 400 ? 'HIGH' :
                       evaluation.finishingPotential >= 200 ? 'MEDIUM' : 'LOW',
    drawStrategy: drawStrategy || undefined,
    skipComboUsed: skipComboUsed
  };
  
  return {
    cards: actions,
    newSuit,
    activePenaltyCount: penalty,
    decisionSummary
  };
};

const getPlayableCards = (hand: CardType[], gameState: GameState): CardType[] => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;
  const isPenaltyActive = (gameState.activePenaltyCount || 0) > 0;

  if (!currentCard) return hand;

  return hand.filter((card) => {
    const result = getNextAction({
      prevCard: currentCard,
      playedCard: card,
      isPenaltyActive,
      selectedSuit: chosenSuit,
      currentPenaltyCount: gameState.activePenaltyCount || 0,
      nextPlayerPenaltyCount: 0,
    });
    return result.valid;
  });
};

export const makeAIMove = async (gameState: GameState): Promise<AIDecision> => {
  const aiPlayerId = Object.keys(gameState.players).find((id) =>
    gameState.players[id].uid.match('ai_bot'),
  ) as string;

  const decision = await makeCompleteAIDecision(gameState, aiPlayerId);
  
  const moveData: MoveData = {
    gameId: gameState.gameId,
    from: aiPlayerId,
    to: getNextPlayer(gameState, aiPlayerId),
    ...decision,
  };

  return moveData;
};

export const createAIPlayer = (
  playerId: string,
  name: string = 'Master AI',
): PlayerInfo => ({
  uid: playerId,
  username: name,
  isAI: true,
  balance: 1000000,
  lives: 999,
  ready: true,
});

export const getNextPlayer = (
  gameState: GameState,
  currentPlayerId: string,
): string => {
  const [player1, player2] = Object.keys(gameState.players);
  return currentPlayerId === player1 ? player2 : player1;
};

export const AI_CONFIGS = {
  HARD: {
    difficulty: AIDifficulty.HARD,
    thinkingDelay: 2500,
    errorProbability: 0.002,
  },
} as const;

export type AIConfigType = (typeof AI_CONFIGS)[keyof typeof AI_CONFIGS];