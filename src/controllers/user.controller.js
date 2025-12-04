import User from '../models/User';
import AccountCounter from '../models/AccountCounter';
import Tournament from '../models/Tournament';
import Referral from '../models/Referral';
import {
  convertToLocalFormat,
  processNewUserReferral,
  detectFraudulentReferrals,
} from '../utils/referral.util';

export const getNewUsersPerDay = async (req, res) => {
  try {
    const days = parseInt(req.query.days) || 30; // Default to 30 days

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);

    // Aggregate users by creation date
    const newUsersData = await User.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
          },
          count: { $sum: 1 },
          users: {
            $push: {
              username: '$username',
              email: '$email',
              accountId: '$accountId',
              avatar: '$avatar',
            },
          },
        },
      },
      {
        $sort: { _id: 1 },
      },
      {
        $project: {
          date: '$_id',
          count: 1,
          users: 1,
          _id: 0,
        },
      },
    ]);

    // Fill in missing dates with 0 users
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
    res.status(500).json({
      message: 'Error fetching new users statistics',
      error: err.message,
    });
  }
};

// Get total users count and breakdown
export const getTotalUsersStats = async (req, res) => {
  try {
    const totalUsers = await User.countDocuments();
    const activeUsers = await User.countDocuments({ points: { $gt: 0 } });
    const aiUsers = await User.countDocuments({ isAI: true });
    const realUsers = totalUsers - aiUsers;

    // Get users registered today
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const usersToday = await User.countDocuments({
      createdAt: { $gte: today },
    });

    // Get users registered this week
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    weekAgo.setHours(0, 0, 0, 0);
    const usersThisWeek = await User.countDocuments({
      createdAt: { $gte: weekAgo },
    });

    // Get users registered this month
    const monthAgo = new Date();
    monthAgo.setMonth(monthAgo.getMonth() - 1);
    monthAgo.setHours(0, 0, 0, 0);
    const usersThisMonth = await User.countDocuments({
      createdAt: { $gte: monthAgo },
    });

    // ✅ Count users without avatar
    const usersWithoutAvatar = await User.countDocuments({
      $or: [{ avatar: { $exists: false } }, { avatar: null }],
    });

    // Average balance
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
      balance: balanceStats[0] || {
        avgBalance: 0,
        totalBalance: 0,
        maxBalance: 0,
        minBalance: 0,
      },
    });
  } catch (err) {
    console.error('❌ Error fetching total users stats:', err);
    res.status(500).json({
      message: 'Error fetching total users statistics',
      error: err.message,
    });
  }
};

// ✅ NEW: Get users without avatar
export const getUsersWithoutAvatar = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 300;
    const page = parseInt(req.query.page) || 1;
    const skip = (page - 1) * limit;

    const filter = {
      $and: [
        {
          $or: [
            { avatar: { $exists: false } },
            { avatar: null },
            { avatar: '' },
          ],
        },
        {
          $or: [
            { phoneNumber: { $exists: false } },
            { phoneNumber: null },
            { phoneNumber: '' },
          ],
        },
      ],
    };

    const users = await User.find(filter)
      .select('uid phoneNumber username')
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
    res.status(500).json({
      message: 'Error fetching users',
      error: err.message,
    });
  }
};

// Get users sorted by balance (richest users)
export const getUsersByBalance = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 100;
    const page = parseInt(req.query.page) || 1;
    const skip = (page - 1) * limit;

    // Get users sorted by balance
    const users = await User.find()
      .select(
        'uid accountId username email balance points gamesPlayed gamesWon winRate lastPlayed createdAt isAI avatar',
      )
      .sort({ balance: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    // Get total count for pagination
    const totalUsers = await User.countDocuments();
    const totalPages = Math.ceil(totalUsers / limit);

    // Add rank/position to each user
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
    res.status(500).json({
      message: 'Error fetching users by balance',
      error: err.message,
    });
  }
};

