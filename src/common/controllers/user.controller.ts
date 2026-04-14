// @ts-nocheck
import { Model } from 'mongoose';
import { handleNearbyPlayers } from '../../matatu/websocket/handlers/handleNearbyPlayers';
import { clients } from '../../matatu/websocket/state';
import { sendPushNotification } from '@common/firebase/notifications';
import { sendMessage } from '@common/services/sms';

// ----------------------------------------------------------------------
// STATISTIC CONTROLLERS
// ----------------------------------------------------------------------

/**
 * Detailed User Statistics Aggregator
 */
export const getDetailedSystemStats = async (req, res) => {
  try {
    const { User } = req.db;
    const now = new Date();

    const fiveDaysAgo = new Date(now);
    fiveDaysAgo.setDate(fiveDaysAgo.getDate() - 5);

    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);

    const startOf7Days = new Date(now);
    startOf7Days.setDate(startOf7Days.getDate() - 7);

    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfYear = new Date(now.getFullYear(), 0, 1);

    const graphDays = parseInt(req.query.days) || 7;
    const graphStartDate = new Date(now);
    graphStartDate.setDate(graphStartDate.getDate() - graphDays);
    graphStartDate.setHours(0, 0, 0, 0);

    const [
      totalUsers,
      inactiveUsersCount,
      newUsersToday,
      newUsersLast7Days,
      newUsersThisMonth,
      newUsersThisYear,
      topPointsUsers,
      topBalanceUsers,
      eliteUsers,
      dailySignupsRaw
    ] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ lastPlayed: { $lt: fiveDaysAgo } }),
      User.countDocuments({ createdAt: { $gte: startOfToday } }),
      User.countDocuments({ createdAt: { $gte: startOf7Days } }),
      User.countDocuments({ createdAt: { $gte: startOfMonth } }),
      User.countDocuments({ createdAt: { $gte: startOfYear } }),
      User.find({}).sort({ points: -1 }).limit(20).select('username points avatar accountId'),
      User.find({}).sort({ balance: -1 }).limit(10).select('username balance avatar accountId'),
      User.find({ gamesPlayed: { $gte: 20 } }).sort({ winRate: -1, balance: -1 }).limit(5).select('username winRate balance gamesPlayed avatar accountId'),
      User.aggregate([
        { $match: { createdAt: { $gte: graphStartDate } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
            active: { $sum: { $cond: [{ $gt: ['$gamesPlayed', 5] }, 1, 0] } },
            inactive: { $sum: { $cond: [{ $lte: ['$gamesPlayed', 5] }, 1, 0] } }
          }
        },
        { $sort: { _id: 1 } }
      ])
    ]);

    const dailyAcquisition = [];
    const currentGraphDate = new Date(graphStartDate);
    const endGraphDate = new Date();
    endGraphDate.setHours(23, 59, 59, 999);

    while (currentGraphDate <= endGraphDate) {
      const dateStr = currentGraphDate.toISOString().split('T')[0];
      const found = dailySignupsRaw.find(d => d._id === dateStr);
      dailyAcquisition.push({
        date: dateStr,
        count: found ? found.count : 0,
        active: found ? found.active : 0,
        inactive: found ? found.inactive : 0
      });
      currentGraphDate.setDate(currentGraphDate.getDate() + 1);
    }

    res.json({
      success: true,
      timestamp: now,
      overview: {
        totalUsers,
        inactiveUsers: inactiveUsersCount,
        activeRatio: totalUsers > 0 ? ((totalUsers - inactiveUsersCount) / totalUsers).toFixed(2) : 0
      },
      acquisition: {
        today: newUsersToday,
        last7Days: newUsersLast7Days,
        thisMonth: newUsersThisMonth,
        thisYear: newUsersThisYear,
        graphPeriod: `Last ${graphDays} days`,
        dailyTrend: dailyAcquisition
      },
      leaderboards: {
        highestPoints: topPointsUsers,
        largestBalances: topBalanceUsers,
        elitePlayers: eliteUsers
      }
    });

  } catch (err) {
    console.error('❌ Error fetching detailed system stats:', err);
    res.status(500).json({ message: 'Error fetching detailed stats', error: err.message });
  }
};

