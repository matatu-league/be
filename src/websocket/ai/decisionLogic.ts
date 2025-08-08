import { GameState, AIDecision, CardType, DrawExpectation, ActionCardType, Suit } from './types';
import { isPenaltyDefenseCard } from './cardUtils';
import { analyzeGamePhase, buildEnhancedOpponentModel, analyzeDrawingExpectation } from './gameAnalysis';
import { evaluateCardStrategically, chooseBestSuit, selectBestCard } from './cardEvaluation';
import { findOptimalPlaySequence } from './playStrategies';
import { getNextAction } from '../../../rules/rules';
import { executePenaltyDrawing, executeSmartDrawing } from './drawingLogic';
import { isNormalCard, isHighValueCard, isSkipCard } from './cardUtils';

export const getPlayableCards = (hand: CardType[], gameState: GameState): CardType[] => {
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

export const makeCompleteAIDecision = async (
  gameState: GameState,
  aiPlayerId: string,
): Promise<AIDecision> => {
  const gamePhase = analyzeGamePhase(gameState);
  const opponentModel = buildEnhancedOpponentModel(gameState, aiPlayerId, gamePhase);
  const aiHand = gameState.players[aiPlayerId].hand;
  let penalty = gameState.activePenaltyCount || 0;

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
  
  // Handle game-ending scenario with one card
  
  
  if (aiHand.length === 1) {
    
    if (aiHand[0].v === 15) {
      // AI must draw if no playable cards
      console.log(`AI Hand:===X`, aiHand);  
    }
    const card = aiHand[0];
    const actionResult = getNextAction({
      prevCard: gameState.currentCard,
      playedCard: card,
      isPenaltyActive: penalty > 0,
      selectedSuit: gameState.chosenSuit,
      currentPenaltyCount: penalty,
      nextPlayerPenaltyCount: 0,
    });

    if (actionResult.valid) {
      const actions: ActionCardType[] = [{
        type: 'PLAY',
        v: card.v,
        s: card.s,
      }];

      return {
        cards: actions,
        newSuit: undefined,
        activePenaltyCount: 0,
        decisionSummary: {
          gamePhase: gamePhase.phase,
          opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 'LOW',
          chosenStrategy: 'GAME_ENDING',
          alternativesConsidered: 1,
          lookAheadDepth: 0,
          riskAssessment: 'NONE',
          finishingPotential: 'COMPLETE',
        },
      };
    }
  }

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
        const actions: ActionCardType[] = [{
          type: 'PLAY',
          v: bestDefense.v,
          s: bestDefense.s,
        }];
        
        let newSuit: Suit | undefined;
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
    
    return {
      cards: penaltyDrawActions,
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
    
    let newSuit: Suit | undefined;
    let drawStrategy = drawResult.shouldContinue ? 'SMART_DRAW_AND_PLAY' : 'STRATEGIC_DRAW';
    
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
      cards: drawResult.actions, 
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
  
  // Evaluate all playable cards to find the best one
  const cardEvaluations = playableCards.map((card) => 
    evaluateCardStrategically(card, gameState, aiPlayerId, gamePhase, opponentModel)
  );
  
  // Check if any card has priority 1 (normal card to play first)
  const shouldPrioritizeNormal = cardEvaluations.some(evaluation => evaluation.priority === 1);
  
  if (shouldPrioritizeNormal) {
    // Select the highest-scored card (should be normal card with priority 1)
    cardEvaluations.sort((a, b) => b.score - a.score);
    const selectedCard = cardEvaluations[0].card;
    const evaluation = cardEvaluations[0];
    
    const actions: ActionCardType[] = [{
      type: 'PLAY',
      v: selectedCard.v,
      s: selectedCard.s,
    }];
    
    const result = getNextAction({
      prevCard: gameState.currentCard,
      playedCard: selectedCard,
      isPenaltyActive: penalty > 0,
      selectedSuit: gameState.chosenSuit,
      currentPenaltyCount: penalty,
      nextPlayerPenaltyCount: 0,
    });
    
    let newSuit: Suit | undefined;
    if (result.allowSuitChoice) {
      newSuit = chooseBestSuit(
        aiHand.filter(c => c !== selectedCard), 
        selectedCard, 
        gameState, 
        opponentModel
      );
    }
    
    penalty = result.nextPlayerPenaltyCount;
    
    return {
      cards: actions,
      newSuit,
      activePenaltyCount: penalty,
      decisionSummary: {
        gamePhase: gamePhase.phase,
        opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 
                       opponentModel.cardCount <= 4 ? 'HIGH' : 'MEDIUM',
        chosenStrategy: isNormalCard(selectedCard) ? 'SINGLE_PLAY' : 'TACTICAL',
        alternativesConsidered: cardEvaluations.length,
        lookAheadDepth: 2,
        riskAssessment: evaluation.simulationResult.riskLevel,
        finishingPotential: evaluation.finishingPotential >= 400 ? 'HIGH' : 'MEDIUM',
        skipComboUsed: false
      }
    };
  }
  
  // Try to maximize card plays only if skip cards can finish the game
  if (gameState.currentCard && playableCards.length > 0) {
    const hasSkipCards = playableCards.some(isSkipCard);
    if (hasSkipCards) {
      const maximizationResult = findOptimalPlaySequence(
        aiHand, 
        gameState, 
        gameState.currentCard
      );
      
      // Use maximization only if skip cards can clear the hand
      if (maximizationResult.usedSkipCombo && maximizationResult.finalHandSize === 0) {
        return {
          cards: maximizationResult.actions,
          newSuit: maximizationResult.newSuit,
          activePenaltyCount: 0,
          decisionSummary: {
            gamePhase: gamePhase.phase,
            opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 'MEDIUM',
            chosenStrategy: 'MAXIMIZED_COMBO',
            alternativesConsidered: playableCards.length,
            lookAheadDepth: 3,
            riskAssessment: 'AGGRESSIVE',
            finishingPotential: 'IMMEDIATE',
            skipComboUsed: true
          }
        };
      }
    }
  }
  
  // Define normal card values for prioritization in early game
  const normalCardValues = [4, 5, 6, 8, 9, 10, 12, 13];
  
  // Sort playable cards with consistent early game prioritization
  const sortedPlayableCards = [...playableCards].sort((a, b) => {
    if (gamePhase.phase === 'EARLY') {
      const aIsNormal = isNormalCard(a) && normalCardValues.includes(a.v);
      const bIsNormal = isNormalCard(b) && normalCardValues.includes(a.v);
      
      // In early game: prioritize normal cards over special cards
      if (aIsNormal && !bIsNormal) return -1;
      if (!aIsNormal && bIsNormal) return 1;
      
      // Among normal cards, prioritize higher values (13 > 12 > 10 > 9 > 8 > 6 > 5 > 4)
      if (aIsNormal && bIsNormal) {
        return b.v - a.v; // Higher values first
      }
      
      // Among special cards, use lower values first (save high-value specials)
      if (!aIsNormal && !bIsNormal) {
        return a.v - b.v;
      }
    }
    
    // Default sorting for other game phases
    return 0;
  });
  
  // Evaluate cards strategically, prioritizing normal cards when skips can't finish
  const cardEvaluationsFallback = sortedPlayableCards.map((card) => 
    evaluateCardStrategically(card, gameState, aiPlayerId, gamePhase, opponentModel)
  );
  
  // Apply early game boost to high-value normal cards
  if (gamePhase.phase === 'EARLY') {
    cardEvaluationsFallback.forEach(evaluation => {
      const card = evaluation.card;
      const isHighValueNormal = isNormalCard(card) && normalCardValues.includes(card.v) && card.v >= 10;
      
      if (isHighValueNormal) {
        evaluation.score += (card.v * 10); // 13 gets +130, 12 gets +120, 10 gets +100
      }
    });
  }
  
  // Sort by adjusted scores
  cardEvaluationsFallback.sort((a, b) => b.score - a.score);
  
  const selectedCard = cardEvaluationsFallback[0].card;
  const evaluation = cardEvaluationsFallback[0];
  
  const actions: ActionCardType[] = [{
    type: 'PLAY',
    v: selectedCard.v,
    s: selectedCard.s,
  }];
  
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: selectedCard,
    isPenaltyActive: penalty > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: penalty,
    nextPlayerPenaltyCount: 0,
  });
  
  let newSuit: Suit | undefined;
  if (result.allowSuitChoice) {
    newSuit = chooseBestSuit(
      aiHand.filter(c => c !== selectedCard), 
      selectedCard, 
      gameState, 
      opponentModel
    );
  }
  
  penalty = result.nextPlayerPenaltyCount;
  
  return {
    cards: actions,
    newSuit,
    activePenaltyCount: penalty,
    decisionSummary: {
      gamePhase: gamePhase.phase,
      opponentThreat: opponentModel.aboutToWin ? 'CRITICAL' : 
                     opponentModel.cardCount <= 4 ? 'HIGH' : 'MEDIUM',
      chosenStrategy: isNormalCard(selectedCard) ? 'SINGLE_PLAY' : 'TACTICAL',
      alternativesConsidered: cardEvaluationsFallback.length,
      lookAheadDepth: 2,
      riskAssessment: evaluation.simulationResult.riskLevel,
      finishingPotential: evaluation.finishingPotential >= 400 ? 'HIGH' : 'MEDIUM',
      skipComboUsed: false
    }
  };
};