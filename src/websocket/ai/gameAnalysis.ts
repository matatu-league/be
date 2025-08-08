import { GameState, GamePhase, OpponentModel, DrawExpectation, CardType, Suit } from '../types';
import { getPlayableCards } from './decisionLogic';

export const analyzeGamePhase = (gameState: GameState): GamePhase => {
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

export const buildEnhancedOpponentModel = (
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

export const analyzeDrawingExpectation = (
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