export const getNewUsersPerDay = async (req, res) => {
  try {
    const { User } = req.db; 
    const days = parseInt(req.query.days) || 7;
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);

    const newUsersData = await User.aggregate([
      { $match: { createdAt: { $gte: startDate } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
          users: { $push: { username: '$username', email: '$email', accountId: '$accountId', avatar: '$avatar', _id: '$_id' } },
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
    res.json({ success: true, period: `Last ${days} days`, totalNewUsers, data: result });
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

    const usersWithoutAvatar = await User.countDocuments({ $or: [{ avatar: { $exists: false } }, { avatar: null }] });

    const balanceStats = await User.aggregate([
      { $group: { _id: null, avgBalance: { $avg: '$balance' }, totalBalance: { $sum: '$balance' }, maxBalance: { $max: '$balance' }, minBalance: { $min: '$balance' } } },
    ]);

    res.json({
      success: true,
      stats: { total: totalUsers, real: realUsers, ai: aiUsers, active: activeUsers, withoutAvatar: usersWithoutAvatar, newToday: usersToday, newThisWeek: usersThisWeek, newThisMonth: usersThisMonth },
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

    const users = await User.find(filter).select('phoneNumber username').sort({ createdAt: -1 }).skip(skip).limit(limit).lean();
    const totalUsers = await User.countDocuments(filter);
    const totalPages = Math.ceil(totalUsers / limit);

    res.json({ success: true, pagination: { currentPage: page, totalPages, totalUsers, usersPerPage: limit, hasNextPage: page < totalPages, hasPrevPage: page > 1 }, data: users });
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

    const usersWithRank = users.map((user, index) => ({ ...user, rank: skip + index + 1 }));

    res.json({ success: true, pagination: { currentPage: page, totalPages, totalUsers, usersPerPage: limit, hasNextPage: page < totalPages, hasPrevPage: page > 1 }, data: usersWithRank });
  } catch (err) {
    console.error('❌ Error fetching users by balance:', err);
    res.status(500).json({ message: 'Error fetching users', error: err.message });
  }
};

// ----------------------------------------------------------------------
// ADMIN ACTIONS: BLOCKING, BONUSES, MESSAGING
// ----------------------------------------------------------------------

export const toggleBlockUser = async (req, res) => {
  try {
    const { User } = req.db;
    const { userId, isBlocked, reason } = req.body;

    if (!userId) return res.status(400).json({ message: 'User ID is required' });

    const update = { isBlocked: !!isBlocked, blockReason: isBlocked ? (reason || 'Admin action') : '' };
    const user = await User.findByIdAndUpdate(userId, update, { new: true }).select('username isBlocked blockReason');

    if (!user) return res.status(404).json({ message: 'User not found' });

    res.json({ success: true, message: `User ${user.username} is now ${isBlocked ? 'BLOCKED' : 'ACTIVE'}`, user });
  } catch (error) {
    console.error('❌ Error toggling block status:', error);
    res.status(500).json({ message: 'Action failed', error: error.message });
  }
};

export const sendBonusToUsers = async (req, res) => {
  try {
    const { User } = req.db;
    const { userIds, amount, expiryHours = 24, reason } = req.body;

    if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ message: 'List of userIds is required' });
    }
    if (!amount || amount <= 0) {
      return res.status(400).json({ message: 'Valid bonus amount is required' });
    }

    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + expiryHours);

    const bonusData = {
      activeBonus: {
        amount,
        expiresAt,
        status: 'pending',
        sentAt: new Date(),
        reason: reason || 'Admin Bonus'
      }
    };

    const result = await User.updateMany(
      { _id: { $in: userIds } },
      { $set: bonusData }
    );

    const users = await User.find({ _id: { $in: userIds } }).select('phoneNumber username deviceId');
    const phoneNumbers = users.map(u => u.phoneNumber).filter(p => p && p.length > 5);
    const validUserIds = users.map(u => u._id.toString());

    if (phoneNumbers.length > 0) {
      const smsMessage = `🎁 Matatu Live: You received UGX ${amount.toLocaleString()} bonus cash! Valid for ${expiryHours}h. Log in now to claim & play!`;
      sendMessage({ to: phoneNumbers, message: smsMessage }).catch(e => console.error("Bonus SMS failed:", e));
    }

    if (validUserIds.length > 0) {
      const pushTitle = "💰 Cash Bonus Received!";
      const pushBody = `You got UGX ${amount.toLocaleString()} free cash! ⏳ Expires in ${expiryHours}h. Tap to claim now.`;
      
      sendPushNotification({
        userIds: validUserIds,
        type: 'BONUS_RECEIVED',
        title: pushTitle,
        body: pushBody,
        data: { amount, type: 'bonus' }
      }).catch(e => console.error("Bonus Push failed:", e));
    }

    res.json({
      success: true,
      message: `Bonus sent to ${result.modifiedCount} users`,
      details: result,
      notifications: {
        smsCount: phoneNumbers.length,
        pushCount: validUserIds.length
      }
    });
  } catch (error) {
    console.error('❌ Error sending bonus:', error);
    res.status(500).json({ message: 'Failed to send bonus', error: error.message });
  }
};

export const sendMessageToUsers = async (req, res) => {
  try {
    const { User } = req.db;
    const { userIds, message } = req.body;

    if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ message: 'User IDs required' });
    }
    if (!message) return res.status(400).json({ message: 'Message content required' });

    const users = await User.find({ _id: { $in: userIds }, phoneNumber: { $exists: true, $ne: null } }).select('phoneNumber');
    const phoneNumbers = users.map(u => u.phoneNumber).filter(p => p && p.length > 5);

    if (phoneNumbers.length === 0) return res.json({ success: false, message: 'No valid phone numbers found' });

    const result = await sendMessage({ to: phoneNumbers, message });
    
    res.json({ success: true, message: `SMS queued for ${phoneNumbers.length} users`, providerResult: result });
  } catch (error) {
    console.error('❌ Error sending SMS:', error);
    res.status(500).json({ message: 'Failed to send SMS', error: error.message });
  }
};

