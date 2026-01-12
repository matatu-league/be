// @ts-nocheck
import { Model } from 'mongoose';
import {
  convertToLocalFormat,
  processNewUserReferral,
  detectFraudulentReferrals,
} from '../../matatu/utils/referral.util';
import { handleNearbyPlayers } from '../../matatu/websocket/handlers/handleNearbyPlayers';
import { clients } from '../../matatu/websocket/state';

// ----------------------------------------------------------------------
// STATISTIC CONTROLLERS
// ----------------------------------------------------------------------

export const getNewUsersPerDay = async (req, res) => {
  try {
    const { User } = req.db; 
    const days = parseInt(req.query.days) || 30;

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);

    const newUsersData = await User.aggregate([
      { $match: { createdAt: { $gte: startDate } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
          users: {
            $push: {
              username: '$username',
              email: '$email',
              accountId: '$accountId',
              avatar: '$avatar',
              _id: '$_id',
            },
          },
        },
      },
      { $sort: { _id: 1 } },
      { $project: { date: '$_id', count: 1, users: 1, _id: 0 } },
    ]);

    const result = [];
    const currentDate = new Date(startDate);
    const today = new Date();
    today.setHours(23, 59, 59, 999);

    while (currentDate <= today) {
      const dateStr = currentDate.toISOString().split('T')[0];
      const dayData = newUsersData.find((d) => d.date === dateStr);

      result.push({
        date: dateStr,
        count: dayData ? dayData.count : 0,
        users: dayData ? dayData.users : [],
      });

      currentDate.setDate(currentDate.getDate() + 1);
    }

    const totalNewUsers = result.reduce((sum, day) => sum + day.count, 0);

    res.json({
      success: true,
      period: `Last ${days} days`,
      totalNewUsers,
      data: result,
    });
  } catch (err) {
    console.error('❌ Error fetching new users per day:', err);
    res.status(500).json({ message: 'Error fetching stats', error: err.message });
  }
};

export const getTotalUsersStats = async (req, res) => {
  try {
    const { User } = req.db; 

    const totalUsers = await User.countDocuments();
    const activeUsers = await User.countDocuments({ points: { $gt: 0 } });
    const aiUsers = await User.countDocuments({ isAI: true });
    const realUsers = totalUsers - aiUsers;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const usersToday = await User.countDocuments({ createdAt: { $gte: today } });

    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    weekAgo.setHours(0, 0, 0, 0);
    const usersThisWeek = await User.countDocuments({ createdAt: { $gte: weekAgo } });

    const monthAgo = new Date();
    monthAgo.setMonth(monthAgo.getMonth() - 1);
    monthAgo.setHours(0, 0, 0, 0);
    const usersThisMonth = await User.countDocuments({ createdAt: { $gte: monthAgo } });

    const usersWithoutAvatar = await User.countDocuments({
      $or: [{ avatar: { $exists: false } }, { avatar: null }],
    });

    const balanceStats = await User.aggregate([
      {
        $group: {
          _id: null,
          avgBalance: { $avg: '$balance' },
          totalBalance: { $sum: '$balance' },
          maxBalance: { $max: '$balance' },
          minBalance: { $min: '$balance' },
        },
      },
    ]);

    res.json({
      success: true,
      stats: {
        total: totalUsers,
        real: realUsers,
        ai: aiUsers,
        active: activeUsers,
        withoutAvatar: usersWithoutAvatar,
        newToday: usersToday,
        newThisWeek: usersThisWeek,
        newThisMonth: usersThisMonth,
      },
      balance: balanceStats[0] || { avgBalance: 0, totalBalance: 0, maxBalance: 0, minBalance: 0 },
    });
  } catch (err) {
    console.error('❌ Error fetching total users stats:', err);
    res.status(500).json({ message: 'Error fetching stats', error: err.message });
  }
};

