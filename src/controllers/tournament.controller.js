import Tournament from "../models/Tournament";

// Create new tournament
export const createTournament = async (req, res) => {
  try {
    const tournament = await Tournament.create(req.body);
    res.status(201).json(tournament);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Get tournament details
export const getTournament = async (req, res) => {
  try {
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament) return res.status(404).json({ error: "Tournament not found" });
    res.json(tournament);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Get player progress
export const getPlayerProgress = async (req, res) => {
  try {
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament) return res.status(404).json({ error: "Tournament not found" });

    const progress = tournament.playersProgress.find(p => p.playerId.toString() === req.params.playerId);
    if (!progress) return res.status(404).json({ error: "Player not in tournament" });

    res.json(progress);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Matchmaking (simplified placeholder)
export const findEligiblePlayers = async (req, res) => {
  try {
    const { id, playerId } = req.params;
    const tournament = await Tournament.findById(id);
    if (!tournament) return res.status(404).json({ error: "Tournament not found" });

    const player = tournament.playersProgress.find(p => p.playerId.toString() === playerId);
    if (!player) return res.status(404).json({ error: "Player not found" });

    // TODO: implement real eligibility rules
    const eligible = tournament.playersProgress.filter(p =>
      p.playerId.toString() !== playerId &&
      !player.opponentsPlayed.includes(p.playerId)
    );

    res.json(eligible);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Record match result
export const recordMatchResult = async (req, res) => {
  try {
    const { id } = req.params;
    const { playerId, opponentId, result } = req.body;

    const tournament = await Tournament.findById(id);
    if (!tournament) return res.status(404).json({ error: "Tournament not found" });

    const player = tournament.playersProgress.find(p => p.playerId.toString() === playerId);
    if (!player) return res.status(404).json({ error: "Player not in tournament" });

    if (result === "win") {
      if (player.currentLevel >= tournament.levels) {
        player.status = "completed";
        // award prize
      } else {
        player.currentLevel += 1;
      }
    } else if (result === "loss") {
      player.currentLevel = 1;
      player.opponentsPlayed = [];
      player.status = "active"; // reset
    }

    player.opponentsPlayed.push(opponentId);
    player.lastUpdated = new Date();

    await tournament.save();
    res.json(player);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

export const joinTournament = async (req, res) => {
  try {
    const { id, playerId } = req.params;
    const tournament = await Tournament.findById(id);

    if (!tournament) return res.status(404).json({ error: "Tournament not found" });

    // Private tournament → must be invited
    if (tournament.type === "private") {
      if (!tournament.allowedUsers.map(u => u.toString()).includes(playerId)) {
        return res.status(403).json({ error: "You are not allowed to join this private tournament" });
      }
    }

    // Check if already joined
    const alreadyJoined = tournament.playersProgress.some(
      p => p.playerId.toString() === playerId
    );
    if (alreadyJoined) {
      return res.status(400).json({ error: "Player already in tournament" });
    }

    // Add player to progress
    tournament.playersProgress.push({
      playerId,
      currentLevel: 1,
      opponentsPlayed: [],
      status: "active"
    });

    await tournament.save();

    res.status(200).json({ message: "Joined tournament successfully", tournament });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};
