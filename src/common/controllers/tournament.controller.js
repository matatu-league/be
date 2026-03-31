// @ts-nocheck
import { broadcastOnlineUsers } from '@matatu/websocket/handlers/broadcastOnlineUsers';
import { clients } from '@matatu/websocket/state';
import { levelNameOptions } from '../models/Tournament';

// --- PRIZE CONFIGURATION ---
const PRIZE_CONFIG = {
  "tiers": [
    {
      "amount": 500,
      "multiplier": 2,
      "formats": [
        {"gamesCount": 3, "charge": 75, "points": 9}
      ]
    },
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
      value: amount * tier.multiplier,
    },
  };
};

// --- HELPER: UPDATE STATE & BROADCAST ---
const updateClientBattleState = (userId, battleData) => {
  try {
    const idStr = userId.toString();
    const client = clients.get(idStr);
    if (client) {
      // ✅ FIX: Extract only necessary props.
      // Passing the full Mongoose document 'battleData' often fails serialization
      // or causes circular reference errors in the WebSocket broadcast.
      client.myBattle = {
        _id: battleData._id,
        stake: battleData.stake,
        matchFormat: battleData.matchFormat
      };
      broadcastOnlineUsers();
    }
  } catch (error) {
    console.error('Error updating client battle state:', error);
  }
};

// --- CONTROLLER FUNCTIONS ---

/**
 * Creates a Tournament/Battle
 * Consumes: { amount: 1000, matchFormat: 5, userId: "..." }
 */
export const createTournament = async (req, res) => {
  try {
    const { userId, type = 'public', amount, matchFormat, ...rest } = req.body;
    const { Tournament } = req.db;

    // 1. Validations
    if (!userId) return res.status(400).json({ error: 'Creator ID (userId) is required' });
    if (!amount) return res.status(400).json({ error: 'Amount is required' });
    if (!matchFormat) return res.status(400).json({ error: 'Match format is required' });

    // 2. Pricing Calculation
    let prizeConfig;
    try {
      prizeConfig = calculatePrizeConfig(amount, matchFormat);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    // 3. Collision Check
    const existingTournament = await Tournament.findOne({
      userId,
      status: { $in: ['active', 'upcoming'] },
    });
    if (existingTournament) {
      return res.status(400).json({ error: 'You already have an active tournament/battle.' });
    }

    // 4. ✅ IMPROVED LEVEL LOGIC: Always ensure proper level structure
    let constructedLevels = [];
    const rawLevels = rest.levels;

    // If levels is missing, null, undefined, 0, or an empty array, default to "Level 1"
    if (!rawLevels || rawLevels === 0 || (Array.isArray(rawLevels) && rawLevels.length === 0)) {
      constructedLevels = [{ 
        name: 'Level 1', 
        coins: 0, 
        points: 0 
      }];
    } 
    // If levels is a number, create that many levels
    else if (typeof rawLevels === 'number' && rawLevels > 0) {
      for (let i = 0; i < rawLevels; i++) {
        constructedLevels.push({
          name: levelNameOptions[i] || `Level ${i + 1}`,
          coins: 0,
          points: 0
        });
      }
    } 
    // If levels is an array, validate and ensure each has a name
    else if (Array.isArray(rawLevels) && rawLevels.length > 0) {
      constructedLevels = rawLevels.map((l, idx) => ({
        name: l?.name || levelNameOptions[idx] || `Level ${idx + 1}`,
        coins: l?.coins || 0,
        points: l?.points || 0
      }));
    }
    // Fallback to default if something unexpected was passed
    else {
      constructedLevels = [{ 
        name: 'Level 1', 
        coins: 0, 
        points: 0 
      }];
    }

    // 5. Build Final Object
    const battleData = {
      name: rest.name || 'Battle',
      userId,
      type,
      levels: constructedLevels,
      matchFormat: parseInt(matchFormat),
      stake: prizeConfig.stake,
      grandPrize: prizeConfig.grandPrize,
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

    // 6. Aggregate for full creator details & Broadcast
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
            photoURL: '$user.photoURL',
            avatar: '$user.avatar'
          },
        },
      },
      { $project: { user: 0 } },
    ]);

    const createdBattle = battles[0];
    updateClientBattleState(userId, createdBattle);

    res.status(201).json(createdBattle);
  } catch (err) {
    console.error('Create Tournament Error:', err);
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

    if (tournament.playersProgress.length > 1) {
      const restricted = ['levels', 'matchFormat', 'type', 'stake', 'amount'];
      const isRestricted = restricted.some(f => updates[f] !== undefined);
      if (isRestricted) return res.status(400).json({ error: 'Structure locked: players have joined.' });
    }

    // ✅ Handle levels update with proper validation
    if (updates.levels !== undefined) {
      if (typeof updates.levels === 'number' && updates.levels > 0) {
        const newLevels = [];
        for (let i = 0; i < updates.levels; i++) {
          newLevels.push({
            name: levelNameOptions[i] || `Level ${i + 1}`,
            coins: 0,
            points: 0
          });
        }
        updates.levels = newLevels;
      } else if (Array.isArray(updates.levels) && updates.levels.length > 0) {
        // Ensure each level has a name
        updates.levels = updates.levels.map((l, idx) => ({
          name: l?.name || levelNameOptions[idx] || `Level ${idx + 1}`,
          coins: l?.coins || 0,
          points: l?.points || 0
        }));
      } else {
        // Default to Level 1 if invalid
        updates.levels = [{
          name: 'Level 1',
          coins: 0,
          points: 0
        }];
      }
    }

    if (updates.amount || updates.matchFormat) {
      const amt = updates.amount || tournament.stake.amount;
      const fmt = updates.matchFormat || tournament.matchFormat;
      const prizeConfig = calculatePrizeConfig(amt, fmt);
      updates.stake = prizeConfig.stake;
      updates.grandPrize = prizeConfig.grandPrize;
    }

    Object.assign(tournament, updates);
    await tournament.save();

    updateClientBattleState(tournament.userId, tournament);
    res.json({ message: 'Updated successfully', tournament });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

export const getTournament = async (req, res) => {
  try {
    const { Tournament } = req.db;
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
    if (!progress) return res.status(404).json({ error: 'Player progress not found' });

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
      if (player.currentLevel >= tournament.levels.length) {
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

    const alreadyJoined = tournament.playersProgress.some(p => p.playerId.toString() === playerId);
    if (alreadyJoined) return res.status(400).json({ error: 'Player already in tournament' });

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