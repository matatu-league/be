import express from "express";
import {
  createTournament,
  getTournament,
  getPlayerProgress,
  findEligiblePlayers,
  recordMatchResult
} from "../controllers/tournament.controller";

const router = express.Router();

router.post("/", createTournament);
router.get("/:id", getTournament);
router.get("/:id/progress/:playerId", getPlayerProgress);
router.post("/:id/matchmaking/:playerId", findEligiblePlayers);
router.post("/:id/result", recordMatchResult);

export default router;