export const sendSmsToInactiveUsers = async (req, res) => {
  try {
    const { User } = req.db;
    const { days, message } = req.body;

    if (!days || isNaN(days)) return res.status(400).json({ message: 'Valid days parameter required' });
    if (!message) return res.status(400).json({ message: 'Message content required' });

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - Number(days));

    const users = await User.find({ lastPlayed: { $lt: cutoffDate }, phoneNumber: { $exists: true, $ne: null }, isBlocked: false, isAI: false }).select('phoneNumber');
    const phoneNumbers = users.map(u => u.phoneNumber).filter(p => p && p.length > 5);

    if (phoneNumbers.length === 0) return res.json({ success: false, message: 'No inactive users found' });

    const result = await sendMessage({ to: phoneNumbers, message });
    
    res.json({ success: true, targetCount: phoneNumbers.length, message: `SMS queued for ${phoneNumbers.length} inactive users`, providerResult: result });
  } catch (error) {
    console.error('❌ Error sending inactive SMS:', error);
    res.status(500).json({ message: 'Failed to send SMS', error: error.message });
  }
};

export const getAllTransactions = async (req, res) => {
  try {
    const { Transaction } = req.db;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const userId = req.query.userId;
    const query: any = {};
    if (userId) query.userId = userId;
    const skip = (page - 1) * limit;
    const [transactions, total] = await Promise.all([
      Transaction.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Transaction.countDocuments(query)
    ]);
    res.json({ success: true, data: transactions, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  } catch (error) {
    res.status(500).json({ message: 'Error', error: error.message });
  }
};

export const getUsersList = async (req, res) => {
  try {
    const { User } = req.db;
    const { page = 1, limit = 20, sort = 'createdAt', order = 'desc', search = '', isAI, isBlocked, minBalance, maxBalance, minGames, minInactiveDays } = req.query;
    const query: any = {};
    if (search) {
      const searchRegex = new RegExp(search, 'i');
      const orClauses = [{ username: searchRegex }, { email: searchRegex }, { phoneNumber: searchRegex }];
      if (!isNaN(Number(search))) orClauses.push({ accountId: Number(search) });
      query.$or = orClauses;
    }
    if (isAI !== undefined) query.isAI = isAI === 'true';
    if (isBlocked !== undefined) query.isBlocked = isBlocked === 'true';
    if (minBalance !== undefined || maxBalance !== undefined) {
      query.balance = {};
      if (minBalance !== undefined) query.balance.$gte = Number(minBalance);
      if (maxBalance !== undefined) query.balance.$lte = Number(maxBalance);
    }
    if (minGames !== undefined) query.gamesPlayed = { $gte: Number(minGames) };
    if (minInactiveDays !== undefined) {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - Number(minInactiveDays));
      query.lastPlayed = { $lt: cutoffDate };
    }
    const sortOrder = order === 'asc' ? 1 : -1;
    const skip = (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit));
    const [users, total] = await Promise.all([
      User.find(query).select('-deviceId -activeBonus -tournamentProgress').sort({ [sort]: sortOrder }).skip(skip).limit(Number(limit)).lean(),
      User.countDocuments(query)
    ]);
    res.json({ success: true, meta: { total, page: Number(page), limit: Number(limit), totalPages: Math.ceil(total / Number(limit)) }, data: users });
  } catch (error) {
    res.status(500).json({ message: 'Error', error: error.message });
  }
};

