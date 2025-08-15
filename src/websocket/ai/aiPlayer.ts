import { validateMove } from '../handlers/moves/validation';
import { CardType, GameState, MoveData, PlayerInfo, Suit } from '../types';

enum AIDifficulty {
  HARD = 'HARD',
}

interface AIConfig {
  difficulty: AIDifficulty;
  thinkingDelay: number;
  errorProbability: number;
}

export interface GameRules {
  skipCards: number[];
  penaltyCards: number[];
  cuttingCards: number[];
  masterCards: number[];
  controlSuits: Suit[];
  complexityThresholds: {
    highHandSize: number;
    veryHighHandSize: number;
    lowHandSize: number;
  };
  validateMove: (
    gameState: GameState,
    playerId: string,
    cards: ActionCardType[],
    newSuit?: Suit,
    activePenaltyCount?: number
  ) => { isValid: boolean; error?: string };
  getNextAction: (params: {
    prevCard: CardType;
    playedCard: CardType;
    isPenaltyActive: boolean;
    selectedSuit?: Suit;
    currentPenaltyCount: number;
    nextPlayerPenaltyCount: number;
  }) => { valid: boolean; action?: string; type?: string; nextPlayerPenaltyCount?: number; currentPenaltyCount?: number; message?: string };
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

const isNormalCard = (card: CardType, gameRules: GameRules): boolean => {
  return !isControlCard(card, gameRules) && !isSkipCard(card, gameRules) && !gameRules.controlSuits.includes(card.s);
};

const isControlCard = (card: CardType, gameRules: GameRules): boolean => {
  return (
    gameRules.controlSuits.includes(card.s) ||
    gameRules.masterCards.includes(card.v) ||
    gameRules.skipCards.includes(card.v) ||
    gameRules.penaltyCards.includes(card.v) ||
    gameRules.cuttingCards.includes(card.v)
  );
};

const isCuttingCard = (card: CardType, gameRules: GameRules): boolean => {
  return gameRules.cuttingCards.includes(card.v);
};

const isHighValueCard = (card: CardType, gameRules: GameRules): boolean => {
  return card.v >= 10 && !isControlCard(card, gameRules);
};

const isSkipCard = (card: CardType, gameRules: GameRules): boolean => {
  return gameRules.skipCards.includes(card.v);
};

const isMasterCard = (card: CardType, gameRules: GameRules): boolean => {
  return gameRules.masterCards.includes(card.v);
};

const isPenaltyCard = (card: CardType, gameRules: GameRules): boolean => {
  return gameRules.penaltyCards.includes(card.v) || gameRules.controlSuits.includes(card.s);
};

const isPenaltyDefenseCard = (card: CardType, gameRules: GameRules): boolean => {
  return (
    gameRules.controlSuits.includes(card.s) ||
    gameRules.penaltyCards.includes(card.v) ||
    (gameRules.masterCards.includes(card.v) && card.s === 'S')
  );
};

const getCardValue = (card: CardType, gameRules: GameRules): number => {
  if (gameRules.controlSuits.includes(card.s)) return 15;
  return card.v;
};

const calculateHandValue = (hand: CardType[], gameRules: GameRules): number => {
  return hand.reduce((total, card) => total + getCardValue(card, gameRules), 0);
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
  opponentModel: OpponentModel,
  gameRules: GameRules
): DrawExpectation => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;
  const deck = gameState.deck;
  
  const expectedSuits: Suit[] = [];
  const expectedValues: number[] = [];
  
