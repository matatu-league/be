// @ts-nocheck
import { GameState, MoveData } from '../../types';
import { endGame } from '../endGame';

/**
 * Calculates the total value of cards in a player's hand for scoring.
 * Whot Rules: 
 * - Numbers (1-14) = Face Value
 * - Whot (20) = 20
 */
export const calculateHandValue = (cards: any[]): number => {
  return cards.reduce((sum, card) => {
    return sum + Number(card.v);
  }, 0);
};

/**
 * Builds card totals summary for all players
 */
export const buildCardTotals = (
  gameState: GameState,
): Record<string, number> => {
  const cardTotals: Record<string, number> = {};

  Object.keys(gameState.players).forEach((playerId) => {
    cardTotals[playerId] = calculateHandValue(gameState.players[playerId].hand);
  });

  return cardTotals;
};

/**
 * Determines winner based on lowest card total
 * (Used for Timeouts or forced endings)
 */
export const determineWinnerByCardTotal = (
  gameState: GameState,
): {
  winner: string;
  loser: string;
  cardTotals: Record<string, number>;
} => {
  const allPlayers = Object.keys(gameState.players);

  const totals = allPlayers.map((id) => ({
    id,
    total: calculateHandValue(gameState.players[id].hand),
  }));

  const cardTotals = buildCardTotals(gameState);

  // Sort by total ascending (Lowest score wins)
  totals.sort((a, b) => a.total - b.total);

  const winner = totals[0].id;
  // If tie or multiple players, simpler logic here for 2-player game
  const loser = totals[1] ? totals[1].id : winner;

  return { winner, loser, cardTotals };
};

/**
 * Checks if a player has won by playing all their cards (Check Up)
 */
export const checkNoCardsWin = (
  gameState: GameState,
  gameId: string,
  playerId: string,
  moveData: MoveData,
  models?: any // ✅ Accept injected models
): boolean => {
  const { players } = gameState;
  const player = players[playerId];

  // If the player has no cards left after this move
  if (player.hand.length === 0) {
    const opponentId = Object.keys(players).find((id) => id !== playerId);
    if (!opponentId) {
      console.error('No opponent found in checkNoCardsWin');
      return false;
    }

    const { _id: loserUid, stake: loserStake } = players[opponentId];
    
    // ✅ Pass models to endGame
    endGame({
      gameId,
      winner: playerId,
      loser: { _id: loserUid, stake: loserStake },
      reason: 'CHECK_UP', // Whot terminology for finishing
      additionalData: moveData,
      models: models, 
    });

    return true;
  }

  return false;
};

/**
 * Main function to check all game end conditions
 * Updated to match signature in moves.ts
 */
export const checkGameEndConditions = (
  gameState: GameState,
  gameId: string,
  playerId: string,
  isWin: boolean, // Was cuttingCardPlayed, now represents if move resulted in empty hand
  moveData: any,
  models?: any // ✅ Accept injected models
): boolean => {
  
  // 1. Check direct win (Empty Hand)
  if (isWin) {
    return checkNoCardsWin(gameState, gameId, playerId, moveData, models);
  }

  // 2. Safety check: Double check hand size
  if (gameState.players[playerId].hand.length === 0) {
    return checkNoCardsWin(gameState, gameId, playerId, moveData, models);
  }

  // Whot does not have a "Cutting Card" end condition like Matatu/Sevens
  // where playing a 7 ends the game immediately regardless of hand size.
  // Game only ends on empty hand.

  return false;
};