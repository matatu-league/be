import { GameState } from "../types";
import { handleMove, resetAI } from "./player";


export const sampleGameState = {
    gameId: "game_12345",
    players: {
        user1: {
          hand: [{ v: 5, s: 'C' }], // 9♥ can play on 6♥ (same suit)
          penaltyCount: 0,
          isReady: true,
          score: 0,
        },
        user2: {
          hand: Array(5).fill({ v: 4, s: 'D' }),
          penaltyCount: 0,
          isReady: true,
          score: 0,
        },
      },
    userId: "user1",
    currentTurn: "user1",
    cuttingCard: { v: 5, s: "H" },   // 7♥
    playedCards: [{ v: 5, s: "D" }], // 5♦ is the current top
    currentCard: { v: 5, s: "D" },
    chosenSuit: null,
    // Using ISO string for portability
    createdAt: new Date().toISOString(),
    pausedMoveTimeRemaining: null,
    turnExpiresAt: Date.now() + 15000,
    waitTimeout: null,
    moveTimeout: null,
    stake: { charge: 50, amount: 100, points: 10 },
    activePenaltyCount: 0,
    type: "NORMAL",
    // Kept unique vs hands/played where possible
    deck: [
      { v: 10, s: "D" }, { v: 2,  s: "H" }, { v: 14, s: "S" }, { v: 9,  s: "H" },
      { v: 6,  s: "D" }, { v: 11, s: "D" }, { v: 9,  s: "S" }, { v: 4,  s: "H" },
      { v: 6,  s: "S" }, { v: 12, s: "D" }, { v: 3,  s: "D" }, { v: 6,  s: "H" },
      { v: 4,  s: "D" }, { v: 10, s: "H" }, { v: 12, s: "C" }, { v: 8,  s: "C" },
      { v: 13, s: "S" }, { v: 5,  s: "C" }, { v: 14, s: "D" }
    ],
    // Set in TS → array in JSON for simplicity
    ready: ["user1", "user2"],
    status: "ACTIVE",
  };


(async () => {

    try {
      const res = await handleMove(sampleGameState);
      console.log("====================================");
      console.log(res);
      console.log("====================================");
    } catch (err) {
      console.error("Error in handleMove:", err);
    }
  })();

