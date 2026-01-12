//@ts-nocheck
import AppVersion from '@common/models/VersionHistory';
import mongoose from 'mongoose';
import User from '@common/models/User';
import Tournament from '@common/models/Tournament';
import Prize from '@common/models/Prize';
import { DateTime } from 'luxon';

// -----------------------------------------------------------
// 🏆 ENSURE PUBLIC TOURNAMENT EXISTS
// -----------------------------------------------------------
export const ensurePublicTournament = async () => {
  try {
    let publicTournament = await Tournament.findOne({
      type: 'public',
      status: 'active',
    });

    if (!publicTournament) {
      publicTournament = await Tournament.create({
        name: 'Public Tournament',
        type: 'public',
        status: 'active',
        levels: 10,
        grandPrize: 0,
        matchFormat: 'best-of-3',
        stake: 0,
        levelNames: [],
      });
    }

    return publicTournament;
  } catch (error) {
    console.error('❌ Error ensuring public tournament:', error);
    throw error;
  }
};

// -----------------------------------------------------------
// 🎯 ENSURE USER TOURNAMENT PROGRESS
// -----------------------------------------------------------
export const ensureUserTournamentProgress = async (userId) => {
  try {
    const publicTournament = await ensurePublicTournament();
    if (!publicTournament)
      throw new Error('Failed to ensure public tournament exists');

    let user = await User.findById(userId)
      .populate(
        'tournamentProgress.tournamentId',
        'name type levels grandPrize status allowedUsers matchFormat stake levelNames invitationCode',
      )
      .lean();

    if (!user) throw new Error('User not found');

    if (!user.tournamentProgress) user.tournamentProgress = [];

    const validProgress = [];
    const invalidIds = [];

    for (const progress of user.tournamentProgress) {
      if (
        progress.tournamentId &&
        typeof progress.tournamentId === 'object' &&
        '_id' in progress.tournamentId
      ) {
        validProgress.push(progress);
      } else if (progress.tournamentId) {
        invalidIds.push(progress.tournamentId);
      }
    }

    const hasPublicTournament = validProgress.some(
      (progress) =>
        progress.tournamentId._id.toString() ===
        publicTournament._id.toString(),
    );

    let needsUpdate = false;
    const updateOps = {};

    if (invalidIds.length > 0) {
      needsUpdate = true;
      updateOps.$set = { tournamentProgress: validProgress };
    }

    if (!hasPublicTournament) {
      needsUpdate = true;
      const newProgress = {
        tournamentId: publicTournament._id,
        currentLevel: 1,
        levels: [],
        opponentsPlayed: [],
        status: 'active',
        lastUpdated: new Date(),
      };

      if (updateOps.$set) {
        updateOps.$set.tournamentProgress.push(newProgress);
      } else {
        updateOps.$push = { tournamentProgress: newProgress };
      }
    }

    if (needsUpdate) {
      const updatedUser = await User.findByIdAndUpdate(userId, updateOps, {
        new: true,
      }).populate(
        'tournamentProgress.tournamentId',
        'name type levels grandPrize status allowedUsers matchFormat stake levelNames invitationCode',
      );

      return updatedUser;
    }

    return user;
  } catch (error) {
    console.error('❌ Error ensuring user tournament progress:', error);
    throw error;
  }
};

// -----------------------------------------------------------
// 🏅 GET USER TOURNAMENTS
// -----------------------------------------------------------
export const getUserTournaments = (user) => {
  try {
    if (
      !user ||
      !user.tournamentProgress ||
      user.tournamentProgress.length === 0
    ) {
      return [];
    }

    return user.tournamentProgress
      .filter(
        (progress) =>
          progress.tournamentId && typeof progress.tournamentId === 'object',
      )
      .map((progress) => {
        // Extract current scores for the current level
        const currentLevelData = progress.levels?.find(
          (l) => l.level === progress.currentLevel,
        );
        const currentScores =
          currentLevelData && currentLevelData.scores
            ? currentLevelData.scores
            : {};

        return {
          _id: progress.tournamentId._id,
          name: progress.tournamentId.name,
          type: progress.tournamentId.type,
          levels: progress.tournamentId.levels,
          grandPrize: progress.tournamentId.grandPrize,
          status: progress.tournamentId.status,
          matchFormat: progress.tournamentId.matchFormat,
          stake: progress.tournamentId.stake,
          levelNames: progress.tournamentId.levelNames,
          invitationCode: progress.tournamentId.invitationCode,
          userProgress: {
            currentLevel: progress.currentLevel,
            currentScores: currentScores, // ✅ Added currentScores
            levels: progress.levels,
            opponentsPlayed: progress.opponentsPlayed,
            status: progress.status,
            lastUpdated: progress.lastUpdated,
          },
        };
      });
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    return [];
  }
};

