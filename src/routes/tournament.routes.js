import express from "express";
import {
  createTournament,
  updateTournament,
  getTournament,
  getPlayerProgress,
  findEligiblePlayers,
  recordMatchResult
} from "../controllers/tournament.controller";

const router = express.Router();

router.post("/", createTournament);
router.put("/:id", updateTournament);
router.get("/:id", getTournament);
router.get("/:id/progress/:playerId", getPlayerProgress);
router.post("/:id/matchmaking/:playerId", findEligiblePlayers);
router.post("/:id/result", recordMatchResult);

export default router;
