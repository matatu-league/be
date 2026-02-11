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

  // FIXED: Removed .select('_id') from Tournament query so we cache the FULL object, not just the ID.
  const [prizes, version, publicTourn, themes] = await Promise.all([
    Prize.find({}).lean(),
    AppVersion ? AppVersion.findOne({ isActive: true }).sort({ createdAt: -1 }).lean() : null,
    Tournament.findOne({ name: 'Global Championship', type: 'public', status: 'active' }).lean(),
    Theme.find({}).lean()
  ]);

  globalCache = {
    prizes,
    appVersion: version,
    publicTournamentId: publicTourn, // Now contains full data
    themes,
    lastUpdated: now,
  };

  return globalCache;
}


// -----------------------------------------------------------
// 🏆 ENSURE PUBLIC TOURNAMENT EXISTS
// -----------------------------------------------------------
export const ensurePublicTournament = async (Tournament: Model<any>) => {
  if (globalCache.publicTournamentId) return globalCache.publicTournamentId;
  try {
    // FIXED: Prioritize finding "Global Championship" specifically
    let publicTournament = await Tournament.findOne({ name: 'Global Championship', type: 'public', status: 'active' });
    
    // Fallback: Look for ANY public active tournament if specific one not found
    if (!publicTournament) {
        publicTournament = await Tournament.findOne({ type: 'public', status: 'active' });
    }

    if (!publicTournament) {
      // ✅ CREATE WITH CORRECT NAME
      publicTournament = await Tournament.create({
        name: 'Global Championship', 
        type: 'public', 
        status: 'active',
        levels: 10, 
        grandPrize: 0, 
        matchFormat: 'best-of-3', 
        stake: 0, 
        levelNames: [],
      });
    } else if (publicTournament.name !== 'Global Championship') {
      // ✅ SELF-HEALING: Rename if exists but wrong name
      console.log(`[Backend] Renaming tournament from "${publicTournament.name}" to "Global Championship"`);
      publicTournament.name = 'Global Championship';
      await publicTournament.save();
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

    // Fetch user with populated tournament data to check existence
    let user = await User.findById(userId)
      .populate('tournamentProgress.tournamentId') 
      .lean();

    if (!user) throw new Error('User not found');
    if (!user.tournamentProgress) user.tournamentProgress = [];

    const publicTournIdStr = publicTournament._id.toString();
    let hasPublicTournament = false;
    
    // We maintain two lists: 
    // 1. Logic check (using populated data)
    // 2. Database Save (using IDs only)
    const validProgressForSave = [];
    let needsCleanup = false;

    for (const progress of user.tournamentProgress) {
      // Check if tournamentId is a valid populated object
      if (progress.tournamentId && typeof progress.tournamentId === 'object' && '_id' in progress.tournamentId) {
        
        // CRITICAL FIX: When saving back to DB, we must use the ID, not the full object.
        // Mongoose $set can fail if we pass the populated document back into the Ref field.
        const cleanProgressEntry = {
          ...progress,
          tournamentId: progress.tournamentId._id // Extract ID
        };
        validProgressForSave.push(cleanProgressEntry);

        if (progress.tournamentId._id.toString() === publicTournIdStr) {
          hasPublicTournament = true;
        }
      } else {
        // If tournamentId is null (deleted tournament) or malformed, we skip adding it to save list
        needsCleanup = true;
      }
    }

    let needsUpdate = false;
    const updateOps: any = {};

    if (needsCleanup) {
      needsUpdate = true;
      // Use the depopulated list for the update
      updateOps.$set = { tournamentProgress: validProgressForSave };
    }

    if (!hasPublicTournament) {
      needsUpdate = true;
      const newProgress = {
        tournamentId: publicTournament._id, // This is an ObjectId, which is safe
        currentLevel: 1,
        levels: [],
        opponentsPlayed: [],
        status: 'active',
        lastUpdated: new Date(),
      };
      
      // If we are already setting the array (due to cleanup), push to that local array
      if (updateOps.$set) {
        updateOps.$set.tournamentProgress.push(newProgress);
      } else {
        // Otherwise use atomic push
        updateOps.$push = { tournamentProgress: newProgress };
      }
    }

    if (needsUpdate) {
      // Perform the update and re-populate for the return value
      const updatedUser = await User.findByIdAndUpdate(userId, updateOps, { new: true })
        .populate('tournamentProgress.tournamentId') 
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
        
        // Spread the ENTIRE tournament object to ensure no fields are lost
        return {
          ...progress.tournamentId, 
          
          userProgress: {
            currentLevel: progress.currentLevel,
            currentScores: currentLevelData?.scores || {},
            levels: progress.levels, // User's progress levels (scores etc)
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
    const canWithdraw = !userWithTournament.isBlocked && userWithTournament.phoneNumber !== '0712345678' && (userWithTournament.gamesPlayed || 0) >= 3;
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
    };
  } catch (err) {
    console.error('❌ handleNearbyPlayers error:', err);
    throw err;
  }
};
