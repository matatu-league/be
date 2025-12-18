import Tournament from '../models/Tournament.js';
import mongoose from 'mongoose';
import User from '../models/User';

// ===== ROUTES =====
// GET    /api/battles                    - Get all public battles
// GET    /api/battles/my-battles/:userId - Get user's battles
// GET    /api/battles/:id                - Get single battle by ID
// GET    /api/battles/code/:code         - Get battle by invitation code
// POST   /api/battles                    - Create battle
// POST   /api/battles/:id/join           - Join public battle by ID
// POST   /api/battles/join-by-code       - Join battle using invitation code
// POST   /api/battles/:id/result         - Record battle result
// DELETE /api/battles/:id                - Delete battle

// ===== GET ALL PUBLIC BATTLES =====
// Returns all public battles (tournaments with levels = 1)
export const getBattles = async (req, res) => {
  // const users = await User.find({ isAI: true });
  // console.log(users);

  try {
    const battles = await Tournament.aggregate([
      {
        $match: {
          type: 'public',
          levels: 1,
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
            accountId: '$user.accountId',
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
      {
        $sort: { createdAt: -1 },
      },
    ]);

    res.status(200).json(battles);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== GET SINGLE BATTLE BY ID =====
export const getBattle = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid battle ID' });
    }

    const battles = await Tournament.aggregate([
      {
        $match: {
          _id: new mongoose.Types.ObjectId(id),
          levels: 1,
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

    if (!battles || battles.length === 0) {
      return res.status(404).json({ error: 'Battle not found' });
    }

    res.status(200).json(battles[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== GET BATTLE BY INVITATION CODE =====
export const getBattleByCode = async (req, res) => {
  try {
    const { code } = req.params;

    if (!code) {
      return res.status(400).json({ error: 'Invitation code is required' });
    }

    const battles = await Tournament.aggregate([
      {
        $match: {
          invitationCode: code.toUpperCase(),
          levels: 1,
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

    if (!battles || battles.length === 0) {
      return res.status(404).json({ error: 'Invalid invitation code' });
    }

    res.status(200).json(battles[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== CREATE BATTLE =====
export const createBattle = async (req, res) => {
  try {
    const { userId, ...rest } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'Creator ID is required' });
    }

    const battleData = {
      ...rest,
      userId,
      levels: 1,
      levelNames: ['Battle'],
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
    res.status(400).json({ error: err.message });
  }
};

// ===== JOIN BATTLE BY ID (PUBLIC ONLY) =====
export const joinBattle = async (req, res) => {
  try {
    const { id } = req.params;
    const { userId } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid battle ID' });
    }

    const battle = await Tournament.findOne({
      _id: id,
      levels: 1,
    });

    if (!battle) {
      return res.status(404).json({ error: 'Battle not found' });
    }

    // Only public battles can be joined via this endpoint
    if (battle.type !== 'public') {
      return res.status(403).json({
        error:
          'Cannot join private battles directly. Use invitation code instead.',
      });
    }

    // Check if battle is still joinable
    if (battle.status === 'completed') {
      return res.status(400).json({ error: 'This battle has already ended' });
    }

    // Check if already joined
    const alreadyJoined = battle.playersProgress?.some(
      (p) => p.playerId.toString() === userId,
    );

    if (alreadyJoined) {
      return res.status(400).json({ error: 'Already joined this battle' });
    }

    // Initialize playersProgress if it doesn't exist
    if (!battle.playersProgress) {
      battle.playersProgress = [];
    }

    // Add player to battle
    battle.playersProgress.push({
      playerId: userId,
      currentLevel: 1,
      opponentsPlayed: [],
      status: 'active',
    });

    await battle.save();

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

    res.status(200).json({
      message: 'Joined battle successfully',
      battle: battles[0],
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== JOIN BATTLE USING INVITATION CODE =====
export const joinBattleByCode = async (req, res) => {
  try {
    const { code, userId } = req.body;

    if (!code) {
      return res.status(400).json({ error: 'Invitation code is required' });
    }

    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    // Find battle by invitation code
    const battle = await Tournament.findByInvitationCode(code);

    if (!battle) {
      return res.status(404).json({ error: 'Invalid invitation code' });
    }

    // Ensure it's a battle (not a tournament)
    if (battle.levels !== 1) {
      return res.status(400).json({
        error: 'This code is for a tournament, not a battle',
      });
    }

    // Check if battle is still joinable
    if (battle.status === 'completed') {
      return res.status(400).json({ error: 'This battle has already ended' });
    }

    // Check if already joined
    const alreadyJoined = battle.playersProgress?.some(
      (p) => p.playerId.toString() === userId,
    );

    if (alreadyJoined) {
      return res.status(400).json({ error: 'Already joined this battle' });
    }

    // Initialize playersProgress if it doesn't exist
    if (!battle.playersProgress) {
      battle.playersProgress = [];
    }

    // Add player to battle
    battle.playersProgress.push({
      playerId: userId,
      currentLevel: 1,
      opponentsPlayed: [],
      status: 'active',
    });

    await battle.save();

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

    res.status(200).json({
      message: 'Joined battle successfully using invitation code',
      battle: battles[0],
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== GET USER'S ACTIVE BATTLES =====
export const getMyBattles = async (req, res) => {
  try {
    const { userId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    const battles = await Tournament.aggregate([
      {
        $match: {
          levels: 1,
          'playersProgress.playerId': new mongoose.Types.ObjectId(userId),
          status: { $in: ['active', 'upcoming'] },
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
      {
        $sort: { createdAt: -1 },
      },
    ]);

    res.status(200).json(battles);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== RECORD BATTLE RESULT =====
export const recordBattleResult = async (req, res) => {
  try {
    const { id } = req.params;
    const { playerId, opponentId, result } = req.body;

    if (!playerId || !result) {
      return res
        .status(400)
        .json({ error: 'Player ID and result are required' });
    }

    const battle = await Tournament.findOne({
      _id: id,
      levels: 1,
    });

    if (!battle) {
      return res.status(404).json({ error: 'Battle not found' });
    }

    const player = battle.playersProgress?.find(
      (p) => p.playerId.toString() === playerId,
    );

    if (!player) {
      return res.status(404).json({ error: 'Player not in battle' });
    }

    // For battles (level 1), win = completed, loss = eliminated
    if (result === 'win') {
      player.status = 'completed';
      // TODO: Award prize to player
    } else if (result === 'loss') {
      player.status = 'eliminated';
    }

    if (opponentId) {
      player.opponentsPlayed.push(opponentId);
    }

    player.lastUpdated = new Date();

    await battle.save();

    res.status(200).json({
      message: 'Battle result recorded successfully',
      player,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== DELETE/CANCEL BATTLE =====
export const deleteBattle = async (req, res) => {
  try {
    const { id } = req.params;
    const { userId } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    const battle = await Tournament.findOne({
      _id: id,
      levels: 1,
    });

    if (!battle) {
      return res.status(404).json({ error: 'Battle not found' });
    }

    // Check if user is the creator
    if (battle.userId.toString() !== userId) {
      return res.status(403).json({
        error: 'Only the creator can delete this battle',
      });
    }

    // Only allow deletion if no players have joined yet or battle is upcoming
    if (
      battle.playersProgress &&
      battle.playersProgress.length > 0 &&
      battle.status !== 'upcoming'
    ) {
      return res.status(400).json({
        error: 'Cannot delete battle with active players',
      });
    }

    await Tournament.findByIdAndDelete(id);

    res.status(200).json({ message: 'Battle deleted successfully' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ===== START BATTLE =====
export const startBattle = async (req, res) => {
  try {
    const { id } = req.params;

    const battle = await Tournament.findById(id);
    if (!battle) {
      return res.status(404).json({ error: 'Battle not found' });
    }

    if (battle.status !== 'upcoming') {
      return res.status(400).json({ error: 'Battle already started' });
    }

    const players = battle.playersProgress.map((p) => p.playerId.toString());

    if (players.length < 2) {
      return res
        .status(400)
        .json({ error: 'Not enough players to start battle' });
    }

    // Shuffle players for fairness
    const shuffled = players.sort(() => Math.random() - 0.5);

    const matches = [];
    let i = 0;
    let level = 1;

    while (i < shuffled.length) {
      if (i + 1 < shuffled.length) {
        // Regular match
        matches.push({
          level,
          players: [shuffled[i], shuffled[i + 1]],
          status: 'pending',
        });
        i += 2;
      } else {
        // Odd player → auto-advance
        matches.push({
          level,
          players: [shuffled[i]],
          winner: shuffled[i],
          status: 'completed',
        });
        i += 1;
      }
    }

    battle.matches = matches;
    battle.status = 'active';

    await battle.save();

    res.status(200).json({
      message: 'Battle started successfully',
      matches: battle.matches,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};