// -----------------------------------------------------------
// 🎮 MAIN HANDLER: NEARBY PLAYERS (OPTIMIZED & FIXED)
// -----------------------------------------------------------
export const handleNearbyPlayers = async (
  identifier,
  country = null,
  deviceId = null,
  fcmToken = null,
) => {
  try {
    const roundPoints = (p) =>
      p % 1 < 0.5 ? Math.floor(p) : Math.floor(p) + 1;

    // 1. Identify User & Normalize Phone Number
    let userId = identifier;
    let searchIdentifier = identifier;

    if (typeof searchIdentifier === 'string') {
      if (searchIdentifier.startsWith('+256')) {
        searchIdentifier = '0' + searchIdentifier.slice(4);
      } else if (searchIdentifier.startsWith('256')) {
        searchIdentifier = '0' + searchIdentifier.slice(3);
      }
    }

    const isPhoneNumber = (str) => /^0\d{9}$/.test(str);

    if (isPhoneNumber(searchIdentifier)) {
      const u = await User.findOne({ phoneNumber: searchIdentifier }).select(
        '_id',
      );
      if (!u) throw new Error('User not found');
      userId = u._id.toString();
    }

    // 2. Fire-and-forget device update
    const deviceUpdate = {};
    if (deviceId) deviceUpdate.deviceId = deviceId;
    if (fcmToken) {
      deviceUpdate.fcmToken = fcmToken;
      deviceUpdate.fcmTokenUpdatedAt = new Date();
    }

    if (Object.keys(deviceUpdate).length > 0) {
      User.updateOne({ _id: userId }, { $set: deviceUpdate })
        .exec()
        .catch((e) => console.error('Device update failed', e));
    }

    // 3. Load User Data with Progress
    const userWithTournament = await ensureUserTournamentProgress(userId);

    if (!userWithTournament) {
      throw new Error('Failed to ensure user tournament progress');
    }

    const currentPoints = userWithTournament.points || 0;
    const currentId = userWithTournament._id;
    const currentUsername = userWithTournament.username || '';

    // -----------------------------------------------------------
    // ⚡ OPTIMIZED FETCH WITH ALPHABETICAL TIEBREAKER
    // -----------------------------------------------------------

    // Calculate position: count users with higher points OR (same points AND alphabetically lower username)
    const myRankCount = await User.countDocuments({
      $or: [
        { points: { $gt: currentPoints } },
        {
          points: currentPoints,
          username: { $lt: currentUsername },
          _id: { $ne: currentId },
        },
      ],
    });

    const myPosition = myRankCount + 1;

    // Find player directly above (CLOSEST with higher points OR same points with lower username alphabetically)
    const playerAbove = await User.findOne({
      $or: [
        { points: { $gt: currentPoints } },
        {
          points: currentPoints,
          username: { $lt: currentUsername },
        },
      ],
      _id: { $ne: currentId },
    })
      .sort({ points: 1, username: -1 }) // CHANGED: Sort by points ASC (to get closest), then username DESC
      .select('username points _id')
      .lean();

    // Find player directly below (CLOSEST with lower points OR same points with higher username alphabetically)
    const playerBelow = await User.findOne({
      $or: [
        { points: { $lt: currentPoints } },
        {
          points: currentPoints,
          username: { $gt: currentUsername },
        },
      ],
      _id: { $ne: currentId },
    })
      .sort({ points: -1, username: 1 }) // Sort by points DESC (to get closest), then username ASC
      .select('username points _id')
      .lean();

    // Calculate rank for playerAbove
    let aboveRank = null;
    if (playerAbove) {
      const aboveCount = await User.countDocuments({
        $or: [
          { points: { $gt: playerAbove.points } },
          {
            points: playerAbove.points,
            username: { $lt: playerAbove.username },
            _id: { $ne: playerAbove._id },
          },
        ],
      });
      aboveRank = aboveCount + 1;
    }

    // Calculate rank for playerBelow
    let belowRank = null;
    if (playerBelow) {
      const belowCount = await User.countDocuments({
        $or: [
          { points: { $gt: playerBelow.points } },
          {
            points: playerBelow.points,
            username: { $lt: playerBelow.username },
            _id: { $ne: playerBelow._id },
          },
        ],
      });
      belowRank = belowCount + 1;
    }

    // Build nearby array
    const nearby = [];

    if (playerAbove) {
      nearby.push({
        userId: playerAbove._id,
        username: playerAbove.username,
        points: roundPoints(playerAbove.points),
        position: aboveRank,
        active: false,
      });
    }

    nearby.push({
      userId: userWithTournament._id,
      username: userWithTournament.username,
      points: roundPoints(currentPoints),
      position: myPosition,
      active: true,
    });

    if (playerBelow) {
      nearby.push({
        userId: playerBelow._id,
        username: playerBelow.username,
        points: roundPoints(playerBelow.points),
        position: belowRank,
        active: false,
      });
    }

    // Fetch additional data
    const [latestAppVersion, myBattleDoc, allPrizes] = await Promise.all([
      AppVersion.findOne({ isActive: true }).sort({ createdAt: -1 }),
      Tournament.findOne({ userId: currentId })
        .sort({ createdAt: -1 })
        .select('grandPrize stake _id matchFormat levels type'),
      Prize.find({}),
    ]);

    let myBattle = null;
    if (myBattleDoc) {
      // Process myBattle to include progress
      myBattle = myBattleDoc.toObject();

      const progress = userWithTournament.tournamentProgress?.find(
        (tp) =>
          tp.tournamentId &&
          tp.tournamentId._id.toString() === myBattle._id.toString(),
      );

      if (progress) {
        const currentLevelData = progress.levels?.find(
          (l) => l.level === progress.currentLevel,
        );
        const currentScores =
          currentLevelData && currentLevelData.scores
            ? currentLevelData.scores
            : {};

        myBattle.userProgress = {
          currentLevel: progress.currentLevel,
          currentScores: currentScores, // ✅ Added currentScores
          status: progress.status,
          lastUpdated: progress.lastUpdated,
        };
      }
    }

    // Fire-and-forget rank update
    User.updateOne(
      { _id: userId },
      { $set: { rank: nearby, position: myPosition } },
    )
      .exec()
      .catch((e) => console.error('Rank update failed', e));

    const tournaments = getUserTournaments(userWithTournament);

    // -----------------------------------------------------------
    // 💰 PAYMENTS LOGIC & RESTRICTIONS
    // -----------------------------------------------------------
    const payments = [];

    payments.push({ type: 'BUY', min: 500 });

    // Withdrawal Restrictions
    const gamesPlayed = userWithTournament.gamesPlayed || 0;
    const winRate = userWithTournament.winRate || 0;
    const phoneNumber = userWithTournament.phoneNumber;
    const isBlocked = userWithTournament.isBlocked || false;

    // Conditions to DISALLOW withdrawal:
    // 1. Country is defined but not 'UG' (undefined country is allowed to pass)
    // 2. User is blocked
    // 3. Phone number is exactly '0712345678'
    // 4. Games played is less than 5
    // 5. Win rate is greater than 90%
    const isRestrictedNumber = phoneNumber === '0712345678';
    const hasPlayedEnough = gamesPlayed >= 5;
    const hasRealisticWinRate = winRate <= 85;
    const hasValidCountry = country === 'UG' || !country; // Allow if country is undefined or 'UG'

    const canWithdraw =
      // hasValidCountry &&
      !isBlocked &&
      !isRestrictedNumber &&
      hasPlayedEnough &&
      hasRealisticWinRate;

    if (canWithdraw) {
      payments.push({
        type: 'SELL',
        min: 3000,
        charges: [
          { min: 3000, max: 5000, fee: 500 },
          { min: 5001, max: 25000, fee: 800 },
          { min: 25001, max: 50000, fee: 1000 },
          { min: 50001, max: Infinity, fee: 1500 },
        ],
      });
    }
    // -----------------------------------------------------------
    // ⏰ CALCULATE NEXT BONUS (Sunday 23:59 EAT)
    // -----------------------------------------------------------
    const nairobiZone = 'Africa/Nairobi';
    const now = DateTime.now().setZone(nairobiZone);

    // Set target to this week's Sunday at 23:59:00
    let nextBonusDate = now.set({
      weekday: 7,
      hour: 23,
      minute: 59,
      second: 0,
      millisecond: 0,
    });

    // If we have passed Sunday 23:59, move to next week's Sunday
    if (nextBonusDate < now) {
      nextBonusDate = nextBonusDate.plus({ weeks: 1 });
    }

    // -----------------------------------------------------------
    // 📦 FINAL RESPONSE
    // -----------------------------------------------------------
    const response = {
      _id: userWithTournament._id,
      accountId: userWithTournament.accountId,
      username: userWithTournament.username,
      avatar: userWithTournament.avatar,
      phoneNumber: userWithTournament.phoneNumber,
      points: roundPoints(userWithTournament.points || 0),
      balance: userWithTournament.balance,
      rank: nearby,
      position: myPosition,
      deviceId: userWithTournament.deviceId,
      fcmToken: userWithTournament.fcmToken,
      appVersion: latestAppVersion ? latestAppVersion.version : '1.0.0',
      tournaments,
      myBattle: myBattle || null,
      payments,
      prizes: allPrizes,
      country: userWithTournament.country || '',
      themes: userWithTournament.themes || [],
      nextBonusIn: nextBonusDate.toMillis(),
    };

    return response;
  } catch (err) {
    console.error('❌ handleNearbyPlayers error:', err);
    throw err;
  }
};
