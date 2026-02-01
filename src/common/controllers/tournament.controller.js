// Import your state and broadcast function
// ⚠️ ADJUST THESE PATHS to match your project structure

import { broadcastOnlineUsers } from '@matatu/websocket/handlers/broadcastOnlineUsers';
import { clients } from '@matatu/websocket/state';

// --- PRIZE CONFIGURATION ---
const PRIZE_CONFIG = {
  "tiers": [
    {
      "amount": 1000,
      "multiplier": 2,
      "formats": [
        {"gamesCount": 3, "charge": 75, "points": 9},
        {"gamesCount": 5, "charge": 125, "points": 15},
      ]
    },
    {
      "amount": 2000,
      "multiplier": 2,
      "formats": [
        {"gamesCount": 3, "charge": 75, "points": 9},
        {"gamesCount": 5, "charge": 125, "points": 15},
        {"gamesCount": 7, "charge": 175, "points": 21},
        {"gamesCount": 9, "charge": 225, "points": 27},
      ]
    },
    {
      "amount": 5000,
      "multiplier": 2,
      "formats": [
        {"gamesCount": 3, "charge": 150, "points": 9},
        {"gamesCount": 5, "charge": 250, "points": 15},
        {"gamesCount": 7, "charge": 350, "points": 21},
        {"gamesCount": 9, "charge": 400, "points": 27},
        {"gamesCount": 11, "charge": 500, "points": 33},
        {"gamesCount": 13, "charge": 600, "points": 39},
      ]
    },
    {
      "amount": 10000,
      "multiplier": 2,
      "formats": [
        {"gamesCount": 3, "charge": 300, "points": 9},
        {"gamesCount": 5, "charge": 500, "points": 15},
        {"gamesCount": 7, "charge": 700, "points": 21},
        {"gamesCount": 9, "charge": 800, "points": 27},
        {"gamesCount": 11, "charge": 1000, "points": 33},
        {"gamesCount": 13, "charge": 1200, "points": 39},
      ]
    }
  ]
};

// --- HELPER: CALCULATE CONFIG ---
const calculatePrizeConfig = (amount, matchFormat) => {
  const tier = PRIZE_CONFIG.tiers.find((t) => t.amount === amount);
  if (!tier) {
    const allowed = PRIZE_CONFIG.tiers.map((t) => t.amount).join(', ');
    throw new Error(`Invalid amount. Allowed amounts: ${allowed}`);
  }

  let gamesCount;
  if (typeof matchFormat === 'string') {
    const gamesCountMatch = matchFormat.match(/\d+/);
    if (!gamesCountMatch) {
      throw new Error('Invalid matchFormat. Expected format like "Best of 3" or a number');
    }
    gamesCount = parseInt(gamesCountMatch[0]);
  } else if (typeof matchFormat === 'number') {
    gamesCount = matchFormat;
  } else {
    throw new Error('Invalid matchFormat. Expected string or number');
  }

  const format = tier.formats.find((f) => f.gamesCount === gamesCount);
  if (!format) {
    const allowed = tier.formats.map((f) => `Best of ${f.gamesCount}`).join(', ');
    throw new Error(`Invalid matchFormat for amount ${amount}. Allowed: ${allowed}`);
  }

  return {
    stake: {
      charge: format.charge,
      amount: amount, 
      points: format.points,
    },
    grandPrize: {
      type: 'coins',
      value: amount, // Base amount (2000)
    },
  };
};

// --- HELPER: UPDATE STATE & BROADCAST ---
const updateClientBattleState = (userId, battleData) => {
  try {
    // Ensure userId is a string for Map lookup
    const idStr = userId.toString();
    const client = clients.get(idStr);

    if (client) {
      // Update the user's local state
      client.myBattle = battleData;
      
      // Trigger the broadcast to all connected clients
      broadcastOnlineUsers();
    }
  } catch (error) {
    console.error('Error updating client battle state:', error);
  }
};

// --- CONTROLLER FUNCTIONS ---

export const createTournament = async (req, res) => {
  try {
    const { userId, type = 'public', amount, matchFormat, ...rest } = req.body;
    const { Tournament } = req.db;

    if (!userId) return res.status(400).json({ error: 'Creator ID is required' });
    if (!amount) return res.status(400).json({ error: 'Amount is required' });
    if (!matchFormat) return res.status(400).json({ error: 'Match format is required' });

    if (type !== 'public') {
      return res.status(400).json({ error: 'Only public tournaments are allowed currently.' });
    }

    // Calculate Config
    let prizeConfig;
    try {
      prizeConfig = calculatePrizeConfig(amount, matchFormat);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    // Check existing
    const existingTournament = await Tournament.findOne({
      userId,
      status: { $in: ['active', 'upcoming'] },
    });

    if (existingTournament) {
      return res.status(400).json({
        error: 'You already have an active tournament. Only one tournament is allowed per user.',
      });
    }

    const levels = rest.levels || 1;
    const isBattle = levels === 1;

    const battleData = {
      ...rest,
      userId,
      type: 'public',
      levels,
      matchFormat,
      stake: prizeConfig.stake,
      grandPrize: prizeConfig.grandPrize,
      levelNames: isBattle ? ['Battle'] : rest.levelNames,
      playersProgress: [
        {
          playerId: userId,
          currentLevel: 1,
          opponentsPlayed: [],
          status: 'active',
        },
      ],
    };

    const battle = await Tournament.create(battleData);

    // Fetch full object
    const battles = await Tournament.aggregate([
      { $match: { _id: battle._id } },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          userId: {
            _id: '$user._id',
            username: '$user.username',
            email: '$user.email',
            balance: '$user.balance',
            amount: '$user.amount',
          },
        },
      },
      { $project: { user: 0 } },
    ]);

    const createdBattle = battles[0];

    // ✅ UPDATE STATE & BROADCAST
    updateClientBattleState(userId, createdBattle);

    res.status(201).json(createdBattle);
  } catch (err) {
    if (err.code === 11000) {
      if (err.keyPattern?.name) return res.status(400).json({ error: 'Name exists' });
      if (err.keyPattern?.invitationCode) return res.status(400).json({ error: 'Code collision' });
    }
    res.status(400).json({ error: err.message });
  }
};

