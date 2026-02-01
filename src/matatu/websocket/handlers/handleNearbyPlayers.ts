// @ts-nocheck
import mongoose, { Model } from 'mongoose';
import { DateTime } from 'luxon';
import { validatePhone } from '@matatu/utils/payments';

// Interface for the models we need to function correctly
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  Prize: Model<any>;
  Theme: Model<any>;
  AppVersion?: Model<any>;
}

// -----------------------------------------------------------
// 💾 IN-MEMORY CACHE
// -----------------------------------------------------------
let globalCache = {
  prizes: null,
  appVersion: null,
  publicTournamentId: null,
  themes: null,
  lastUpdated: 0,
};

const CACHE_TTL = 60 * 1000; // 1 minute

async function getCachedGlobalData(
  Tournament: Model<any>,
  Prize: Model<any>,
  Theme: Model<any>,
  AppVersion?: Model<any>
) {
  const now = Date.now();
  
  if (globalCache.lastUpdated && (now - globalCache.lastUpdated < CACHE_TTL)) {
    return globalCache;
  }

  const [prizes, version, publicTourn, themes] = await Promise.all([
    Prize.find({}).lean(),
    AppVersion ? AppVersion.findOne({ isActive: true }).sort({ createdAt: -1 }).lean() : null,
    Tournament.findOne({ type: 'public', status: 'active' }).select('_id').lean(),
    Theme.find({}).lean()
  ]);

  globalCache = {
    prizes,
    appVersion: version,
    publicTournamentId: publicTourn,
    themes,
    lastUpdated: now,
  };

  return globalCache;
}

// -----------------------------------------------------------
// 📅 DAILY BONUS HELPER: CHECK ELIGIBILITY (READ-ONLY)
// -----------------------------------------------------------
const checkDailyBonusAvailability = (user: any, dailyLoginRewards: any[]) => {
  if (!dailyLoginRewards || dailyLoginRewards.length === 0) return null;

  const nairobiZone = 'Africa/Nairobi';
  const now = DateTime.now().setZone(nairobiZone);
  
  // Get last claimed date in Nairobi time, or default to epoch if never claimed
  const lastClaimed = user.dailyLoginBonus?.lastClaimedAt 
    ? DateTime.fromJSDate(new Date(user.dailyLoginBonus.lastClaimedAt)).setZone(nairobiZone)
    : DateTime.fromMillis(0).setZone(nairobiZone);

  const todayStart = now.startOf('day');
  const lastClaimedStart = lastClaimed.startOf('day');

  // Calculate difference in days
  const diffDays = todayStart.diff(lastClaimedStart, 'days').days;

  // 1. If diff is 0, already claimed today
  if (diffDays === 0) {
    const currentStreak = user.dailyLoginBonus?.streak || 1;
    return { 
      available: false, 
      message: 'Already claimed today',
      day: currentStreak,
      nextDay: currentStreak < dailyLoginRewards.length ? currentStreak + 1 : 1
    };
  }

  // 2. Determine POTENTIAL streak (for display)
  let potentialStreak = user.dailyLoginBonus?.streak || 0;
  let isReset = false;
  
  if (diffDays === 1) {
    // Consecutive day: Increment
    potentialStreak += 1;
  } else {
    // Missed a day (diff > 1) or First time: Reset to Day 1
    potentialStreak = 1;
    isReset = true;
  }

  // Cycle logic (1-7 then reset)
  const cycleLength = dailyLoginRewards.length;
  if (potentialStreak > cycleLength) {
    potentialStreak = 1;
    isReset = true; // Technically a cycle reset
  }

  const rewardConfig = dailyLoginRewards.find(r => r.day === potentialStreak);

  if (!rewardConfig) {
    return { available: false, error: 'Config missing' };
  }

  // Return info so logic knows what to claim
  return {
    available: true,
    day: potentialStreak,
    isReset,
    reward: {
      coins: rewardConfig.coins,
      points: rewardConfig.points
    },
    nextDay: potentialStreak < cycleLength ? potentialStreak + 1 : 1
  };
};