export const getDashboardStats = async (req, res) => {
  try {
    const { User } = req.db; 
    const [totalStats, recentActivity, topUsers] = await Promise.all([
      getTotalStatsData(User),
      getRecentActivityData(7, User),
      User.find().select('username balance points gamesPlayed gamesWon avatar').sort({ balance: -1 }).limit(10).lean(),
    ]);
    res.json({ success: true, totalStats, recentActivity, topUsers: topUsers.map((user, index) => ({ ...user, rank: index + 1 })) });
  } catch (err) {
    res.status(500).json({ message: 'Error', error: err.message });
  }
};

// ----------------------------------------------------------------------
// HELPER FUNCTIONS (Internal stats logic)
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

// ----------------------------------------------------------------------
// TOURNAMENT HELPERS
// ----------------------------------------------------------------------

export const ensureTrialBattle = async (TournamentModel) => {
  try {
    const existing = await TournamentModel.findOne({ name: 'TRIAL BATTLE', type: 'public' });

    if (existing) {
      await TournamentModel.deleteOne({ _id: existing._id });
    }

    const trialBattle = await TournamentModel.create({
      grandPrize: { type: 'coins', value: 0 }, 
      name: 'TRIAL BATTLE',
      type: 'public',
      userId: '6944525e50d05ed4a9bf9d8a', 
      allowedUsers: [],
      levels: [{ name: 'Stage 1', coins: 0, points: 0 }],
      matchFormat: 3, 
      status: 'active',
    });

    return trialBattle;
  } catch (error) {
    console.error('❌ Error ensuring trial battle:', error);
    throw error;
  }
};

export const ensurePublicTournament = async (TournamentModel) => {
  try {
    let publicTournament = await TournamentModel.findOne({
      status: 'active',
      type: 'public',
      name: 'Global Championship',
    });

    if (!publicTournament) {
      // Create new Global Championship with exactly 7 levels & Time Constraints
      publicTournament = await TournamentModel.create({
        name: 'Global Championship',
        type: 'public',
        status: 'active',
        matchFormat: 3,
        amount: 5000, 
        levels: [
          { name: 'qualifier 1', coins: 0, points: 0 },
          { name: 'round of 64', coins: 0, points: 0 },
          { name: 'Round of 32', coins: 0, points: 0 },
          { name: 'Round of 16', coins: 0, points: 0 },
          { name: 'Quarter Finals', coins: 0, points: 0 },
          { name: 'Semi Finals', coins: 0, points: 0 },
          { name: 'Finals', coins: 10000, points: 10 }
        ],
        activeTime: { start: '09:00', end: '23:59' },
        launchDate: new Date('2026-06-11T12:00:00.000Z')
      });
    } else {
      // Validate/Patch existing tournament to enforce 7 levels & rules
      let needsSave = false;
      
      // ✅ SAFETY: Reset invalid prize tiers that might exist in old database entries
      const currentBasePrize = (publicTournament.grandPrize?.value || 0) / 2;
      const allowedTiers = [500, 1000, 2000, 5000, 10000];
      
      if (!allowedTiers.includes(currentBasePrize)) {
        publicTournament.amount = 5000; // Reset virtual 'amount' back to a safe known tier (results in 10000 Grand Prize)
        needsSave = true;
      }
      
      if (!publicTournament.levels || publicTournament.levels.length !== 7) {
        publicTournament.levels = [
          { name: 'qualifier 1', coins: 0, points: 0 },
          { name: 'round of 64', coins: 0, points: 0 },
          { name: 'Round of 32', coins: 0, points: 0 },
          { name: 'Round of 16', coins: 0, points: 0 },
          { name: 'Quarter Finals', coins: 0, points: 0 },
          { name: 'Semi Finals', coins: 0, points: 0 },
          { name: 'Finals', coins: publicTournament.grandPrize?.value || 10000, points: publicTournament.grandPrize?.points || 10 }
        ];
        needsSave = true;
      }
      if (!publicTournament.activeTime || !publicTournament.activeTime.start) {
        publicTournament.activeTime = { start: '09:00', end: '23:59' };
        needsSave = true;
      }
      if (!publicTournament.launchDate) {
        publicTournament.launchDate = new Date('2026-06-11T12:00:00.000Z');
        needsSave = true;
      }

      if (needsSave) {
        await publicTournament.save();
      }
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
      'name type levels grandPrize status allowedUsers matchFormat stake activeTime launchDate',
    );

    if (!userWithTournaments || !userWithTournaments.tournamentProgress) {
      return [];
    }

    return userWithTournaments.tournamentProgress
      .filter((progress) => progress.tournamentId)
      .map((progress) => {
        const tournament = progress.tournamentId;
        const levels = tournament.levels || [];
        const levelNames = levels.map((l: any) => l.name);

        return {
          grandPrize: tournament.grandPrize,
          _id: tournament._id,
          name: tournament.name,
          type: tournament.type,
          allowedUsers: tournament.allowedUsers || [],
          levels: progress.levels || [],
          levelNames: levelNames,
          tournamentCount: levels.length, 
          matchFormat: tournament.matchFormat || 3,
          stake: tournament.stake,
          status: tournament.status,
          currentLevel: progress.currentLevel,
          opponentsPlayed: progress.opponentsPlayed,
          userStatus: progress.status,
          lastUpdated: progress.lastUpdated,
          activeTime: tournament.activeTime,
          launchDate: tournament.launchDate,
          tournamentId: tournament._id.toString(),
        };
      });
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    throw error;
  }
};