export const updateTournament = async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body;
    const { Tournament } = req.db;

    const tournament = await Tournament.findById(id);
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    // Safety Checks
    const hasActivePlayers = tournament.playersProgress.length > 1;
    const restrictedFields = ['levels', 'matchFormat', 'type', 'stake', 'amount'];

    if (hasActivePlayers) {
      const isRestricted = restrictedFields.some(
        (field) => updates[field] !== undefined && 
        JSON.stringify(updates[field]) !== JSON.stringify(tournament[field])
      );
      if (isRestricted) {
        return res.status(400).json({ error: 'Cannot modify structure after players joined' });
      }
    }

    if (updates.type && updates.type !== tournament.type) {
      return res.status(400).json({ error: 'Cannot change tournament type' });
    }

    const protectedFields = ['invitationCode', 'playersProgress', 'userId', 'createdAt', 'stake', 'grandPrize'];
    protectedFields.forEach((field) => delete updates[field]);

    // Recalculate config
    if (updates.amount || updates.matchFormat) {
      const newAmount = updates.amount || tournament.stake.amount;
      const newMatchFormat = updates.matchFormat || tournament.matchFormat;

      try {
        const prizeConfig = calculatePrizeConfig(newAmount, newMatchFormat);
        updates.stake = prizeConfig.stake;
        updates.grandPrize = prizeConfig.grandPrize;
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }

    // Apply updates
    Object.assign(tournament, updates);
    await tournament.save();

    // ✅ UPDATE STATE & BROADCAST
    // Passing tournament.userId because updates might not include userId in body
    updateClientBattleState(tournament.userId, tournament);

    res.json({ message: 'Updated successfully', tournament });
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: 'Validation failed', details: err.message });
    }
    res.status(400).json({ error: err.message });
  }
};

// ... (Rest of the controller functions: getTournament, getPlayerProgress, etc. remain unchanged)
export const getTournament = async (req, res) => {
  const { Tournament } = req.db;
  try {
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    res.json(tournament);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

export const getPlayerProgress = async (req, res) => {
  try {
    const { Tournament } = req.db;
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    const progress = tournament.playersProgress.find(
      (p) => p.playerId.toString() === req.params.playerId
    );
    if (!progress) return res.status(404).json({ error: 'Player not in tournament' });

    res.json(progress);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

export const findEligiblePlayers = async (req, res) => {
  try {
    const { id, playerId } = req.params;
    const { Tournament } = req.db;
    const tournament = await Tournament.findById(id);
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    const player = tournament.playersProgress.find(
      (p) => p.playerId.toString() === playerId
    );
    if (!player) return res.status(404).json({ error: 'Player not found' });

    const eligible = tournament.playersProgress.filter(
      (p) =>
        p.playerId.toString() !== playerId &&
        !player.opponentsPlayed.includes(p.playerId)
    );

    res.json(eligible);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

export const recordMatchResult = async (req, res) => {
  try {
    const { id } = req.params;
    const { playerId, opponentId, result } = req.body;
    const { Tournament } = req.db;
    
    const tournament = await Tournament.findById(id);
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    const player = tournament.playersProgress.find(
      (p) => p.playerId.toString() === playerId
    );
    if (!player) return res.status(404).json({ error: 'Player not in tournament' });

    if (result === 'win') {
      if (player.currentLevel >= tournament.levels) {
        player.status = 'completed';
      } else {
        player.currentLevel += 1;
      }
    } else if (result === 'loss') {
      player.currentLevel = 1;
      player.opponentsPlayed = [];
      player.status = 'active';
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
    const { Tournament } = req.db;
    const tournament = await Tournament.findById(id);

    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    if (tournament.type === 'private') {
      const allowed = tournament.allowedUsers.map((u) => u.toString());
      if (!allowed.includes(playerId)) {
        return res.status(403).json({ error: 'Not invited to this private tournament' });
      }
    }

    const alreadyJoined = tournament.playersProgress.some(
      (p) => p.playerId.toString() === playerId
    );
    if (alreadyJoined) {
      return res.status(400).json({ error: 'Player already in tournament' });
    }

    tournament.playersProgress.push({
      playerId,
      currentLevel: 1,
      opponentsPlayed: [],
      status: 'active',
    });

    await tournament.save();
    res.status(200).json({ message: 'Joined successfully', tournament });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};