  if (currentCard) {
    const targetSuit = chosenSuit || currentCard.s;
    if (!gameRules.controlSuits.includes(targetSuit)) {
      expectedSuits.push(targetSuit);
    }
    
    if (!gameRules.skipCards.includes(currentCard.v) && !gameRules.penaltyCards.includes(currentCard.v) && !gameRules.cuttingCards.includes(currentCard.v) && !gameRules.masterCards.includes(currentCard.v)) {
      expectedValues.push(currentCard.v);
    }
    
    expectedValues.push(...gameRules.skipCards, ...gameRules.penaltyCards, ...gameRules.cuttingCards, ...gameRules.masterCards);
    expectedSuits.push(...gameRules.controlSuits);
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
  const playableCards = getPlayableCards(aiHand, gameState, gameRules);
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

const getPlayableCards = (hand: CardType[], gameState: GameState, gameRules: GameRules): CardType[] => {
  const currentCard = gameState.currentCard;
  const chosenSuit = gameState.chosenSuit;
  const isPenaltyActive = (gameState.activePenaltyCount || 0) > 0;

  if (!currentCard) return hand;

  return hand.filter((card) => {
    const result = gameRules.getNextAction({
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

const makeCompleteAIDecision = async (gameState: GameState, aiPlayerId: string, gameRules: GameRules): Promise<AIDecision> => {
  const gamePhase = analyzeGamePhase(gameState);
  const opponentModel = buildEnhancedOpponentModel(gameState, aiPlayerId, gamePhase);
  const aiHand = gameState.players[aiPlayerId].hand;
  const playableCards = getPlayableCards(aiHand, gameState, gameRules);
  const drawExpectation = analyzeDrawingExpectation(gameState, aiHand, gamePhase, opponentModel, gameRules);
  const isPenaltyActive = (gameState.activePenaltyCount || 0) > 0;

  let cards: ActionCardType[] = [];
  let newSuit: Suit | undefined;
  let strategy = 'STANDARD_PLAY';
  let riskAssessment = 'MEDIUM';
  let skipComboUsed = false;

  // Helper to evaluate card priority
  const evaluateCard = (card: CardType): CardEvaluation => {
    let score = getCardValue(card, gameRules);
    const isControl = isControlCard(card, gameRules);
    const isHighValue = isHighValueCard(card, gameRules);
    const isSkip = isSkipCard(card, gameRules);
    const isMaster = isMasterCard(card, gameRules);

    if (gamePhase.phase === 'LATE' && isHighValue) score += 20;
    if (opponentModel.aboutToWin && isMaster) score += 50;
    if (isSkip) score += 30;
    if (isControl) score += 15;

    return {
      card,
      score,
      isControl,
      isHighValue,
      isCuttingCard: isCuttingCard(card, gameRules),
      priority: score,
      strategicValue: score,
      simulationResult: { 
        finalHandSize: aiHand.length - 1, 
        finalHandValue: calculateHandValue(aiHand, gameRules) - getCardValue(card, gameRules), 
        opponentPenalty: 0, 
        winProbability: 0.5, 
        riskLevel: 'MEDIUM', 
        vulnerabilityScore: 0 
      },
      penaltyRisk: isMaster ? 0 : 10,
      finishingPotential: aiHand.length === 1 ? 100 : isHighValue ? 30 : 10,
    };
  };

  // Handle active penalty
  if (isPenaltyActive && gameState.currentCard) {
    const prevCard = gameState.currentCard;
    const penaltyCards = playableCards.filter(card => 
      isPenaltyCard(card, gameRules) && 
      (card.s === (gameState.chosenSuit || prevCard.s) || card.v === prevCard.v || gameRules.controlSuits.includes(card.s))
    );

    if (penaltyCards.length > 0) {
      // Select the best penalty card based on score
      const bestPenaltyCard = penaltyCards.reduce((best, card) => {
        const evalCard = evaluateCard(card);
        return evalCard.score > (evaluateCard(best).score || 0) ? card : best;
      }, penaltyCards[0]);
      
      strategy = 'PENALTY_RESPONSE';
      riskAssessment = 'HIGH';
      cards = [{ type: 'PLAY', v: bestPenaltyCard.v, s: bestPenaltyCard.s }];

      // Calculate nextPlayerPenaltyCount for the played card
      const actionResult = gameRules.getNextAction({
        prevCard,
        playedCard: bestPenaltyCard,
        isPenaltyActive: true,
        selectedSuit: gameState.chosenSuit || null,
        currentPenaltyCount: gameState.activePenaltyCount || 0,
        nextPlayerPenaltyCount: 0,
      });

      return {
        cards,
        newSuit,
        activePenaltyCount: actionResult.nextPlayerPenaltyCount || 0,
        drawCount: 0,
        decisionSummary: {
          gamePhase: gamePhase.phase,
          opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 'STABLE',
          chosenStrategy: strategy,
          alternativesConsidered: penaltyCards.length,
          lookAheadDepth: 1,
          riskAssessment,
          finishingPotential: aiHand.length <= 2 ? 'HIGH' : 'MEDIUM',
          skipComboUsed: false,
        }
      };
    } else if (gameState.deck.length > 0) {
      // Draw the penalty cards
      const prevCardValue = prevCard.v;
      let drawCount = 0;
      if (prevCardValue === 2) drawCount = 2;
      else if (prevCardValue === 3) drawCount = 3;
      else if (prevCardValue === 50) drawCount = 5;

      cards = Array.from({ length: drawCount }, (_, i) => ({
        type: 'DRAW',
        v: gameState.deck[gameState.deck.length - 1 - i]?.v,
        s: gameState.deck[gameState.deck.length - 1 - i]?.s,
      }));

      strategy = 'PENALTY_DRAW';
      riskAssessment = 'HIGH';

      return {
        cards,
        newSuit,
        activePenaltyCount: 0, // Penalty is cleared after drawing
        drawCount,
        decisionSummary: {
          gamePhase: gamePhase.phase,
          opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 'STABLE',
          chosenStrategy: strategy,
          alternativesConsidered: 0,
          lookAheadDepth: 1,
          riskAssessment,
          finishingPotential: aiHand.length <= 2 ? 'HIGH' : 'MEDIUM',
          drawStrategy: 'FORCED_PENALTY',
        }
      };
    }
  }

  // Prioritize finishing if only one card left
  if (aiHand.length === 1 && playableCards.length === 1) {
    strategy = 'FINISHING_PLAY';
    riskAssessment = 'LOW';
    cards = [{ type: 'PLAY', v: playableCards[0].v, s: playableCards[0].s }];
    if (isMasterCard(playableCards[0], gameRules)) {
      newSuit = ['H', 'D', 'C', 'S'].find(suit => opponentModel.exhaustedSuits.includes(suit)) || 'H';
    }
  }
  // Handle opponent about to win
  else if (opponentModel.aboutToWin) {
    const masterCard = playableCards.find(card => isMasterCard(card, gameRules));
    const penaltyDefense = playableCards.find(card => isPenaltyDefenseCard(card, gameRules));
    if (masterCard) {
      strategy = 'EMERGENCY_DEFENSE';
      riskAssessment = 'HIGH';
      cards = [{ type: 'PLAY', v: masterCard.v, s: masterCard.s }];
      newSuit = ['H', 'D', 'C', 'S'].find(suit => opponentModel.exhaustedSuits.includes(suit)) || 'H';
    } else if (penaltyDefense) {
      strategy = 'PENALTY_DEFENSE';
      riskAssessment = 'HIGH';
      cards = [{ type: 'PLAY', v: penaltyDefense.v, s: penaltyDefense.s }];
    }
  }
  // Handle multiple skip cards
  else if (playableCards.some(card => isSkipCard(card, gameRules))) {
    const skipCards = playableCards.filter(card => isSkipCard(card, gameRules));
    const nonSkipCards = playableCards.filter(card => !isSkipCard(card, gameRules));
    skipComboUsed = true;
    strategy = 'SKIP_COMBO';
    riskAssessment = 'MEDIUM';

    // Play all skip cards
    cards = skipCards.map(card => ({ type: 'PLAY', v: card.v, s: card.s }));

    // If no non-skip card available, draw a card
    if (nonSkipCards.length === 0 && gameState.deck.length > 0) {
      const drawnCard = gameState.deck[gameState.deck.length - 1];
      cards.push({ type: 'DRAW', v: drawnCard.v, s: drawnCard.s });
      const canPlayDrawn = gameRules.getNextAction({
        prevCard: skipCards[skipCards.length - 1],
        playedCard: drawnCard,
        isPenaltyActive: false,
        selectedSuit: gameState.chosenSuit,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
      }).valid;

      if (canPlayDrawn) {
        cards.push({ type: 'PLAY', v: drawnCard.v, s: drawnCard.s });
        strategy = 'SKIP_COMBO_WITH_DRAW';
      }
    } else if (nonSkipCards.length > 0) {
      // End with a non-skip card
      const bestNonSkip = nonSkipCards.reduce((best, card) => {
        const evalCard = evaluateCard(card);
        return evalCard.score > (evaluateCard(best).score || 0) ? card : best;
      }, nonSkipCards[0]);
      cards.push({ type: 'PLAY', v: bestNonSkip.v, s: bestNonSkip.s });
    }
  }
  // Late game: prioritize high-value cards
  else if (gamePhase.phase === 'LATE' && playableCards.some(card => isHighValueCard(card, gameRules))) {
    const highValueCard = playableCards.filter(card => isHighValueCard(card, gameRules)).reduce((best, card) => {
      const evalCard = evaluateCard(card);
      return evalCard.score > (evaluateCard(best).score || 0) ? card : best;
    }, playableCards.find(card => isHighValueCard(card, gameRules))!);
    strategy = 'HIGH_VALUE_PLAY';
    riskAssessment = 'LOW';
    cards = [{ type: 'PLAY', v: highValueCard.v, s: highValueCard.s }];
  }
  // Default: play highest scoring card
  else if (playableCards.length > 0) {
    const bestCard = playableCards.reduce((best, card) => {
      const evalCard = evaluateCard(card);
      return evalCard.score > (evaluateCard(best).score || 0) ? card : best;
    }, playableCards[0]);
    strategy = 'STANDARD_PLAY';
    cards = [{ type: 'PLAY', v: bestCard.v, s: bestCard.s }];
    if (isMasterCard(bestCard, gameRules)) {
      newSuit = ['H', 'D', 'C', 'S'].find(suit => opponentModel.exhaustedSuits.includes(suit)) || 'H';
    }
  }
  // Fallback: draw a card
  else if (gameState.deck.length > 0) {
    strategy = 'DRAW';
    riskAssessment = 'HIGH';
    const drawnCard = gameState.deck[gameState.deck.length - 1];
    cards = [{ type: 'DRAW', v: drawnCard.v, s: drawnCard.s }];
    const canPlayDrawn = gameRules.getNextAction({
      prevCard: gameState.currentCard,
      playedCard: drawnCard,
      isPenaltyActive: false,
      selectedSuit: gameState.chosenSuit,
      currentPenaltyCount: 0,
      nextPlayerPenaltyCount: 0,
    }).valid;

    if (canPlayDrawn) {
      cards.push({ type: 'PLAY', v: drawnCard.v, s: drawnCard.s });
      strategy = 'DRAW_AND_PLAY';
    }
  }

  // Simulate the sequence to compute the final activePenaltyCount
  let tempPrevCard = gameState.currentCard ? { ...gameState.currentCard } : undefined;
  let tempSelectedSuit = gameState.chosenSuit || null;
  let tempIsPenaltyActive = (gameState.activePenaltyCount || 0) > 0;
  let tempCurrentPenalty = gameState.activePenaltyCount || 0;
  let tempNextPenalty = 0;
  let actionIndex = 0;

  while (actionIndex < cards.length) {
    const action = cards[actionIndex];
    if (action.type === 'PLAY') {
      const playedCard = { v: action.v!, s: action.s! };
      const result = gameRules.getNextAction({
        prevCard: tempPrevCard!,
        playedCard,
        isPenaltyActive: tempIsPenaltyActive,
        selectedSuit: tempSelectedSuit,
        currentPenaltyCount: tempCurrentPenalty,
        nextPlayerPenaltyCount: tempNextPenalty,
      });
      tempPrevCard = playedCard;
      tempSelectedSuit = result.type === 'CHOOSE_SUIT' ? newSuit || null : tempSelectedSuit;
      tempCurrentPenalty = result.currentPenaltyCount || 0;
      tempNextPenalty = result.nextPlayerPenaltyCount || 0;
      tempIsPenaltyActive = tempCurrentPenalty > 0 || tempNextPenalty > 0;
    } else if (action.type === 'DRAW') {
      if (tempIsPenaltyActive) {
        tempCurrentPenalty = 0;
        tempNextPenalty = 0;
        tempIsPenaltyActive = false;
      }
    }
    actionIndex++;
  }
  


  return {
    cards,
    newSuit,
    activePenaltyCount: tempNextPenalty,
    drawCount: cards.filter(c => c.type === 'DRAW').length,
    decisionSummary: {
      gamePhase: gamePhase.phase,
      opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 'STABLE',
      chosenStrategy: strategy,
      alternativesConsidered: playableCards.length,
      lookAheadDepth: 1,
      riskAssessment,
      finishingPotential: aiHand.length <= 2 ? 'HIGH' : 'MEDIUM',
      skipComboUsed,
      drawStrategy: cards.some(c => c.type === 'DRAW') ? strategy : undefined,
    }
  };
};

export const makeAIMove = async (gameState: GameState, gameRules: GameRules): Promise<MoveData> => {
  const aiPlayerId = Object.keys(gameState.players).find((id) =>
    gameState.players[id].uid.match('ai_bot'),
  ) as string;

  // Generate the AI's initial decision
  let decision = await makeCompleteAIDecision(gameState, aiPlayerId, gameRules);

  // Validate the AI's decision
  let validationResult = gameRules.validateMove(
    gameState,
    aiPlayerId,
    decision.cards || [],
    decision.newSuit,
    decision.activePenaltyCount
  );

  // Handle validation failure and attempt to correct based on error message
  if (!validationResult.isValid && validationResult.error) {
    console.error(`AI move validation failed in game ${gameState.gameId}: ${validationResult.error}`);
    const errorMessage = validationResult.error.toLowerCase();

    // Case 1: Invalid suit selection
    if (errorMessage.includes('invalid suit selected')) {
      console.log('Correcting invalid suit selection...');
      const validSuits = ['H', 'D', 'C', 'S'];
      const newSuit = validSuits.find(suit => 
        suit !== decision.newSuit && 
        gameState.players[aiPlayerId].hand.some(card => card.s === suit)
      ) || 'H';

      decision = {
        ...decision,
        newSuit,
        decisionSummary: {
          ...decision.decisionSummary,
          chosenStrategy: 'CORRECTED_SUIT',
          riskAssessment: 'MEDIUM',
        }
      };

      validationResult = gameRules.validateMove(
        gameState,
        aiPlayerId,
        decision.cards || [],
        decision.newSuit,
        decision.activePenaltyCount
      );
    }
    // Case 2: Skip card cannot be the last card
    else if (errorMessage.includes('skip card') && errorMessage.includes('cannot be the last card')) {
      console.log('Correcting skip card sequence...');
      const playCards = decision.cards?.filter(card => card.type === 'PLAY') || [];
      const nonSkipCards = getPlayableCards(gameState.players[aiPlayerId].hand, gameState, gameRules).filter(card => !isSkipCard(card, gameRules));

      if (nonSkipCards.length > 0) {
        const bestNonSkip = nonSkipCards.reduce((best, card) => {
          const score = getCardValue(card, gameRules);
          return score > getCardValue(best, gameRules) ? card : best;
        }, nonSkipCards[0]);

        decision = {
          ...decision,
          cards: [...playCards, { type: 'PLAY', v: bestNonSkip.v, s: bestNonSkip.s }],
          decisionSummary: {
            ...decision.decisionSummary,
            chosenStrategy: 'CORRECTED_SKIP_SEQUENCE',
            skipComboUsed: true,
          }
        };
      } else if (gameState.deck.length > 0) {
        const drawnCard = gameState.deck[gameState.deck.length - 1];
        const newActions: ActionCardType[] = [
          ...playCards,
          { type: 'DRAW', v: drawnCard.v, s: drawnCard.s }
        ];
        const canPlayDrawn = gameRules.getNextAction({
          prevCard: playCards[playCards.length - 1] ? { v: playCards[playCards.length - 1].v, s: playCards[playCards.length - 1].s } : gameState.currentCard,
          playedCard: drawnCard,
          isPenaltyActive: (decision.activePenaltyCount || 0) > 0,
          selectedSuit: gameState.chosenSuit,
          currentPenaltyCount: decision.activePenaltyCount || 0,
          nextPlayerPenaltyCount: 0,
        }).valid;

        if (canPlayDrawn) {
          newActions.push({ type: 'PLAY', v: drawnCard.v, s: drawnCard.s });
        }

        decision = {
          ...decision,
          cards: newActions,
          decisionSummary: {
            ...decision.decisionSummary,
            chosenStrategy: 'CORRECTED_SKIP_SEQUENCE_WITH_DRAW',
            skipComboUsed: true,
            drawStrategy: 'FORCED_AFTER_SKIP'
          }
        };
      }

      validationResult = gameRules.validateMove(
        gameState,
        aiPlayerId,
        decision.cards || [],
        decision.newSuit,
        decision.activePenaltyCount
      );
    }
    // Case 3: Normal card cannot be followed by another card
    else if (errorMessage.includes('normal card') && errorMessage.includes('cannot be followed')) {
      console.log('Correcting normal card sequence...');
      const playCards = decision.cards?.filter(card => card.type === 'PLAY') || [];
      const validCards: ActionCardType[] = [];
      for (let i = 0; i < playCards.length; i++) {
        const card = playCards[i];
        if (!isSkipCard({v: card.v, s: card.s}, gameRules)) {
          validCards.push(card);
          break;
        }
        validCards.push(card);
      }

      decision = {
        ...decision,
        cards: validCards,
        decisionSummary: {
          ...decision.decisionSummary,
          chosenStrategy: 'CORRECTED_NORMAL_SEQUENCE',
          skipComboUsed: validCards.some(card => isSkipCard({v: card.v, s: card.s}, gameRules)),
        }
      };

      validationResult = gameRules.validateMove(
        gameState,
        aiPlayerId,
        decision.cards || [],
        decision.newSuit,
        decision.activePenaltyCount
      );
    }
    // Case 4: Invalid card sequence
    else if (errorMessage.includes('invalid card sequence')) {
      console.log('Correcting invalid card sequence...');
      const playableCards = getPlayableCards(gameState.players[aiPlayerId].hand, gameState, gameRules);
      const normalCard = playableCards.find(card => !isSkipCard(card, gameRules)) || playableCards[0];

      if (normalCard) {
        decision = {
          ...decision,
          cards: [{ type: 'PLAY', v: normalCard.v, s: normalCard.s }],
          decisionSummary: {
            ...decision.decisionSummary,
            chosenStrategy: 'CORRECTED_SINGLE_PLAY',
            skipComboUsed: false,
          }
        };

        validationResult = gameRules.validateMove(
          gameState,
          aiPlayerId,
          decision.cards || [],
          decision.newSuit,
          decision.activePenaltyCount
        );
      }
    }
    // Case 5: Penalty card required
    else if (errorMessage.includes('penalty card') || errorMessage.includes('master card')) {
      console.log('Correcting penalty card requirement...');
      const penaltyCards = getPlayableCards(gameState.players[aiPlayerId].hand, gameState, gameRules).filter(card => 
        isPenaltyCard(card, gameRules) && 
        (card.s === (gameState.chosenSuit || gameState.currentCard?.s) || 
         card.v === gameState.currentCard?.v || 
         gameRules.controlSuits.includes(card.s))
      );

      if (penaltyCards.length > 0) {
        const bestPenaltyCard = penaltyCards.reduce((best, card) => {
          const score = getCardValue(card, gameRules);
          return score > getCardValue(best, gameRules) ? card : best;
        }, penaltyCards[0]);

        decision = {
          ...decision,
          cards: [{ type: 'PLAY', v: bestPenaltyCard.v, s: bestPenaltyCard.s }],
          decisionSummary: {
            ...decision.decisionSummary,
            chosenStrategy: 'CORRECTED_PENALTY_RESPONSE',
            skipComboUsed: false,
          }
        };

        validationResult = gameRules.validateMove(
          gameState,
          aiPlayerId,
          decision.cards || [],
          decision.newSuit,
          decision.activePenaltyCount
        );
      } else if (gameState.deck.length > 0) {
        const prevCard = gameState.currentCard;
        let drawCount = 0;
        if (prevCard && prevCard.v === 2) drawCount = 2;
        else if (prevCard && prevCard.v === 3) drawCount = 3;
        else if (prevCard && prevCard.v === 50) drawCount = 5;

        const newActions: ActionCardType[] = Array.from({ length: drawCount }, (_, i) => ({
          type: 'DRAW',
          v: gameState.deck[gameState.deck.length - 1 - i]?.v,
          s: gameState.deck[gameState.deck.length - 1 - i]?.s,
        }));

        decision = {
          ...decision,
          cards: newActions,
          activePenaltyCount: 0,
          decisionSummary: {
            ...decision.decisionSummary,
            chosenStrategy: 'CORRECTED_PENALTY_DRAW',
            drawStrategy: 'FORCED_PENALTY',
            skipComboUsed: false,
          }
        };

        validationResult = gameRules.validateMove(
          gameState,
          aiPlayerId,
          decision.cards || [],
          undefined,
          decision.activePenaltyCount
        );
      }
    }

    // Final fallback: Draw a card if no correction works
    if (!validationResult.isValid && gameState.deck.length > 0) {
      console.log('Falling back to drawing a card...');
      const drawAction: ActionCardType = {
        type: 'DRAW',
        v: gameState.deck[gameState.deck.length - 1]?.v,
        s: gameState.deck[gameState.deck.length - 1]?.s
      };

      validationResult = gameRules.validateMove(
        gameState,
        aiPlayerId,
        [drawAction],
        undefined,
        decision.activePenaltyCount
      );

      if (validationResult.isValid) {
        const drawnCard = gameState.deck[gameState.deck.length - 1];
        const canPlayDrawn = drawnCard && gameRules.getNextAction({
          prevCard: gameState.currentCard,
          playedCard: drawnCard,
          isPenaltyActive: false,
          selectedSuit: gameState.chosenSuit,
          currentPenaltyCount: 0,
          nextPlayerPenaltyCount: 0,
        }).valid;

        const cards = canPlayDrawn
          ? [
              { type: 'DRAW', v: drawnCard.v, s: drawnCard.s },
              { type: 'PLAY', v: drawnCard.v, s: drawnCard.s }
            ]
          : [drawAction];

        decision = {
          cards,
          activePenaltyCount: 0,
          decisionSummary: {
            ...decision.decisionSummary,
            chosenStrategy: canPlayDrawn ? 'DRAW_AND_PLAY' : 'FALLBACK_DRAW',
            riskAssessment: 'HIGH',
            drawStrategy: 'FORCED'
          }
        };
      } else {
        console.error(`Fallback draw validation failed in game ${gameState.gameId}: ${validationResult.error}`);
        decision = {
          cards: [],
          activePenaltyCount: gameState.activePenaltyCount || 0,
          decisionSummary: {
            gamePhase: analyzeGamePhase(gameState).phase,
            opponentThreat: 'UNKNOWN',
            chosenStrategy: 'ERROR',
            alternativesConsidered: 0,
            lookAheadDepth: 0,
            riskAssessment: 'HIGH',
            finishingPotential: 'NONE',
            drawStrategy: 'FORCED'
          }
        };
      }
    }
  }

  const moveData: MoveData = {
    gameId: gameState.gameId,
    from: aiPlayerId,
    to: getNextPlayer(gameState, aiPlayerId),
    cards: decision.cards || [],
    newSuit: decision.newSuit,
    activePenaltyCount: decision.activePenaltyCount || 0,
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
  avatar: 1,
  stake: { amount: 0, charge: 0, points: 0 },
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