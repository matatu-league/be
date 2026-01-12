// @ts-nocheck
import mongoose, { Model } from 'mongoose';
import { DateTime } from 'luxon';

// Interface for the models we need to function correctly
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  Prize: Model<any>;
  AppVersion?: Model<any>;
}

// -----------------------------------------------------------
// 💾 IN-MEMORY CACHE
// -----------------------------------------------------------
// Cache static data (Prizes, App Version, Public Tournament ID) to reduce DB load
// TTL: 60 seconds
let globalCache = {
  prizes: null,
  appVersion: null,
  publicTournamentId: null,
  lastUpdated: 0,
};

const CACHE_TTL = 60 * 1000; // 1 minute

async function getCachedGlobalData(Tournament: Model<any>, Prize: Model<any>, AppVersion?: Model<any>) {
  const now = Date.now();
  
  // If cache is fresh, return it
  if (globalCache.lastUpdated && (now - globalCache.lastUpdated < CACHE_TTL)) {
    return globalCache;
  }

  // Otherwise, fetch in parallel
  const [prizes, version, publicTourn] = await Promise.all([
    Prize.find({}).lean(),
    AppVersion ? AppVersion.findOne({ isActive: true }).sort({ createdAt: -1 }).lean() : null,
    Tournament.findOne({ type: 'public', status: 'active' }).select('_id').lean()
  ]);

  // Update cache
  globalCache = {
    prizes,
    appVersion: version,
    publicTournamentId: publicTourn, // Store the whole doc or just ID if needed later
    lastUpdated: now,
  };

  return globalCache;
}

