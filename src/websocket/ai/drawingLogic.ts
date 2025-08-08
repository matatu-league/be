import { GameState, ActionCardType, CardType, DrawExpectation } from '../types';
import { getNextAction } from '../../../rules/rules';
import { selectBestCard } from './cardEvaluation';
import { getPlayableCards } from './decisionLogic';
import { isSkipCard } from './cardUtils';

export const executePenaltyDrawing = (
  gameState: GameState,
  penaltyCount: number
): { actions: ActionCardType[], remainingPenalty: number } => {
  const actions: ActionCardType[] = [];
  
  const cardCount = Math.min(penaltyCount, gameState.deck.length);
  
  const drawnCards = gameState.deck.splice(-cardCount, cardCount);
  
  drawnCards.forEach((drawnCard) => {
    actions.push({
      type: 'DRAW',
      s: drawnCard.s,
      v: drawnCard.v,
    });
  });
  
  const remainingPenalty = Math.max(0, penaltyCount - actions.length);
  
  return { actions, remainingPenalty };
};

export const executeSmartDrawing = async (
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
  
  const initialDrawCount = Math.min(drawCount, gameState.deck.length);
  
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