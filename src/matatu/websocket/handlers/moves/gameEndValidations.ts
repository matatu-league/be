import { GameState, MoveData } from '../../types';
import { endGame } from '../endGame';

/**
 * Calculates the total value of cards in a player's hand for cutting card scenarios
 * Adapts scoring based on active rules (CLASSIC vs JOKERS)
 */
export const calculateHandValue = (cards: any[], rules: 'JOKERS' | 'CLASSIC' = 'JOKERS'): number => {
  return cards.reduce((sum, card) => {
    // Jokers are always 50 (if present)
    if (['R', 'B'].includes(card.s)) return sum + 50;

    if (rules === 'CLASSIC') {
      // CLASSIC RULES:
      // 2 is the only penalty/special card (20 points)
      // 3 is a normal card (3 points)
      // Ace of Spades is a normal Ace (15 points)
      if (card.v === 2) return sum + 20;
      return sum + Number(card.v);
    } else {
      // JOKERS RULES (Default):
      // Ace of Spades is Master Card (60 points)
      // 3 is Penalty Card (30 points)
      // 2 is Penalty Card (20 points)
      if (card.s === 'S' && card.v === 15) return sum + 60; // Ace of Spades
      if (card.v === 2) return sum + 20; // Twos
      if (card.v === 3) return sum + 30; // Threes
      return sum + Number(card.v);
    }
  }, 0);
};

/**
 * Builds card totals summary for all players
 */
export const buildCardTotals = (
  gameState: GameState,
): Record<string, number> => {
  const cardTotals: Record<string, number> = {};
  const rules = gameState.rules || 'JOKERS';

  Object.keys(gameState.players).forEach((playerId) => {
    cardTotals[playerId] = calculateHandValue(gameState.players[playerId].hand, rules);
  });

  return cardTotals;
};

/**
 * Determines winner based on lowest card total
 */
export const determineWinnerByCardTotal = (
  gameState: GameState,
  cutterId: string,
): {
  winner: string;
  loser: string;
  cardTotals: Record<string, number>;
} => {
  const allPlayers = Object.keys(gameState.players);
  const rules = gameState.rules || 'JOKERS';

  // Calculate totals for comparison
  const totals = allPlayers.map((id) => ({
    id,
    total: calculateHandValue(gameState.players[id].hand, rules),
  }));

  // Get summary for return
  const cardTotals = buildCardTotals(gameState);

  // Assumption: 2 Player Game logic based on original snippet
  const [p1, p2] = totals;

  if (p1.total < p2.total) {
    return { winner: p1.id, loser: p2.id, cardTotals };
  }

  if (p2.total < p1.total) {
    return { winner: p2.id, loser: p1.id, cardTotals };
  }

  // Tie → cutter loses
  const loser = cutterId;
  const winner = allPlayers.find((id) => id !== cutterId)!;

  return { winner, loser, cardTotals };
};

/**
 * Checks if a player has won by playing all their cards
 */
export const checkNoCardsWin = (
  gameState: GameState,
  gameId: string,
  playerId: string,
  moveData: MoveData,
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
    endGame({
      gameId,
      winner: playerId,
      loser: { _id: loserUid, stake: loserStake },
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
  playerId: string,
  moveData: any,
): boolean => {
  const response = determineWinnerByCardTotal(gameState, playerId);
  const { _id, stake } = gameState.players[response.loser];
  endGame({
    gameId,
    winner: response.winner,
    loser: { _id, stake },
    reason: 'CUTTING_CARD',
    additionalData: {
      ...moveData,
      cardTotals: response.cardTotals,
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
    return checkCuttingCardWin(gameState, gameId, playerId, moveData);
  }

  return false;
};