// -----------------------------------------------------------
// 💰 DAILY BONUS ACTION: CLAIM (WRITE)
// -----------------------------------------------------------
// Call this function from your API Route if manual claim is needed
export const claimDailyBonus = async (userId: string, User: Model<any>, Prize: Model<any>) => {
  const user = await User.findById(userId);
  if (!user) throw new Error('User not found');

  const prizes = await Prize.find({}).lean();
  const dailyLoginRewards = prizes?.[0]?.dailyLoginRewards || [];

  // Check eligibility again
  const status = checkDailyBonusAvailability(user, dailyLoginRewards);

  if (!status || !status.available) {
    throw new Error(status?.message || 'Bonus not available');
  }

  const updateOps: any = {
    $set: {
      'dailyLoginBonus.streak': status.day,
      'dailyLoginBonus.lastClaimedAt': new Date(), // Now UTC
    },
    $inc: {}
  };

  if (status.reward.coins > 0) updateOps.$inc.balance = status.reward.coins;
  if (status.reward.points > 0) updateOps.$inc.points = status.reward.points;

  const updatedUser = await User.findByIdAndUpdate(userId, updateOps, { new: true });

  return {
    success: true,
    day: status.day,
    reward: status.reward,
    newBalance: updatedUser.balance,
    newPoints: updatedUser.points
  };
};

// -----------------------------------------------------------
// 🏆 ENSURE PUBLIC TOURNAMENT EXISTS
// -----------------------------------------------------------
export const ensurePublicTournament = async (Tournament: Model<any>) => {
  if (globalCache.publicTournamentId) return globalCache.publicTournamentId;
  try {
    let publicTournament = await Tournament.findOne({ type: 'public', status: 'active' });
    if (!publicTournament) {
      publicTournament = await Tournament.create({
        name: 'Public Tournament', type: 'public', status: 'active',
        levels: 10, grandPrize: 0, matchFormat: 'best-of-3', stake: 0, levelNames: [],
      });
    }
    globalCache.publicTournamentId = publicTournament;
    return publicTournament;
  } catch (error) {
    console.error('❌ Error ensuring public tournament:', error);
    throw error;
  }
};

