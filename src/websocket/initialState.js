const { gameStates, playerGameMap } = require('./state');

// [
//   ({ v: 7, s: 'S', type: 'DRAW' },
//   { v: 8, s: 'H', type: 'PLAY' },
//   { v: 15, s: 'H', type: 'DRAW' })
// ],

export const testGame = () => {
  const gameState = {
    gameId: 'hgsru70cbilk794omf8z1',
    players: {
      zy3OEw5wQNhGMLuxGZ3ekkYvY7X2: {
        id: 'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
        uid: 'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
        hand: [
          { v: 50, s: 'R' },
          { v: 8, s: 'H' },
        ],
        username: 'swaibu',
        avatar: 53,
        balance: 62025,
        hasUsedLife: true,
        ready: true,
        stake: { amount: 25, charge: 0, points: 5 },
        lives: 1,
        status: 'PLAYING',
      },
      ai_bot_cipher_002: {
        id: 'ai_bot_cipher_002',
        uid: 'ai_bot_cipher_002',
        hand: [
          { v: 6, s: 'S' },
          { v: 3, s: 'D' },
        ],
        username: 'Ainebyona',
        avatar: 48,
        balance: 625,
        hasUsedLife: false,
        ready: true,
        stake: { amount: 25, charge: 0, points: 5 },
        lives: 27,
        status: 'PLAYING',
      },
    },
    status: 'STARTED',
    userId: 'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
    currentTurn: 'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
    cuttingCard: { v: 9, s: 'S' },
    deck: [
      // Special (joker/red 50)

      { v: 11, s: 'H' },

      // Hearts
      { v: 2, s: 'H' },
      // Diamonds
      { v: 2, s: 'D' },
      { v: 12, s: 'S' },
      { v: 13, s: 'S' },
      { v: 7, s: 'C' },

      { v: 10, s: 'S' },
      { v: 11, s: 'C' },
      { v: 3, s: 'H' },

      { v: 4, s: 'D' },
      { v: 5, s: 'D' },
      { v: 6, s: 'D' },
      { v: 7, s: 'D' },
      { v: 9, s: 'D' },
      { v: 10, s: 'D' },
      { v: 4, s: 'H' },
      { v: 11, s: 'D' },
      { v: 9, s: 'H' },
      { v: 12, s: 'D' },
      { v: 15, s: 'H' },
      { v: 7, s: 'S' },
    ],
    ready: {},
    playedCards: [
      // Spades
      { v: 2, s: 'S' },
      { v: 3, s: 'S' },
      { v: 4, s: 'S' },

      // Clubs
      { v: 2, s: 'C' },
      { v: 5, s: 'C' },
      { v: 6, s: 'C' },
      { v: 9, s: 'C' },
      { v: 12, s: 'C' },
      { v: 15, s: 'D' },
    ],
    currentCard: { v: 15, s: 'D' },
    chosenSuit: 'H',
    createdAt: '2025-08-24T17:42:13.133Z',
    stake: { amount: 25, charge: 0, points: 5 },
    activePenaltyCount: 0,
    isBattle: false,
    turnExpiresAt: Date.now() + 1113500,
  };

  playerGameMap.set('zy3OEw5wQNhGMLuxGZ3ekkYvY7X2', gameState.gameId);
  playerGameMap.set('ai_bot_cipher_002', gameState.gameId);
  gameStates.set(gameState.gameId, gameState);
  // gameStates.set(game.gameId, game);
};
