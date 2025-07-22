const { playerGameMap, gameStates } = require("./state");

// --- Sample Users ---
const dbUser = {
  uid: "t2MhZVmRGKeGa10aEYFi4P9aDCi1",
  // other user props...
};

const dbOpponent = {
  uid: "iHMzzte0vLZG4QTbWbQS8wYdve22",
  // other user props...
};

// --- Sample Game State ---
const gameState = {
  gameId: "px595995i5idlqjze9vv5k",
  players: {
    "t2MhZVmRGKeGa10aEYFi4P9aDCi1": {
      id: "t2MhZVmRGKeGa10aEYFi4P9aDCi1",
      uid: "t2MhZVmRGKeGa10aEYFi4P9aDCi1",
      hand: [
        { v: 11, s: "H" },
        { v: 12, s: "H" },
        { v: 9, s: "S" },
        { v: 15, s: "H" },
        { v: 9, s: "C" },
        { v: 8, s: "H" },
        { v: 2, s: "D" },
      ],
      username: "1swaib",
      avatar: 1,
      balance: 1000,
      hasUsedLife: false,
      ready: true,
      stake: 200,
      lives: 3,
      status: "PLAYING",
    },
    "iHMzzte0vLZG4QTbWbQS8wYdve22": {
      id: "iHMzzte0vLZG4QTbWbQS8wYdve22",
      uid: "iHMzzte0vLZG4QTbWbQS8wYdve22",
      hand: [
        { v: 8, s: "S" },
        { v: 2, s: "S" },
        { v: 11, s: "D" },
        { v: 9, s: "D" },
        { v: 10, s: "D" },
        { v: 12, s: "D" },
        { v: 10, s: "C" },
      ],
      username: "TestOpponent",
      avatar: 1,
      balance: 1500,
      hasUsedLife: false,
      ready: true,
      stake: 200,
      lives: 2,
      status: "PLAYING",
    },
  },
  status: "ACTIVE",
  userId: "t2MhZVmRGKeGa10aEYFi4P9aDCi1",
  currentTurn: "t2MhZVmRGKeGa10aEYFi4P9aDCi1",
  cuttingCard: { v: 4, s: "C" },
  deck: [
    { v: 3, s: "C" },
    { v: 13, s: "S" },
    { v: 11, s: "S" },
    { v: 8, s: "C" },
    { v: 15, s: "S" },
    { v: 3, s: "D" },
    { v: 6, s: "S" },
    { v: 13, s: "H" },
    { v: 5, s: "H" },
    { v: 6, s: "H" },
    { v: 7, s: "S" },
    { v: 4, s: "D" },
    { v: 12, s: "S" },
    { v: 7, s: "H" },
    { v: 11, s: "C" },
    { v: 4, s: "S" },
    { v: 5, s: "D" },
    { v: 4, s: "H" },
    { v: 3, s: "H" },
    { v: 7, s: "C" },
    { v: 15, s: "C" },
    { v: 15, s: "D" },
    { v: 2, s: "H" },
    { v: 7, s: "D" },
    { v: 12, s: "C" },
    { v: 9, s: "H" },
    { v: 13, s: "C" },
    { v: 8, s: "D" },
    { v: 6, s: "D" },
    { v: 10, s: "H" },
    { v: 5, s: "C" },
    { v: 50, s: "R" },
    { v: 3, s: "S" },
    { v: 2, s: "C" },
    { v: 50, s: "B" },
    { v: 6, s: "C" },
    { v: 13, s: "D" },
    { v: 10, s: "S" },
    { v: 5, s: "S" },
  ],
  ready: {},
  playedCards: [],
  currentCard: null,
  chosenSuit: null,
  createdAt: "2025-07-12T03:13:22.828Z",
  turnExpiresAt: Date.now() + 10 * 24 * 60 * 60 * 1000,
  stake: 200,
  activePenaltyCount: 0,
  isBattle: false,
  actions: [],
};

// --- Function to register game state ---
function registerGameState(gameState, user1, user2) {
  playerGameMap.set(user1.uid, gameState.gameId);
  playerGameMap.set(user2.uid, gameState.gameId);
  gameStates.set(gameState.gameId, gameState);
}

// --- Run registration ---
// registerGameState(gameState, dbUser, dbOpponent);

// --- Log results ---
// console.log("playerGameMap:", [...playerGameMap.entries()]);
// console.log("gameStates:", [...gameStates.entries()]);
