
// Prize configuration
const PRIZE_CONFIG = {
  tiers: [
    {
      amount: 1000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 3 },
        { gamesCount: 5, charge: 125, points: 5 },
      ],
    },
    {
      amount: 2000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 3 },
        { gamesCount: 5, charge: 125, points: 5 },
        { gamesCount: 7, charge: 175, points: 7 },
        { gamesCount: 9, charge: 225, points: 9 },
      ],
    },
    {
      amount: 5000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 150, points: 15 },
        { gamesCount: 5, charge: 250, points: 25 },
        { gamesCount: 7, charge: 350, points: 40 },
        { gamesCount: 9, charge: 400, points: 50 },
        { gamesCount: 11, charge: 500, points: 70 },
        { gamesCount: 13, charge: 600, points: 100 },
      ],
    },
    {
      amount: 10000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 300, points: 15 },
        { gamesCount: 5, charge: 500, points: 25 },
        { gamesCount: 7, charge: 700, points: 40 },
        { gamesCount: 9, charge: 800, points: 50 },
        { gamesCount: 11, charge: 900, points: 70 },
        { gamesCount: 13, charge: 1000, points: 100 },
      ],
    },
  ],
};

// Helper function to calculate prize config based on amount and matchFormat
const calculatePrizeConfig = (amount, matchFormat) => {
  // Find the tier that matches the amount
  const tier = PRIZE_CONFIG.tiers.find((t) => t.amount === amount);

  if (!tier) {
    throw new Error(
      `Invalid amount. Allowed amounts: ${PRIZE_CONFIG.tiers
        .map((t) => t.amount)
        .join(', ')}`,
    );
  }

  // Convert matchFormat to number if it's a string
  let gamesCount;
  if (typeof matchFormat === 'string') {
    const gamesCountMatch = matchFormat.match(/\d+/);
    if (!gamesCountMatch) {
      throw new Error(
        'Invalid matchFormat. Expected format like "Best of 3" or a number',
      );
    }
    gamesCount = parseInt(gamesCountMatch[0]);
  } else if (typeof matchFormat === 'number') {
    gamesCount = matchFormat;
  } else {
    throw new Error('Invalid matchFormat. Expected string or number');
  }

  // Find the format that matches the gamesCount
  const format = tier.formats.find((f) => f.gamesCount === gamesCount);

  if (!format) {
    throw new Error(
      `Invalid matchFormat for amount ${amount}. Allowed formats: ${tier.formats
        .map((f) => `Best of ${f.gamesCount}`)
        .join(', ')}`,
    );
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

// Create new tournament
export const createTournament = async (req, res) => {
  try {
    const { userId, type = 'public', amount, matchFormat, ...rest } = req.body;

    const { Tournament } = req.db;

    if (!userId) {
      return res.status(400).json({ error: 'Creator ID is required' });
    }

    // Force tournament type to be public only
    if (type !== 'public') {
      return res.status(400).json({
        error:
          'Only public tournaments are allowed. Private tournaments are not supported.',
      });
    }

    if (!amount) {
      return res.status(400).json({ error: 'Amount is required' });
    }

    if (!matchFormat) {
      return res.status(400).json({ error: 'Match format is required' });
    }

    // Calculate stake and grandPrize from amount and matchFormat
    let prizeConfig;
    try {
      prizeConfig = calculatePrizeConfig(amount, matchFormat);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    // Check if user already has any active tournament (public or private)
    const existingTournament = await Tournament.findOne({
      userId,
      status: { $in: ['active', 'upcoming'] },
    });

    if (existingTournament) {
      return res.status(400).json({
        error:
          'You already have an active tournament. Only one tournament is allowed per user.',
      });
    }

    // Determine if it's a battle (1 level) or tournament (multiple levels)
    const levels = rest.levels || 1;
    const isBattle = levels === 1;

    const battleData = {
      ...rest,
      userId,
      type: 'public', // Force type to public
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

    // Fetch with user data
    const battles = await Tournament.aggregate([
      {
        $match: {
          _id: battle._id,
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user',
        },
      },
      {
        $unwind: {
          path: '$user',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $addFields: {
          userId: {
            _id: '$user._id',
            _id: '$user._id',
            username: '$user.username',
            email: '$user.email',
            balance: '$user.balance',
            amount: '$user.amount',
          },
        },
      },
      {
        $project: {
          user: 0,
        },
      },
    ]);

    res.status(201).json(battles[0]);
  } catch (err) {
    // Handle duplicate key errors
    if (err.code === 11000) {
      if (err.keyPattern?.name) {
        return res
          .status(400)
          .json({ error: 'A tournament with this name already exists' });
      }
      if (err.keyPattern?.invitationCode) {
        return res
          .status(400)
          .json({ error: 'Invitation code already exists. Please try again.' });
      }
    }
    res.status(400).json({ error: err.message });
  }
};

// Get tournament details
export const getTournament = async (req, res) => {
  const { Tournament } = req.db;
  try {
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament)
      return res.status(404).json({ error: 'Tournament not found' });
    res.json(tournament);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Get player progress
export const getPlayerProgress = async (req, res) => {
  try {
    const { Tournament } = req.db;
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament)
      return res.status(404).json({ error: 'Tournament not found' });

    const progress = tournament.playersProgress.find(
      (p) => p.playerId.toString() === req.params.playerId,
    );
    if (!progress)
      return res.status(404).json({ error: 'Player not in tournament' });

    res.json(progress);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Matchmaking (simplified placeholder)
export const findEligiblePlayers = async (req, res) => {
  try {
    const { id, playerId } = req.params;
    const { Tournament } = req.db;
    const tournament = await Tournament.findById(id);
    if (!tournament)
      return res.status(404).json({ error: 'Tournament not found' });

    const player = tournament.playersProgress.find(
      (p) => p.playerId.toString() === playerId,
    );
    if (!player) return res.status(404).json({ error: 'Player not found' });

    // TODO: implement real eligibility rules
    const eligible = tournament.playersProgress.filter(
      (p) =>
        p.playerId.toString() !== playerId &&
        !player.opponentsPlayed.includes(p.playerId),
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

    const { Tournament } = req.db;
    const tournament = await Tournament.findById(id);
    if (!tournament)
      return res.status(404).json({ error: 'Tournament not found' });

    const player = tournament.playersProgress.find(
      (p) => p.playerId.toString() === playerId,
    );
    if (!player)
      return res.status(404).json({ error: 'Player not in tournament' });

    if (result === 'win') {
      if (player.currentLevel >= tournament.levels) {
        player.status = 'completed';
        // award prize
      } else {
        player.currentLevel += 1;
      }
    } else if (result === 'loss') {
      player.currentLevel = 1;
      player.opponentsPlayed = [];
      player.status = 'active'; // reset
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

    if (!tournament)
      return res.status(404).json({ error: 'Tournament not found' });

    // Private tournament → must be invited
    if (tournament.type === 'private') {
      if (
        !tournament.allowedUsers.map((u) => u.toString()).includes(playerId)
      ) {
        return res.status(403).json({
          error: 'You are not allowed to join this private tournament',
        });
      }
    }

    // Check if already joined
    const alreadyJoined = tournament.playersProgress.some(
      (p) => p.playerId.toString() === playerId,
    );
    if (alreadyJoined) {
      return res.status(400).json({ error: 'Player already in tournament' });
    }

    // Add player to progress
    tournament.playersProgress.push({
      playerId,
      currentLevel: 1,
      opponentsPlayed: [],
      status: 'active',
    });

    await tournament.save();

    res
      .status(200)
      .json({ message: 'Joined tournament successfully', tournament });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Update tournament
export const updateTournament = async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body;
    const { Tournament } = req.db;

    // Find the tournament
    const tournament = await Tournament.findById(id);
    if (!tournament) {
      return res.status(404).json({ error: 'Tournament not found' });
    }

    // Prevent updating certain fields if tournament has active players
    const hasActivePlayers = tournament.playersProgress.length > 1; // More than just the creator
    const restrictedFields = [
      'levels',
      'matchFormat',
      'type',
      'stake',
      'amount',
    ];

    if (hasActivePlayers) {
      const attemptingRestrictedUpdate = restrictedFields.some(
        (field) =>
          updates[field] !== undefined &&
          JSON.stringify(updates[field]) !== JSON.stringify(tournament[field]),
      );

      if (attemptingRestrictedUpdate) {
        return res.status(400).json({
          error:
            'Cannot modify tournament structure (levels, matchFormat, type, stake, amount) after players have joined',
        });
      }
    }

    // Prevent changing from public to private or vice versa
    if (updates.type && updates.type !== tournament.type) {
      return res.status(400).json({
        error: 'Cannot change tournament type after creation',
      });
    }

    // Prevent changing to private type
    if (updates.type === 'private') {
      return res.status(400).json({
        error:
          'Only public tournaments are allowed. Private tournaments are not supported.',
      });
    }

    // Validate that private tournaments have userId
    if (
      tournament.type === 'private' &&
      !tournament.userId &&
      !updates.userId
    ) {
      return res.status(400).json({
        error: 'Private tournaments must have a userId (creator)',
      });
    }

    // Fields that should never be updated directly
    const protectedFields = [
      'invitationCode',
      'playersProgress',
      'userId',
      'createdAt',
      'stake',
      'grandPrize',
    ];
    protectedFields.forEach((field) => {
      if (updates[field] !== undefined) {
        delete updates[field];
      }
    });

    // If amount or matchFormat is being updated, recalculate prize config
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

    // Validate allowed fields
    const allowedFields = [
      'name',
      'allowedUsers',
      'levels',
      'levelNames',
      'matchFormat',
      'amount',
      'status',
    ];

    const invalidFields = Object.keys(updates).filter(
      (key) =>
        !allowedFields.includes(key) && !['stake', 'grandPrize'].includes(key),
    );

    if (invalidFields.length > 0) {
      return res.status(400).json({
        error: `Invalid fields: ${invalidFields.join(', ')}`,
        allowedFields,
      });
    }

    // Apply updates
    Object.keys(updates).forEach((key) => {
      if (updates[key] !== undefined) {
        tournament[key] = updates[key];
      }
    });

    // Save and return updated tournament
    await tournament.save();

    res.json({
      message: 'Tournament updated successfully',
      tournament,
    });
  } catch (err) {
    // Handle validation errors
    if (err.name === 'ValidationError') {
      return res.status(400).json({
        error: 'Validation failed',
        details: err.message,
      });
    }

    // Handle duplicate key errors
    if (err.code === 11000) {
      if (err.keyPattern?.name) {
        return res
          .status(400)
          .json({ error: 'A tournament with this name already exists' });
      }
    }

    res.status(400).json({ error: err.message });
  }
};