// ----------------------------------------------------------------------
// STANDARD USER ACTIONS (CRUD)
// ----------------------------------------------------------------------

export const createUser = async (req, res) => {
  const { username, email, photoURL, phoneNumber } = req.body;
  const { User, AccountCounter } = req.db; 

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
  let id = req.params.id || req.user?._id;
   
  if (!req.db) {
    console.error("❌ Critical: req.db is undefined in getUser.");
    return res.status(500).json({ message: "Internal Server Error: DB Context missing" });
  }

  const { User, Tournament, Prize, Theme } = req.db; 

  try {
    const deviceId = req.headers['x-device-id'] as string || null;
    let userDoc = null;

    if (id && id.match(/^[0-9a-fA-F]{24}$/)) {
      userDoc = await User.findById(id);
    }

    if (!userDoc && deviceId) {
      userDoc = await User.findOne({ deviceId });
    }

    if (!userDoc) {
      return res.status(404).json({ message: 'User not found' });
    }

    id = userDoc._id.toString();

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

    const user = await handleNearbyPlayers(
      id, 
      deviceId, 
      { User, Tournament, Prize, Theme }
    );
    
    if (!user) return res.status(404).json({ message: 'User not found after processing' });

    res.json({
      ...user,
      bonusClaimed,
      bonusAmount,
      bonusExpired,
    });
  } catch (err: any) {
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
  const { User } = req.db; 

  try {
    const deviceId = req.headers['x-device-id'] || updateData.deviceId || null;
    const currentUser = await User.findById(id);
    if (!currentUser) return res.status(404).json({ message: 'User not found' });

    delete updateData.points;
    delete updateData.balance;
    delete updateData.position;

    if (updateData.username && updateData.username !== currentUser.username) {
        const ONE_DAY_MS = 24 * 60 * 60 * 1000;
        const timeDiff = new Date() - new Date(currentUser.createdAt);
        
        if (timeDiff > ONE_DAY_MS) {
            return res.status(403).json({ 
                success: false, 
                message: 'Username can only be changed within 24 hours of account creation.' 
            });
        }

        const lowerUsername = updateData.username.toLowerCase();
        const blacklistedWords = [
            'fuck', 'shit', 'bitch', 'ass', 'dick', 'pussy', 'whore', 'cunt', 'nigger', 'bastard', 'sex', 'faggot',
            'mbolo', 'kuma', 'matako', 'nyoko', 'malaya', 'musilu', 'mbwa', 'kasiru', 'fala', 'zonto', 
            'kibya', 'nguru', 'maana', 'jangu', 'senge', 'kiface', 'kike', 'musono', 'mizi'
        ];

        if (blacklistedWords.some(word => lowerUsername.includes(word))) {
            return res.status(400).json({ 
                success: false, 
                message: 'Username contains restricted or inappropriate language.' 
            });
        }
    }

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

    delete updateData.createdAt;

    let user = await User.findByIdAndUpdate(id, updateData, { new: true });
    if (!user) return res.status(404).json({ message: 'User not found' });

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
  getDetailedSystemStats,
};