import { GameState, MoveData } from '../../types';
import { endGame } from '../endGame';

/**
 * Calculates the total value of cards in a player's hand for cutting card scenarios
 */
export const calculateHandValue = (cards: any[]): number => {
  return cards.reduce((sum, card) => {
    if (card.s === 'S' && card.v === 15) return sum + 60; // Ace of Spades
    if (card.v === 2) return sum + 20; // Twos
    if (card.v === 3) return sum + 30; // Threes
    return sum + Number(card.v);
  }, 0);
};

/**
 * Builds card totals summary for all players
 */
export const buildCardTotals = (gameState: GameState): Record<string, number> => {
  const cardTotals: Record<string, number> = {};
  
  Object.keys(gameState.players).forEach((playerId) => {
    cardTotals[playerId] = calculateHandValue(gameState.players[playerId].hand);
  });
  
  return cardTotals;
};

/**
 * Determines winner based on lowest card total
 */
export const determineWinnerByCardTotal = (gameState: GameState): { winner: string; loser: string; cardTotals: Record<string, number> } => {
  const allPlayers = Object.keys(gameState.players);
  
  const playerCardSums = allPlayers.map((id) => ({
    id,
    totalValue: calculateHandValue(gameState.players[id].hand)
  }));

  // Sort by total value (lowest first)
  playerCardSums.sort((a, b) => a.totalValue - b.totalValue);

  // Build card totals summary
  const cardTotals = buildCardTotals(gameState);

  return {
    winner: playerCardSums[0].id,
    loser: playerCardSums[1].id,
    cardTotals
  };
};

/**
 * Checks if a player has won by playing all their cards
 */
export const checkNoCardsWin = (
  gameState: GameState,
  gameId: string,
  playerId: string,
  moveData: MoveData
): boolean => {
  // Check if player has only 1 card left (will be 0 after this move)
  console.log('====================================');
  console.log('Checking if player has no cards left:', playerId, gameState.players[playerId].hand);
  console.log('====================================');
  if (gameState.players[playerId].hand.length === 0) {
    const opponent = Object.keys(gameState.players).find(
      (id) => id !== playerId,
    );
    
    endGame({
      gameId,
      winner: playerId,
      loser: opponent,
      reason: 'NO_CARDS',
      additionalData: moveData,
    });
    
    return true;
  }
  
  return false;
};

/**
 * Checks if game ends due to cutting card being played
 */
export const checkCuttingCardWin = (
  gameState: GameState,
  gameId: string,
  moveData: any
): boolean => {
  const winnerData = determineWinnerByCardTotal(gameState);
  
  endGame({
    gameId,
    winner: winnerData.winner,
    loser: winnerData.loser,
    reason: 'CUTTING_CARD',
    additionalData: {
      ...moveData,
      cardTotals: winnerData.cardTotals,
    },
  });
  
  return true;
};

/**
 * Main function to check all game end conditions
 */
export const checkGameEndConditions = (
  gameState: GameState,
  gameId: string,
  playerId: string,
  cuttingCardPlayed: boolean,
  moveData: any,
): boolean => {
  // Check if player has won by playing all cards
  if (checkNoCardsWin(gameState, gameId, playerId, moveData)) {
    return true;
  }

  // Check cutting card condition
  if (cuttingCardPlayed) {
    return checkCuttingCardWin(gameState, gameId, moveData);
  }

  return false;
};