// -----------------------------------------------------------
// 🏆 ENSURE PUBLIC TOURNAMENT EXISTS
// -----------------------------------------------------------
export const ensurePublicTournament = async (Tournament: Model<any>) => {
  // Try to use cached version first
  if (globalCache.publicTournamentId) return globalCache.publicTournamentId;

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

    // Update cache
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

    const publicTournIdStr = publicTournament._id.toString();
    
    // Check if valid progress exists without iterating repeatedly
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
        needsCleanup = true; // Found an invalid ID or null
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
export const getUserTournaments = (user: any) => {
  try {
    if (!user?.tournamentProgress?.length) return [];

    return user.tournamentProgress
      .filter((progress: any) => progress.tournamentId && typeof progress.tournamentId === 'object')
      .map((progress: any) => {
        const currentLevelData = progress.levels?.find((l: any) => l.level === progress.currentLevel);
        const currentScores = currentLevelData?.scores || {};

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
            currentScores: currentScores,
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
// 🎮 MAIN HANDLER: NEARBY PLAYERS (OPTIMIZED)
// -----------------------------------------------------------
export const handleNearbyPlayers = async (
  identifier: string,
  country: string | null = null,
  deviceId: string | null = null,
  fcmToken: string | null = null,
  models: GameModels 
) => {
  const { User, Tournament, Prize, AppVersion } = models;

  try {
    const roundPoints = (p: number) => (p % 1 < 0.5 ? Math.floor(p) : Math.floor(p) + 1);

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

    const isPhoneNumber = (str: string) => /^0\d{9}$/.test(str);

    if (isPhoneNumber(searchIdentifier)) {
      const u = await User.findOne({ phoneNumber: searchIdentifier }).select('_id').lean();
      if (!u) throw new Error('User not found');
      userId = u._id.toString();
    }

    // 2. Fire-and-forget device update (Don't await)
    const deviceUpdate: any = {};
    if (deviceId) deviceUpdate.deviceId = deviceId;
    if (fcmToken) {
      deviceUpdate.fcmToken = fcmToken;
      deviceUpdate.fcmTokenUpdatedAt = new Date();
    }
    if (Object.keys(deviceUpdate).length > 0) {
      User.updateOne({ _id: userId }, { $set: deviceUpdate }).exec().catch(() => {});
    }

    // 3. Load User Data (Critical Path)
    const userWithTournament = await ensureUserTournamentProgress(userId, User, Tournament);
    if (!userWithTournament) throw new Error('Failed to ensure user tournament progress');

    const currentPoints = userWithTournament.points || 0;
    const currentId = userWithTournament._id;
    const currentUsername = userWithTournament.username || '';

    // -----------------------------------------------------------
    // ⚡ OPTIMIZED PARALLEL FETCHING
    // -----------------------------------------------------------

    // Prepare Queries
    
    // A. Count ranks (Standard DB count)
    const rankQuery = User.countDocuments({
      $or: [
        { points: { $gt: currentPoints } },
        { points: currentPoints, username: { $lt: currentUsername }, _id: { $ne: currentId } },
      ],
    });

    // B. Find Player Above (Limit 1, Lean)
    const aboveQuery = User.findOne({
      $or: [
        { points: { $gt: currentPoints } },
        { points: currentPoints, username: { $lt: currentUsername } },
      ],
      _id: { $ne: currentId },
    })
    .sort({ points: 1, username: -1 })
    .select('username points _id')
    .lean();

    // C. Find Player Below (Limit 1, Lean)
    const belowQuery = User.findOne({
      $or: [
        { points: { $lt: currentPoints } },
        { points: currentPoints, username: { $gt: currentUsername } },
      ],
      _id: { $ne: currentId },
    })
    .sort({ points: -1, username: 1 })
    .select('username points _id')
    .lean();

    // D. My Private Battle
    const battleQuery = Tournament.findOne({ userId: currentId })
      .sort({ createdAt: -1 })
      .select('grandPrize stake _id matchFormat levels type')
      .lean();

    // E. Global Cache (Prizes, Version)
    const cachePromise = getCachedGlobalData(Tournament, Prize, AppVersion);

    // 🔥 EXECUTE ALL IN PARALLEL
    const [
      myRankCount,
      playerAbove,
      playerBelow,
      myBattleDoc,
      { prizes: allPrizes, appVersion: latestAppVersion }
    ] = await Promise.all([
      rankQuery,
      aboveQuery,
      belowQuery,
      battleQuery,
      cachePromise
    ]);

    // -----------------------------------------------------------
    // 🧮 CALCULATE RANKS (Math instead of DB queries)
    // -----------------------------------------------------------
    const myPosition = myRankCount + 1;
    
    // Since the list is sorted, Neighbor Ranks are just +/- 1 
    // (This saves 2 heavy DB count queries per request)
    const aboveRank = playerAbove ? myPosition - 1 : null;
    const belowRank = playerBelow ? myPosition + 1 : null;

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

    // Process My Battle
    let myBattle = null;
    if (myBattleDoc) {
      myBattle = myBattleDoc;
      // Note: userWithTournament is a mongoose doc, convert progress to object if needed, 
      // but finding in array is fast
      const progress = userWithTournament.tournamentProgress?.find(
        (tp: any) => tp.tournamentId && tp.tournamentId._id.toString() === myBattle._id.toString(),
      );

      if (progress) {
        const currentLevelData = progress.levels?.find((l: any) => l.level === progress.currentLevel);
        const currentScores = currentLevelData?.scores || {};
        myBattle.userProgress = {
          currentLevel: progress.currentLevel,
          currentScores: currentScores,
          status: progress.status,
          lastUpdated: progress.lastUpdated,
        };
      }
    }

    // Fire-and-forget rank update
    User.updateOne({ _id: userId }, { $set: { rank: nearby, position: myPosition } }).exec().catch(() => {});

    const tournaments = getUserTournaments(userWithTournament);

    // -----------------------------------------------------------
    // 💰 PAYMENTS & BONUS (Fast Sync Logic)
    // -----------------------------------------------------------
    const payments = [];
    payments.push({ type: 'BUY', min: 500 });

    const gamesPlayed = userWithTournament.gamesPlayed || 0;
    const winRate = userWithTournament.winRate || 0;
    const phoneNumber = userWithTournament.phoneNumber;
    const isBlocked = userWithTournament.isBlocked || false;
    const isRestrictedNumber = phoneNumber === '0712345678';
    const hasPlayedEnough = gamesPlayed >= 5;
    const hasRealisticWinRate = winRate <= 85;

    const canWithdraw = !isBlocked && !isRestrictedNumber && hasPlayedEnough && hasRealisticWinRate;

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

    const nairobiZone = 'Africa/Nairobi';
    const now = DateTime.now().setZone(nairobiZone);
    let nextBonusDate = now.set({ weekday: 7, hour: 23, minute: 59, second: 0, millisecond: 0 });
    if (nextBonusDate < now) {
      nextBonusDate = nextBonusDate.plus({ weeks: 1 });
    }

    return {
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
  } catch (err) {
    console.error('❌ handleNearbyPlayers error:', err);
    throw err;
  }
};