export const getUsersWithoutAvatar = async (req, res) => {
  try {
    const { User } = req.db;
    const limit = parseInt(req.query.limit) || 300;
    const page = parseInt(req.query.page) || 1;
    const skip = (page - 1) * limit;

    const filter = {
      $and: [
        { $or: [{ avatar: { $exists: false } }, { avatar: null }, { avatar: '' }] },
        { $or: [{ phoneNumber: { $exists: false } }, { phoneNumber: null }, { phoneNumber: '' }] },
      ],
    };

    const users = await User.find(filter)
      .select('phoneNumber username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const totalUsers = await User.countDocuments(filter);
    const totalPages = Math.ceil(totalUsers / limit);

    res.json({
      success: true,
      pagination: {
        currentPage: page,
        totalPages,
        totalUsers,
        usersPerPage: limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      data: users,
    });
  } catch (err) {
    console.error('❌ Error fetching users:', err);
    res.status(500).json({ message: 'Error fetching users', error: err.message });
  }
};

export const getUsersByBalance = async (req, res) => {
  try {
    const { User } = req.db; 
    const limit = parseInt(req.query.limit) || 100;
    const page = parseInt(req.query.page) || 1;
    const skip = (page - 1) * limit;

    const users = await User.find()
      .select('accountId username email balance points gamesPlayed gamesWon winRate lastPlayed createdAt isAI avatar')
      .sort({ balance: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const totalUsers = await User.countDocuments();
    const totalPages = Math.ceil(totalUsers / limit);

    const usersWithRank = users.map((user, index) => ({
      ...user,
      rank: skip + index + 1,
    }));

    res.json({
      success: true,
      pagination: {
        currentPage: page,
        totalPages,
        totalUsers,
        usersPerPage: limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      data: usersWithRank,
    });
  } catch (err) {
    console.error('❌ Error fetching users by balance:', err);
    res.status(500).json({ message: 'Error fetching users', error: err.message });
  }
};

// ----------------------------------------------------------------------
// HELPER FUNCTIONS 
// ----------------------------------------------------------------------

async function getTotalStatsData(UserModel) {
  const totalUsers = await UserModel.countDocuments();
  const aiUsers = await UserModel.countDocuments({ isAI: true });
  const activeUsers = await UserModel.countDocuments({ points: { $gt: 0 } });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const usersToday = await UserModel.countDocuments({ createdAt: { $gte: today } });

  const usersWithoutAvatar = await UserModel.countDocuments({
    $or: [{ avatar: { $exists: false } }, { avatar: null }],
  });

  const balanceStats = await UserModel.aggregate([
    {
      $group: {
        _id: null,
        avgBalance: { $avg: '$balance' },
        totalBalance: { $sum: '$balance' },
      },
    },
  ]);

  const gameStats = await UserModel.aggregate([
    {
      $group: {
        _id: null,
        totalGames: { $sum: '$gamesPlayed' },
        totalWins: { $sum: '$gamesWon' },
      },
    },
  ]);

  return {
    totalUsers,
    realUsers: totalUsers - aiUsers,
    aiUsers,
    activeUsers,
    withoutAvatar: usersWithoutAvatar,
    newToday: usersToday,
    avgBalance: balanceStats[0]?.avgBalance || 0,
    totalBalance: balanceStats[0]?.totalBalance || 0,
    totalGames: gameStats[0]?.totalGames || 0,
    totalWins: gameStats[0]?.totalWins || 0,
  };
}

async function getRecentActivityData(days, UserModel) {
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  startDate.setHours(0, 0, 0, 0);

  const dailyUsers = await UserModel.aggregate([
    { $match: { createdAt: { $gte: startDate } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  return dailyUsers.map((d) => ({
    date: d._id,
    newUsers: d.count,
  }));
}

export const getDashboardStats = async (req, res) => {
  try {
    const { User } = req.db; 

    const [totalStats, recentActivity, topUsers] = await Promise.all([
      getTotalStatsData(User),
      getRecentActivityData(7, User),
      User.find()
        .select('username balance points gamesPlayed gamesWon avatar')
        .sort({ balance: -1 })
        .limit(10)
        .lean(),
    ]);

    res.json({
      success: true,
      totalStats,
      recentActivity,
      topUsers: topUsers.map((user, index) => ({
        ...user,
        rank: index + 1,
      })),
    });
  } catch (err) {
    console.error('❌ Error fetching dashboard stats:', err);
    res.status(500).json({ message: 'Error', error: err.message });
  }
};

// ----------------------------------------------------------------------
// TOURNAMENT HELPERS
// ----------------------------------------------------------------------

export const ensureTrialBattle = async (TournamentModel: Model<any>) => {
  try {
    const existing = await TournamentModel.findOne({ name: 'TRIAL BATTLE', type: 'public' });

    if (existing) {
      await TournamentModel.deleteOne({ _id: existing._id });
    }

    const trialBattle = await TournamentModel.create({
      grandPrize: { type: 'coins', value: 0 },
      stake: { charge: 0, amount: 0, points: 0 },
      name: 'TRIAL BATTLE',
      type: 'public',
      userId: '688253552b43b305bcd4f70b', 
      allowedUsers: [],
      levels: 1,
      levelNames: ['Stage 1'],
      matchFormat: 5,
      status: 'active',
    });

    return trialBattle;
  } catch (error) {
    console.error('❌ Error ensuring trial battle:', error);
    throw error;
  }
};

export const ensurePublicTournament = async (TournamentModel: Model<any>) => {
  try {
    let publicTournament = await TournamentModel.findOne({
      status: 'active',
      type: 'public',
      name: 'Global Championship',
    });

    if (!publicTournament) {
      publicTournament = await TournamentModel.create({
        name: 'Global Championship',
        type: 'public',
        status: 'active',
        levels: 7,
        stake: { amount: 100, charge: 0, points: 20 },
        grandPrize: { type: 'coins', value: 1000 },
      });
    }
    return publicTournament;
  } catch (error) {
    console.error('❌ Error ensuring public tournament:', error);
    throw error;
  }
};

export const cleanupInvalidTournamentProgress = async (user, UserModel, TournamentModel) => {
  try {
    if (!user.tournamentProgress || user.tournamentProgress.length === 0) return user;

    const validProgressEntries = [];
    const invalidTournamentIds = [];

    for (const progress of user.tournamentProgress) {
      if (progress.tournamentId) {
        const tournament = await TournamentModel.findById(progress.tournamentId);
        if (tournament) {
          validProgressEntries.push(progress);
        } else {
          invalidTournamentIds.push(progress.tournamentId);
        }
      }
    }

    if (invalidTournamentIds.length > 0) {
      await UserModel.findByIdAndUpdate(user._id, {
        $set: { tournamentProgress: validProgressEntries },
      });
      user.tournamentProgress = validProgressEntries;
    }

    return user;
  } catch (error) {
    console.error('❌ Error cleaning up tournament progress:', error);
    return user;
  }
};

export const ensureUserTournamentProgress = async (user, UserModel, TournamentModel) => {
  try {
    const cleanedUser = await cleanupInvalidTournamentProgress(user, UserModel, TournamentModel);
    const publicTournament = await ensurePublicTournament(TournamentModel);

    const existingProgress = cleanedUser.tournamentProgress?.find(
      (progress) => progress.tournamentId?.toString() === publicTournament._id.toString(),
    );

    if (!existingProgress) {
      const tournamentProgress = {
        tournamentId: publicTournament._id,
        currentLevel: 1,
        levels: [],
        opponentsPlayed: [],
        status: 'active',
        lastUpdated: new Date(),
      };

      const updatedUser = await UserModel.findByIdAndUpdate(
        cleanedUser._id,
        { $push: { tournamentProgress: tournamentProgress } },
        { new: true },
      ).populate('tournamentProgress.tournamentId'); 
      return updatedUser;
    }

    return await UserModel.findById(cleanedUser._id).populate('tournamentProgress.tournamentId');
  } catch (error) {
    console.error('❌ Error ensuring user tournament progress:', error);
    throw error;
  }
};

export const getUserTournaments = async (user, UserModel, TournamentModel) => {
  try {
    const cleanedUser = await cleanupInvalidTournamentProgress(user, UserModel, TournamentModel);

    const userWithTournaments = await UserModel.findById(cleanedUser._id).populate(
      'tournamentProgress.tournamentId',
      'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
    );

    if (!userWithTournaments || !userWithTournaments.tournamentProgress) {
      return [];
    }

    return userWithTournaments.tournamentProgress
      .filter((progress) => progress.tournamentId)
      .map((progress) => {
        const tournament = progress.tournamentId;
        const levelNames = tournament.levelNames || [];

        return {
          grandPrize: tournament.grandPrize,
          _id: tournament._id,
          name: tournament.name,
          type: tournament.type,
          allowedUsers: tournament.allowedUsers || [],
          levels: progress.levels || [],
          levelNames: levelNames,
          tournamentCount: tournament.levels,
          matchFormat: tournament.matchFormat || 3,
          stake: tournament.stake,
          status: tournament.status,
          currentLevel: progress.currentLevel,
          opponentsPlayed: progress.opponentsPlayed,
          userStatus: progress.status,
          lastUpdated: progress.lastUpdated,
          tournamentId: tournament._id.toString(),
        };
      });
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    throw error;
  }
};

// ----------------------------------------------------------------------
// REFERRAL HELPERS
// ----------------------------------------------------------------------

const validateAndProcessReferral = async (phoneNumber, userId, deviceId, ReferralModel) => {
  try {
    if (!phoneNumber) return { success: false, reason: 'No phone number' };

    const localFormat = convertToLocalFormat(phoneNumber);
    console.log(`🔍 Checking referral for phone: ${localFormat}`);

    const referral = await ReferralModel.findOne({
      phoneNumber: localFormat,
      registered: false,
      status: 'pending',
    }).populate('referrerId');

    if (!referral) return { success: false, reason: 'No pending referral found' };

    if (deviceId && referral.deviceId === deviceId) {
      console.log(`⚠️ FRAUD: Same device used.`);
      await ReferralModel.findByIdAndUpdate(referral._id, {
        status: 'rejected',
        rejectionReason: 'Same device used - potential self-referral',
        registered: false,
        registeredUserId: userId,
        registeredAt: new Date(),
      });
      return { success: false, reason: 'Fraud detected', fraudDetected: true };
    }

    if (referral.referrerId) {
      const fraudCheck = await detectFraudulentReferrals(referral.referrerId._id, deviceId);
      if (fraudCheck.isSuspicious) {
        await ReferralModel.findByIdAndUpdate(referral._id, {
          status: 'rejected',
          rejectionReason: `Suspicious: ${fraudCheck.reasons.join('; ')}`,
          registered: true,
          registeredUserId: userId,
          registeredAt: new Date(),
        });
        return { success: false, reason: 'Suspicious activity', fraudDetected: true };
      }
    }

    await ReferralModel.findByIdAndUpdate(referral._id, {
      registered: true,
      registeredUserId: userId,
      registeredAt: new Date(),
      status: 'waiting_for_deposit',
      deviceId: deviceId || referral.deviceId,
    });

    return { success: true, referral, message: 'Referral validated' };
  } catch (error) {
    console.error('❌ Error validating referral:', error);
    return { success: false, reason: 'Validation error', error: error.message };
  }
};

// ----------------------------------------------------------------------
// USER ACTIONS (WITH MODEL INJECTION)
// ----------------------------------------------------------------------

export const createUser = async (req, res) => {
  const { username, email, photoURL, phoneNumber } = req.body;
  const { User, AccountCounter, Referral } = req.db; 

  try {
    if (email) {
      const existing = await User.findOne({ email });
      if (existing) return res.status(200).json(existing);
    }

    if (phoneNumber) {
      const existingUserWithPhone = await User.findOne({ phoneNumber });
      if (existingUserWithPhone) {
        return res.status(400).json({
          success: false,
          message: 'Phone number already registered',
          error: 'PHONE_NUMBER_EXISTS',
        });
      }
    }

    let counter = await AccountCounter.findOne();
    if (!counter) {
      counter = await AccountCounter.create({ lastAccountId: 2000 });
    }

    const accountId = counter.lastAccountId + 1;
    counter.lastAccountId = accountId;
    await counter.save();

    const deviceId = req.headers['x-device-id'] || req.body.deviceId || null;

    const newUser = await User.create({
      balance: 500,
      accountId,
      username,
      email,
      photoURL,
      phoneNumber: phoneNumber || null,
      deviceId,
    });

    console.log(`✅ Created new user: ${username} (${accountId})`);

    if (phoneNumber) {
      await validateAndProcessReferral(phoneNumber, newUser._id, deviceId, Referral);
    }

    res.status(201).json(newUser);
  } catch (err) {
    console.error('❌ Error creating user:', err);
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern)[0];
      return res.status(400).json({
        success: false,
        message: `This ${field} is already registered`,
        error: 'DUPLICATE_KEY',
        field,
      });
    }
    return res.status(500).json({ message: 'Error creating user', error: err.message });
  }
};

export const getUser = async (req, res) => {
  const id = req.params.id || req.user?._id;
  
  // ✅ FIX: Extract ALL models needed, including AppVersion
  if (!req.db) {
    console.error("❌ Critical: req.db is undefined in getUser.");
    return res.status(500).json({ message: "Internal Server Error: DB Context missing" });
  }

  const { User, Tournament, Prize, AppVersion } = req.db; 

  try {
    const deviceId = req.headers['x-device-id'] || null;
    const fcmToken = req.headers['x-fcm-token'] || null;
    const country = req.headers['x-country'] || '';

    const userDoc = await User.findById(id);
    if (!userDoc) return res.status(404).json({ message: 'User not found' });

    let bonusClaimed = false;
    let bonusAmount = 0;
    let bonusExpired = false;

    if (userDoc.activeBonus && userDoc.activeBonus.status === 'pending') {
      if (new Date(userDoc.activeBonus.expiresAt) < new Date()) {
        userDoc.activeBonus.status = 'expired';
        await userDoc.save();
        bonusExpired = true;
      } else {
        bonusAmount = userDoc.activeBonus.amount;
        userDoc.balance += bonusAmount;
        userDoc.activeBonus.claimedAt = new Date();
        userDoc.activeBonus.status = 'claimed';
        await userDoc.save();
        bonusClaimed = true;
      }
    }

    // ✅ FIX: Pass models to handleNearbyPlayers
    const user = await handleNearbyPlayers(
      id, 
      country, 
      deviceId, 
      fcmToken, 
      { User, Tournament, Prize, AppVersion }
    );
    
    if (!user) return res.status(404).json({ message: 'User not found' });

    res.json({
      ...user,
      bonusClaimed,
      bonusAmount,
      bonusExpired,
    });
  } catch (err) {
    console.error('❌ Error fetching user:', err);
    return res.status(404).json({ message: 'Error fetching user', error: err.message });
  }
};

export const deleteUser = async (req, res) => {
  const { email } = req.params;
  const { User } = req.db; 

  try {
    const user = await User.findOneAndDelete({ email });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    return res.json({ success: true, message: 'User account deleted' });
  } catch (err) {
    console.error('❌ Error deleting user:', err);
    return res.status(500).json({ message: 'Error deleting user', error: err.message });
  }
};

export const addUserToTournament = async (userId, tournamentId, UserModel, TournamentModel) => {
  try {
    const tournament = await TournamentModel.findById(tournamentId);
    if (!tournament) throw new Error('Tournament not found');

    const user = await UserModel.findById(userId);
    if (!user) throw new Error('User not found');

    await cleanupInvalidTournamentProgress(user, UserModel, TournamentModel);

    const existingProgress = user.tournamentProgress?.find(
      (progress) => progress.tournamentId?.toString() === tournamentId.toString(),
    );

    if (existingProgress) throw new Error('User already in this tournament');

    const tournamentProgress = {
      tournamentId: tournament._id,
      currentLevel: 1,
      levels: [],
      opponentsPlayed: [],
      status: 'active',
      lastUpdated: new Date(),
    };

    await UserModel.findByIdAndUpdate(
      userId,
      { $push: { tournamentProgress: tournamentProgress } },
      { new: true },
    );

    console.log(`✅ Added user ${user.username} to tournament: ${tournament.name}`);
    return tournament;
  } catch (error) {
    console.error('❌ Error adding user to tournament:', error);
    throw error;
  }
};

export const getActiveTournaments = async (TournamentModel) => {
  try {
    return await TournamentModel.find({ status: 'active' }).sort({ type: 1, createdAt: -1 });
  } catch (error) {
    console.error('❌ Error getting active tournaments:', error);
    throw error;
  }
};

export const updateUser = async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;
  const { User, Referral } = req.db; 

  try {
    const deviceId = req.headers['x-device-id'] || updateData.deviceId || null;

    if (updateData.phoneNumber) {
      const existingUserWithPhone = await User.findOne({
        phoneNumber: updateData.phoneNumber,
        _id: { $ne: id },
      });
      if (existingUserWithPhone) {
        return res.status(400).json({
          success: false,
          message: 'Phone number already registered',
          error: 'PHONE_NUMBER_EXISTS',
        });
      }
    }

    if (updateData.email) {
      const existingUserWithEmail = await User.findOne({
        email: updateData.email,
        _id: { $ne: id },
      });
      if (existingUserWithEmail) {
        return res.status(400).json({
          success: false,
          message: 'Email already registered',
          error: 'EMAIL_EXISTS',
        });
      }
    }

    let user = await User.findByIdAndUpdate(id, updateData, { new: true });

    if (!user) return res.status(404).json({ message: 'User not found' });

    if (updateData.phoneNumber && updateData.phoneNumber !== user.phoneNumber) {
      await validateAndProcessReferral(updateData.phoneNumber, user._id, deviceId, Referral);
    }

    res.json({ success: true, user });
  } catch (err) {
    console.error('Error updating/creating user:', err);
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern)[0];
      return res.status(400).json({
        success: false,
        message: `This ${field} is already registered`,
        error: 'DUPLICATE_KEY',
        field,
      });
    }
    res.status(500).json({ message: 'Error', error: err.message });
  }
};

export const userStatistics = {
  getNewUsersPerDay,
  getTotalUsersStats,
  getUsersByBalance,
  getUsersWithoutAvatar,
  getDashboardStats,
};