// Get comprehensive dashboard statistics
export const getDashboardStats = async (req, res) => {
  try {
    const [totalStats, recentActivity, topUsers] = await Promise.all([
      // Total statistics
      getTotalStatsData(),

      // Recent 7 days activity
      getRecentActivityData(7),

      // Top 10 richest users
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
    res.status(500).json({
      message: 'Error fetching dashboard statistics',
      error: err.message,
    });
  }
};

// Helper function to get total stats
async function getTotalStatsData() {
  const totalUsers = await User.countDocuments();
  const aiUsers = await User.countDocuments({ isAI: true });
  const activeUsers = await User.countDocuments({ points: { $gt: 0 } });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const usersToday = await User.countDocuments({ createdAt: { $gte: today } });

  const usersWithoutAvatar = await User.countDocuments({
    $or: [{ avatar: { $exists: false } }, { avatar: null }],
  });

  const balanceStats = await User.aggregate([
    {
      $group: {
        _id: null,
        avgBalance: { $avg: '$balance' },
        totalBalance: { $sum: '$balance' },
      },
    },
  ]);

  const gameStats = await User.aggregate([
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

// Helper function to get recent activity
async function getRecentActivityData(days) {
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  startDate.setHours(0, 0, 0, 0);

  const dailyUsers = await User.aggregate([
    {
      $match: { createdAt: { $gte: startDate } },
    },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        count: { $sum: 1 },
      },
    },
    {
      $sort: { _id: 1 },
    },
  ]);

  return dailyUsers.map((d) => ({
    date: d._id,
    newUsers: d.count,
  }));
}

// Export all statistics functions
export const userStatistics = {
  getNewUsersPerDay,
  getTotalUsersStats,
  getUsersByBalance,
  getUsersWithoutAvatar,
  getDashboardStats,
};

// Function to ensure trial battle exists
export const ensureTrialBattle = async () => {
  try {
    // Check if trial battle already exists
    const existing = await Tournament.findOne({
      name: 'TRIAL BATTLE',
      type: 'public',
    });

    if (existing) {
      // Delete the existing trial battle
      await Tournament.deleteOne({ _id: existing._id });
      console.log('🗑️ Deleted existing trial battle:', existing._id);
    }

    // Create a fresh trial battle
    const trialBattle = await Tournament.create({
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

    console.log('✅ Created new trial battle:', trialBattle._id);
    return trialBattle;
  } catch (error) {
    console.error('❌ Error ensuring trial battle:', error);
    throw error;
  }
};

export const ensurePublicTournament = async () => {
  try {
    // First, check if there's any active public tournament
    let publicTournament = await Tournament.findOne({
      status: 'active',
      type: 'public',
      name: 'Global Championship',
    });

    if (!publicTournament) {
      // If no active public tournament exists, create one
      publicTournament = await Tournament.create({
        name: 'Global Championship',
        type: 'public',
        status: 'active',
        levels: 7,
        stake: { amount: 100, charge: 0, points: 20 },
        grandPrize: {
          type: 'coins',
          value: 1000,
        },
      });
      console.log('✅ Created public tournament:', publicTournament._id);
    }

    return publicTournament;
  } catch (error) {
    console.error('❌ Error ensuring public tournament:', error);
    throw error;
  }
};

// Initialize public tournament and trial battle on application start
export const initializeTournaments = async () => {
  try {
    await ensureTrialBattle();
    await ensurePublicTournament();
    console.log('✅ Tournament initialization complete');
  } catch (error) {
    console.error('❌ Error initializing tournaments:', error);
  }
};

// Function to clean up invalid tournament progress entries
export const cleanupInvalidTournamentProgress = async (user) => {
  try {
    if (!user.tournamentProgress || user.tournamentProgress.length === 0) {
      return user;
    }

    const validProgressEntries = [];
    const invalidTournamentIds = [];

    // Check each tournament progress entry
    for (const progress of user.tournamentProgress) {
      if (progress.tournamentId) {
        // Check if tournament still exists
        const tournament = await Tournament.findById(progress.tournamentId);
        if (tournament) {
          validProgressEntries.push(progress);
        } else {
          invalidTournamentIds.push(progress.tournamentId);
          console.log(
            `🧹 Found invalid tournament reference: ${progress.tournamentId} for user: ${user.username}`,
          );
        }
      }
    }

    // If we found invalid entries, update the user
    if (invalidTournamentIds.length > 0) {
      console.log(
        `🧹 Cleaning up ${invalidTournamentIds.length} invalid tournament entries for user: ${user.username}`,
      );

      await User.findByIdAndUpdate(user._id, {
        $set: { tournamentProgress: validProgressEntries },
      });

      // Return updated user object
      user.tournamentProgress = validProgressEntries;
    }

    return user;
  } catch (error) {
    console.error('❌ Error cleaning up tournament progress:', error);
    return user; // Return original user if cleanup fails
  }
};

// Updated ensureUserTournamentProgress function
export const ensureUserTournamentProgress = async (user) => {
  try {
    // First clean up any invalid tournament progress
    const cleanedUser = await cleanupInvalidTournamentProgress(user);

    const publicTournament = await ensurePublicTournament();

    // Check if user already has progress in the public tournament
    const existingProgress = cleanedUser.tournamentProgress?.find(
      (progress) =>
        progress.tournamentId?.toString() === publicTournament._id.toString(),
    );

    if (!existingProgress) {
      // Add public tournament progress to user
      const tournamentProgress = {
        tournamentId: publicTournament._id,
        currentLevel: 1,
        levels: [], // Initialize empty levels array
        opponentsPlayed: [],
        status: 'active',
        lastUpdated: new Date(),
      };

      // Update user with new tournament progress - include all fields
      const updatedUser = await User.findByIdAndUpdate(
        cleanedUser._id,
        {
          $push: { tournamentProgress: tournamentProgress },
        },
        { new: true },
      ).populate(
        'tournamentProgress.tournamentId',
        'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
      );

      console.log(
        `✅ Added public tournament progress for user: ${cleanedUser.username}`,
      );
      return updatedUser;
    }

    // User already has tournament progress, just populate the data with all fields
    return await User.findById(cleanedUser._id).populate(
      'tournamentProgress.tournamentId',
      'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
    );
  } catch (error) {
    console.error('❌ Error ensuring user tournament progress:', error);
    throw error;
  }
};

// Updated function to get all user tournaments with progress levels
export const getUserTournaments = async (user) => {
  try {
    // First clean up any invalid tournament progress
    const cleanedUser = await cleanupInvalidTournamentProgress(user);

    // Ensure user has tournament progress populated - include all tournament fields including levelNames
    const userWithTournaments = await User.findById(cleanedUser._id).populate(
      'tournamentProgress.tournamentId',
      'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
    );

    if (!userWithTournaments || !userWithTournaments.tournamentProgress) {
      return [];
    }

    // Transform tournament progress into the desired format, filtering out null tournaments
    const tournaments = userWithTournaments.tournamentProgress
      .filter((progress) => progress.tournamentId) // Filter out entries with null/undefined tournamentId
      .map((progress) => {
        const tournament = progress.tournamentId;
        // Get level names from the tournament's database field
        const levelNames = tournament.levelNames || [];

        return {
          grandPrize: tournament.grandPrize,
          _id: tournament._id,
          name: tournament.name,
          type: tournament.type,
          allowedUsers: tournament.allowedUsers || [],
          levels: progress.levels || [], // ✅ Use progress levels array instead of tournament.levels (number)
          levelNames: levelNames, // ✅ Add level names array
          tournamentCount: tournament.levels, // ✅ Add tournament total levels as tournamentCount
          matchFormat: tournament.matchFormat || 3, // Default to 3 if not set
          stake: tournament.stake, // Default to 100 if not set
          status: tournament.status,
          currentLevel: progress.currentLevel,
          opponentsPlayed: progress.opponentsPlayed,
          userStatus: progress.status,
          lastUpdated: progress.lastUpdated,
          tournamentId: tournament._id.toString(),
        };
      });

    return tournaments;
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    throw error;
  }
};

const handleNearbyPlayers = async (uid, deviceId = null, fcmToken = null, country = null) => {
  try {
    // Helper function to round points
    const roundPoints = (points) => {
      const decimal = points % 1;
      const integer = Math.floor(points);

      // 0 - 0.5 stays as integer (rounds down)
      // 0.5 - 1 rounds up
      return decimal < 0.5 ? integer : integer + 1;
    };

    // Fetch user
    const user = await User.findOne({ uid });
    if (!user) {
      throw new Error('User not found');
    }

    // Prepare update object for device info
    const deviceUpdate = {};
    if (deviceId) {
      deviceUpdate.deviceId = deviceId;
    }
    if (fcmToken) {
      deviceUpdate.fcmToken = fcmToken;
      deviceUpdate.fcmTokenUpdatedAt = new Date();
    }

    // Update device info if provided
    if (Object.keys(deviceUpdate).length > 0) {
      await User.findOneAndUpdate(
        { uid },
        { $set: deviceUpdate },
        { new: true },
      );
    }

    // Clean up invalid tournament progress and ensure user has default tournament progress
    const userWithTournament = await ensureUserTournamentProgress(user);

    // Fetch top players sorted by points
    const users = await User.find()
      .sort({ points: -1 })
      .select('id uid username points')
      .exec();

    const currentIndex = users.findIndex(
      (u) => u.id.toString() === userWithTournament.id.toString(),
    );

    if (currentIndex === -1) {
      throw new Error('User not found in leaderboard');
    }

    const position = currentIndex + 1;
    const nearby = [];

    // Special handling for first position player - show 2 extra players below
    if (position === 1) {
      nearby.push({
        userId: userWithTournament.id,
        username: userWithTournament.username,
        points: roundPoints(userWithTournament.points),
        position: 1,
        active: true,
      });

      for (let i = 1; i <= 2 && currentIndex + i < users.length; i++) {
        const nextPlayer = users[currentIndex + i];
        nearby.push({
          userId: nextPlayer.id,
          username: nextPlayer.username,
          points: roundPoints(nextPlayer.points),
          position: currentIndex + i + 1,
          active: false,
        });
      }
    } else {
      // Standard nearby logic for non-first position players
      if (currentIndex > 0) {
        const prev = users[currentIndex - 1];
        nearby.push({
          userId: prev.id,
          username: prev.username,
          points: roundPoints(prev.points),
          position: currentIndex,
          active: false,
        });
      }

      nearby.push({
        userId: userWithTournament.id,
        username: userWithTournament.username,
        points: roundPoints(userWithTournament.points),
        position: position,
        active: true,
      });

      if (currentIndex < users.length - 1) {
        const next = users[currentIndex + 1];
        nearby.push({
          userId: next.id,
          username: next.username,
          points: roundPoints(next.points),
          position: currentIndex + 2,
          active: false,
        });
      }
    }

    // Get all tournaments for the user (this will be cleaned up)
    const tournaments = await getUserTournaments(userWithTournament);

    // Update user with rank and return with tournament data, excluding tournamentProgress
    const updated = await User.findOneAndUpdate(
      { uid: userWithTournament.uid },
      {
        $set: {
          rank: nearby,
          position,
        },
      },
      { new: true },
    ).select('-password -tournamentProgress');

    // Logic for permissions based on country
    const permissions = (country === 'UG') 
      ? ['DEPOSIT', 'WITHDRAW'] 
      : ['DEPOSIT'] ;

    // Add tournaments and permissions to the response with rounded points
    const userResponse = {
      ...updated.toObject(),
      points: roundPoints(updated.points), // Round the main user points too
      tournaments: tournaments,
      payments: permissions,
    };

    return userResponse;
  } catch (error) {
    console.error('❌ Error in handleNearbyPlayers:', error);
    throw error;
  }
};

// Helper function to validate and process referrals
const validateAndProcessReferral = async (phoneNumber, userId, deviceId) => {
  try {
    if (!phoneNumber) {
      console.log('⚠️ No phone number provided for referral validation');
      return { success: false, reason: 'No phone number' };
    }

    // Convert phone number to local format for matching
    const localFormat = convertToLocalFormat(phoneNumber);

    console.log(`🔍 Checking referral for phone: ${localFormat}`);

    // Find pending referral for this phone number
    const referral = await Referral.findOne({
      phoneNumber: localFormat,
      registered: false,
      status: 'pending',
    }).populate('referrerId');

    if (!referral) {
      console.log(`ℹ️ No pending referral found for ${localFormat}`);
      return { success: false, reason: 'No pending referral found' };
    }

    console.log(
      `✅ Found pending referral from user ${referral.referrerAccountId}`,
    );

    // Check for fraud - if same device as referrer
    if (deviceId && referral.deviceId === deviceId) {
      console.log(
        `⚠️ FRAUD DETECTED: Same device used for referral and registration`,
      );

      await Referral.findByIdAndUpdate(referral._id, {
        status: 'rejected',
        rejectionReason:
          'Same device used for referral and registration - potential self-referral',
        registered: false,
        registeredUserId: userId,
        registeredAt: new Date(),
      });

      return {
        success: false,
        reason: 'Fraud detected - same device',
        fraudDetected: true,
      };
    }

    // Perform additional fraud checks
    if (referral.referrerId) {
      const fraudCheck = await detectFraudulentReferrals(
        referral.referrerId._id,
        deviceId,
      );

      if (fraudCheck.isSuspicious) {
        console.log(
          `⚠️ Suspicious referral pattern detected:`,
          fraudCheck.reasons,
        );

        await Referral.findByIdAndUpdate(referral._id, {
          status: 'rejected',
          rejectionReason: `Suspicious activity: ${fraudCheck.reasons.join(
            '; ',
          )}`,
          registered: true,
          registeredUserId: userId,
          registeredAt: new Date(),
        });

        return {
          success: false,
          reason: 'Suspicious activity detected',
          fraudDetected: true,
          details: fraudCheck.reasons,
        };
      }
    }

    // All checks passed - mark as registered and waiting for deposit
    await Referral.findByIdAndUpdate(referral._id, {
      registered: true,
      registeredUserId: userId,
      registeredAt: new Date(),
      status: 'waiting_for_deposit',
      deviceId: deviceId || referral.deviceId,
    });

    console.log(`✅ Referral marked as registered - waiting for first deposit`);

    return {
      success: true,
      referral,
      message: 'Referral validated and marked as registered',
    };
  } catch (error) {
    console.error('❌ Error validating referral:', error);
    return {
      success: false,
      reason: 'Validation error',
      error: error.message,
    };
  }
};

export const createUser = async (req, res) => {
  const { uid, username, email, photoURL, phoneNumber } = req.body;

  try {
    const existing = await User.findOne({ uid });
    if (existing) {
      console.log(`ℹ️ User ${uid} already exists, returning existing user`);
      return res.status(200).json(existing);
    }

    // Check if phone number already exists for a different user
    if (phoneNumber) {
      const existingUserWithPhone = await User.findOne({
        phoneNumber: phoneNumber,
        uid: { $ne: uid },
      });

      if (existingUserWithPhone) {
        console.log(
          `⚠️ Phone number ${phoneNumber} already belongs to user ${existingUserWithPhone.uid}`,
        );
        return res.status(400).json({
          success: false,
          message: 'This phone number is already registered to another account',
          error: 'PHONE_NUMBER_EXISTS',
        });
      }
    }

    // Check if email already exists for a different user
    if (email) {
      const existingUserWithEmail = await User.findOne({
        email: email,
        uid: { $ne: uid },
      });

      if (existingUserWithEmail) {
        console.log(
          `⚠️ Email ${email} already belongs to user ${existingUserWithEmail.uid}`,
        );
        return res.status(400).json({
          success: false,
          message: 'This email is already registered to another account',
          error: 'EMAIL_EXISTS',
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

    // Extract device ID from headers
    const deviceId = req.headers['x-device-id'] || req.body.deviceId || null;

    const newUser = await User.create({
      uid,
      balance: 500,
      accountId,
      username,
      email,
      photoURL,
      phoneNumber: phoneNumber || null,
      deviceId,
    });

    console.log(`✅ Created new user: ${username} (${accountId})`);

    // Validate and process referral if phone number exists
    if (phoneNumber) {
      const referralResult = await validateAndProcessReferral(
        phoneNumber,
        newUser._id,
        deviceId,
      );

      if (referralResult.success) {
        console.log(
          `✅ Referral processed successfully for new user ${username}`,
        );
      } else if (referralResult.fraudDetected) {
        console.log(`⚠️ Fraud detected during user creation for ${username}`);
      }
    }

    res.status(201).json(newUser);
  } catch (err) {
    console.error('❌ Error creating user:', err);

    // Handle MongoDB duplicate key errors
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern)[0];
      return res.status(400).json({
        success: false,
        message: `This ${field} is already registered to another account`,
        error: 'DUPLICATE_KEY',
        field: field,
      });
    }

    return res
      .status(500)
      .json({ message: 'Error creating user', error: err.message });
  }
};

export const getUser = async (req, res) => {
  const uid = req.params.uid || req.user.uid;

  try {
    // Extract device ID and FCM token from headers
    const deviceId = req.headers['x-device-id'] || null;
    const fcmToken = req.headers['x-fcm-token'] || null;
    const country = req.headers['x-country'] || '';

    const user = await handleNearbyPlayers(uid, deviceId, fcmToken);
    if (!user) return res.status(404).json({ message: 'User not found' });

    res.json(user);
  } catch (err) {
    console.error('❌ Error fetching user:', err);
    return res
      .status(404)
      .json({ message: 'Error fetching user', error: err.message });
  }
};

export const deleteUser = async (req, res) => {
  const { email } = req.params;

  try {
    const user = await User.findOneAndDelete({ email });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    } else {
      return res.json({ success: true, message: 'User account deleted' });
    }
  } catch (err) {
    console.error('❌ Error deleting user:', err);
    return res
      .status(500)
      .json({ message: 'Error deleting user', error: err.message });
  }
};

// Function to add a user to a specific tournament
export const addUserToTournament = async (userId, tournamentId) => {
  try {
    const tournament = await Tournament.findById(tournamentId);
    if (!tournament) {
      console.log('==addUserToTournament===', tournamentId);
      throw new Error('Tournament not found');
    }

    const user = await User.findById(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Clean up invalid tournament progress first
    await cleanupInvalidTournamentProgress(user);

    // Check if user is already in this tournament
    const existingProgress = user.tournamentProgress?.find(
      (progress) =>
        progress.tournamentId?.toString() === tournamentId.toString(),
    );

    if (existingProgress) {
      throw new Error('User already in this tournament');
    }

    // Add tournament progress
    const tournamentProgress = {
      tournamentId: tournament._id,
      currentLevel: 1,
      levels: [], // Initialize empty levels array
      opponentsPlayed: [],
      status: 'active',
      lastUpdated: new Date(),
    };

    await User.findByIdAndUpdate(
      userId,
      { $push: { tournamentProgress: tournamentProgress } },
      { new: true },
    );

    console.log(
      `✅ Added user ${user.username} to tournament: ${tournament.name}`,
    );
    return tournament;
  } catch (error) {
    console.error('❌ Error adding user to tournament:', error);
    throw error;
  }
};

// Function to get all active tournaments
export const getActiveTournaments = async () => {
  try {
    const tournaments = await Tournament.find({
      status: 'active',
    }).sort({ type: 1, createdAt: -1 }); // Public tournaments first, then by creation date

    return tournaments;
  } catch (error) {
    console.error('❌ Error getting active tournaments:', error);
    throw error;
  }
};

export const updateUser = async (req, res) => {
  const { uid } = req.params;
  const updateData = req.body;

  try {
    console.log('Updating user with data:', updateData);

    // Extract device ID from headers or body
    const deviceId = req.headers['x-device-id'] || updateData.deviceId || null;

    // Check if phone number is being updated and if it belongs to another user
    if (updateData.phoneNumber) {
      const existingUserWithPhone = await User.findOne({
        phoneNumber: updateData.phoneNumber,
        uid: { $ne: uid }, // Different UID
      });

      if (existingUserWithPhone) {
        console.log(
          `⚠️ Phone number ${updateData.phoneNumber} already belongs to user ${existingUserWithPhone.uid}`,
        );
        return res.status(400).json({
          success: false,
          message: 'This phone number is already registered to another account',
          error: 'PHONE_NUMBER_EXISTS',
        });
      }
    }

    // Check if email is being updated and if it belongs to another user
    if (updateData.email) {
      const existingUserWithEmail = await User.findOne({
        email: updateData.email,
        uid: { $ne: uid }, // Different UID
      });

      if (existingUserWithEmail) {
        console.log(
          `⚠️ Email ${updateData.email} already belongs to user ${existingUserWithEmail.uid}`,
        );
        return res.status(400).json({
          success: false,
          message: 'This email is already registered to another account',
          error: 'EMAIL_EXISTS',
        });
      }
    }

    // Try to update user first
    let user = await User.findOneAndUpdate({ uid }, updateData, { new: true });

    // If user not found → create new user
    if (!user) {
      console.log('User not found — creating new user');

      // Generate new accountId
      let counter = await AccountCounter.findOne();
      if (!counter) {
        counter = await AccountCounter.create({ lastAccountId: 2000 });
      }

      const accountId = counter.lastAccountId + 1;
      counter.lastAccountId = accountId;
      await counter.save();

      // Create new user
      user = await User.create({
        uid,
        accountId,
        balance: 500,
        deviceId,
        ...updateData,
      });

      console.log(
        `✅ Created new user via update: ${user.username} (${accountId})`,
      );

      // Validate and process referral for newly created user
      if (updateData.phoneNumber) {
        const referralResult = await validateAndProcessReferral(
          updateData.phoneNumber,
          user._id,
          deviceId,
        );

        if (referralResult.success) {
          console.log(
            `✅ Referral processed successfully for new user ${user.username}`,
          );
        } else if (referralResult.fraudDetected) {
          console.log(
            `⚠️ Fraud detected during user update/creation for ${user.username}`,
          );
        }
      }
    } else {
      console.log(`✅ Updated existing user: ${user.username}`);

      // Check if this is a new phone number being added or changed
      if (
        updateData.phoneNumber &&
        updateData.phoneNumber !== user.phoneNumber
      ) {
        console.log(`📱 Phone number updated, checking for referral`);

        const referralResult = await validateAndProcessReferral(
          updateData.phoneNumber,
          user._id,
          deviceId,
        );

        if (referralResult.success) {
          console.log(
            `✅ Referral processed successfully for updated user ${user.username}`,
          );
        } else if (referralResult.fraudDetected) {
          console.log(
            `⚠️ Fraud detected during phone number update for ${user.username}`,
          );
        }
      }
    }

    res.json({ success: true, user });
  } catch (err) {
    console.error('Error updating/creating user:', err);

    // Handle MongoDB duplicate key errors
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern)[0];
      return res.status(400).json({
        success: false,
        message: `This ${field} is already registered to another account`,
        error: 'DUPLICATE_KEY',
        field: field,
      });
    }

    res.status(500).json({
      message: 'Error updating or creating user',
      error: err.message,
    });
  }
};