// -----------------------------------------------------------
// 🎯 ENSURE USER TOURNAMENT PROGRESS
// -----------------------------------------------------------
export const ensureUserTournamentProgress = async (
  userId: string,
  User: Model<any>,
  Tournament: Model<any>
) => {
  try {
    const publicTournament = await ensurePublicTournament(Tournament);
    if (!publicTournament) throw new Error('Failed to ensure public tournament exists');

    let user = await User.findById(userId)
      .populate('tournamentProgress.tournamentId', 'name type levels grandPrize status allowedUsers matchFormat stake levelNames invitationCode')
      .lean();

    if (!user) throw new Error('User not found');
    if (!user.tournamentProgress) user.tournamentProgress = [];

    const publicTournIdStr = publicTournament._id.toString();
    let hasPublicTournament = false;
    const validProgress = [];
    let needsCleanup = false;

    for (const progress of user.tournamentProgress) {
      if (progress.tournamentId && typeof progress.tournamentId === 'object' && '_id' in progress.tournamentId) {
        validProgress.push(progress);
        if (progress.tournamentId._id.toString() === publicTournIdStr) {
          hasPublicTournament = true;
        }
      } else {
        needsCleanup = true;
      }
    }

    let needsUpdate = false;
    const updateOps: any = {};

    if (needsCleanup) {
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
      if (updateOps.$set) updateOps.$set.tournamentProgress.push(newProgress);
      else updateOps.$push = { tournamentProgress: newProgress };
    }

    if (needsUpdate) {
      const updatedUser = await User.findByIdAndUpdate(userId, updateOps, { new: true })
        .populate('tournamentProgress.tournamentId', 'name type levels grandPrize status allowedUsers matchFormat stake levelNames invitationCode')
        .lean();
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
export const getUserTournaments = (user: any) => {
  try {
    if (!user?.tournamentProgress?.length) return [];
    return user.tournamentProgress
      .filter((progress: any) => progress.tournamentId && typeof progress.tournamentId === 'object')
      .map((progress: any) => {
        const currentLevelData = progress.levels?.find((l: any) => l.level === progress.currentLevel);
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
            currentScores: currentLevelData?.scores || {},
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
// 🎮 MAIN HANDLER: NEARBY PLAYERS (OPTIMIZED + AUTO CLAIM)
// -----------------------------------------------------------
export const handleNearbyPlayers = async (
  identifier: string,
  deviceId: string | null = null,
  models: GameModels 
) => {
  const { User, Tournament, Prize, AppVersion, Theme } = models;

  try {
    const roundPoints = (p: number) => (p % 1 < 0.5 ? Math.floor(p) : Math.floor(p) + 1);

    // 1. Identify User
    let userId = identifier;
    let searchIdentifier = identifier;

    if (typeof searchIdentifier === 'string') {
      if (searchIdentifier.startsWith('+256')) searchIdentifier = '0' + searchIdentifier.slice(4);
      else if (searchIdentifier.startsWith('256')) searchIdentifier = '0' + searchIdentifier.slice(3);
    }
    const isPhoneNumber = (str: string) => /^0\d{9}$/.test(str);
    if (isPhoneNumber(searchIdentifier)) {
      const u = await User.findOne({ phoneNumber: searchIdentifier }).select('_id').lean();
      if (!u) throw new Error('User not found');
      userId = u._id.toString();
    }

    // 2. Fire-and-forget device update
    const deviceUpdate: any = {};
    if (deviceId) deviceUpdate.deviceId = deviceId;

    if (Object.keys(deviceUpdate).length > 0) {
      User.updateOne({ _id: userId }, { $set: deviceUpdate }).exec().catch(() => {});
    }

    // 3. Load User (Critical Path)
    // Note: We are getting a Mongoose object here but treated as POJO due to .lean() in ensureUserTournamentProgress if it returns updated user.
    // However ensureUserTournamentProgress returns different types based on logic.
    // Let's assume userWithTournament is a plain object or a document we can modify.
    let userWithTournament = await ensureUserTournamentProgress(userId, User, Tournament);
    if (!userWithTournament) throw new Error('User not found');

    // 3.1 Validate Name
    if (!userWithTournament.names && userWithTournament.phoneNumber) {
      try {
        let msisdn = userWithTournament.phoneNumber;
        if (msisdn.startsWith('0')) msisdn = '+256' + msisdn.slice(1);
        else if (msisdn.startsWith('256')) msisdn = '+' + msisdn;
        const validationRes = await validatePhone(msisdn);
        if (validationRes.success && validationRes.customer_name) {
          await User.updateOne({ _id: userId }, { $set: { names: validationRes.customer_name } });
          userWithTournament.names = validationRes.customer_name;
        }
      } catch (valErr) { console.error('⚠️ Name validation skipped:', valErr); }
    }

    // 4. Global Data
    const globalData = await getCachedGlobalData(Tournament, Prize, Theme, AppVersion);
    const { prizes: allPrizes, appVersion: latestAppVersion, themes: allThemes } = globalData;
    const dailyLoginRewards = allPrizes?.[0]?.dailyLoginRewards || [];

    // -----------------------------------------------------------
    // 🎁 AUTO-CLAIM DAILY BONUS
    // -----------------------------------------------------------
    // Check eligibility
    const bonusStatus = checkDailyBonusAvailability(userWithTournament, dailyLoginRewards);
    let dailyBonusResponse = null;

    if (bonusStatus && bonusStatus.available) {
      // ✅ CLAIM IT NOW
      const updateOps: any = {
        $set: {
          'dailyLoginBonus.streak': bonusStatus.day,
          'dailyLoginBonus.lastClaimedAt': new Date(),
        },
        $inc: {}
      };

      if (bonusStatus.reward.coins > 0) updateOps.$inc.balance = bonusStatus.reward.coins;
      if (bonusStatus.reward.points > 0) updateOps.$inc.points = bonusStatus.reward.points;

      // Persist to DB
      await User.updateOne({ _id: userId }, updateOps);

      // Update Local Object (so UI shows updated balance immediately)
      if (bonusStatus.reward.coins > 0) {
        userWithTournament.balance = (userWithTournament.balance || 0) + bonusStatus.reward.coins;
      }
      if (bonusStatus.reward.points > 0) {
        userWithTournament.points = (userWithTournament.points || 0) + bonusStatus.reward.points;
      }

      dailyBonusResponse = {
        available: false, // It's no longer available because we just claimed it
        claimedNow: true, // Flag for UI to show "You collected X"
        day: bonusStatus.day,
        reward: bonusStatus.reward,
        nextDay: bonusStatus.nextDay,
        message: "Daily bonus auto-claimed!"
      };
    } else {
      // Not available (already claimed or config error)
      dailyBonusResponse = {
        available: false,
        claimedNow: false,
        day: bonusStatus?.day || (userWithTournament.dailyLoginBonus?.streak || 1),
        reward: null,
        message: bonusStatus?.message || "Already claimed"
      };
    }

    // 5. Generate Lists
    const userTournaments = getUserTournaments(userWithTournament);
    const currentPoints = userWithTournament.points || 0;
    const currentId = userWithTournament._id;
    const currentUsername = userWithTournament.username || '';

    // 6. Optimized Parallel Fetching
    const [myRankCount, playerAbove, playerBelow, myBattleDoc] = await Promise.all([
      User.countDocuments({
        $or: [
          { points: { $gt: currentPoints } },
          { points: currentPoints, username: { $lt: currentUsername }, _id: { $ne: currentId } },
        ],
      }),
      User.findOne({
        $or: [
          { points: { $gt: currentPoints } },
          { points: currentPoints, username: { $lt: currentUsername } },
        ],
        _id: { $ne: currentId },
      }).sort({ points: 1, username: -1 }).select('username points _id').lean(),
      User.findOne({
        $or: [
          { points: { $lt: currentPoints } },
          { points: currentPoints, username: { $gt: currentUsername } },
        ],
        _id: { $ne: currentId },
      }).sort({ points: -1, username: 1 }).select('username points _id').lean(),
      Tournament.findOne({ userId: currentId }).sort({ createdAt: -1 }).select('grandPrize stake _id matchFormat levels type').lean(),
    ]);

    // 7. Themes
    const userOwnedIds = userWithTournament.ownedThemeIds || ['default'];
    const userActiveId = userWithTournament.activeThemeId || 'default';
    const formattedThemes = (allThemes || []).map((t: any) => ({
      id: t.id,
      name: t.name,
      price: t.price,
      purchased: userOwnedIds.includes(t.id),
      active: userActiveId === t.id
    }));

    // 8. Ranks
    const myPosition = myRankCount + 1;
    const nearby = [];
    if (playerAbove) nearby.push({ userId: playerAbove._id, username: playerAbove.username, points: roundPoints(playerAbove.points), position: playerAbove ? myPosition - 1 : null, active: false });
    nearby.push({ userId: userWithTournament._id, username: userWithTournament.username, points: roundPoints(currentPoints), position: myPosition, active: true });
    if (playerBelow) nearby.push({ userId: playerBelow._id, username: playerBelow.username, points: roundPoints(playerBelow.points), position: playerBelow ? myPosition + 1 : null, active: false });

    // 9. Battle
    let myBattle = null;
    if (myBattleDoc) {
      myBattle = myBattleDoc;
      const progress = userWithTournament.tournamentProgress?.find((tp: any) => tp.tournamentId && tp.tournamentId._id.toString() === myBattle._id.toString());
      if (progress) {
        myBattle.userProgress = { currentLevel: progress.currentLevel, status: progress.status, lastUpdated: progress.lastUpdated };
      }
    }

    User.updateOne({ _id: userId }, { $set: { rank: nearby, position: myPosition } }).exec().catch(() => {});

    // 10. Payments
    const payments = [];
    payments.push({ type: 'BUY', min: 500 });
    const canWithdraw = !userWithTournament.isBlocked && userWithTournament.phoneNumber !== '0712345678' && (userWithTournament.gamesPlayed || 0) >= 5 && (userWithTournament.winRate || 0) <= 85;
    if (canWithdraw) {
      payments.push({
        type: 'SELL', min: 3000,
        charges: [
          { min: 3000, max: 5000, fee: 500 },
          { min: 5001, max: 25000, fee: 800 },
          { min: 25001, max: 50000, fee: 1000 },
          { min: 50001, max: Infinity, fee: 1500 },
        ],
      });
    }

    const nairobiZone = 'Africa/Nairobi';
    const now = DateTime.now().setZone(nairobiZone);
    let nextBonusDate = now.set({ weekday: 7, hour: 23, minute: 59, second: 0, millisecond: 0 });
    if (nextBonusDate < now) nextBonusDate = nextBonusDate.plus({ weeks: 1 });

    return {
      _id: userWithTournament._id,
      accountId: userWithTournament.accountId,
      username: userWithTournament.username,
      names: userWithTournament.customer_name || '',
      avatar: userWithTournament.avatar,
      phoneNumber: userWithTournament.phoneNumber,
      points: roundPoints(userWithTournament.points || 0),
      balance: userWithTournament.balance,
      rank: nearby,
      position: myPosition,
      deviceId: userWithTournament.deviceId,
      appVersion: latestAppVersion ? latestAppVersion.version : '1.0.0',
      tournaments: userTournaments,
      myBattle: myBattle || null,
      payments,
      prizes: allPrizes,
      themes: formattedThemes,
      nextBonusIn: nextBonusDate.toMillis(),
      // ✅ REAL AUTO-CLAIM DATA
      dailyLoginBonus: dailyBonusResponse
    };
  } catch (err) {
    console.error('❌ handleNearbyPlayers error:', err);
    throw err;
  }
};