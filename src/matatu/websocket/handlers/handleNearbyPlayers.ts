// @ts-nocheck
import mongoose, { Model } from 'mongoose';
import { DateTime } from 'luxon';
import { validatePhone } from '../../../matatu/utils/payments';

// -----------------------------------------------------------
// 📚 DATA SCOPE ENUM
// -----------------------------------------------------------
export enum DataScope {
  DEFAULT = 'default',           // Returns full object
  TOURNAMENT = 'tournament',     // Returns tournaments, myBattle, payments + Base (balance, points, rank, position)
  BALANCE = 'balance',           // Returns payments + Base
  THEME = 'theme'                // Returns themes + Base
}

// Interface for the models we need to function correctly
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  Prize: Model<any>;
  Theme: Model<any>;
}

// -----------------------------------------------------------
// 💾 IN-MEMORY CACHE
// -----------------------------------------------------------
let globalCache = {
  prizes: null,
  publicTournamentId: null,
  themes: null,
  lastUpdated: 0,
};

const CACHE_TTL = 60 * 1000; // 1 minute
const SEASON_TYPE = 'BI_WEEKLY'; // Added season type (BI_WEEKLY or WEEKLY)

async function getCachedGlobalData(
  Tournament: Model<any>,
  Prize: Model<any>,
  Theme: Model<any>
) {
  const now = Date.now();
  
  if (globalCache.lastUpdated && (now - globalCache.lastUpdated < CACHE_TTL)) {
    return globalCache;
  }

  const [prizes, publicTourn, themes] = await Promise.all([
    Prize.find({}).lean(),
    Tournament.findOne({ name: 'Global Championship', type: 'public', status: 'active' }).lean(),
    Theme.find({}).lean()
  ]);

  globalCache = {
    prizes,
    publicTournamentId: publicTourn,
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
    let publicTournament = await Tournament.findOne({ name: 'Global Championship', type: 'public', status: 'active' });
    
    if (!publicTournament) {
        publicTournament = await Tournament.findOne({ type: 'public', status: 'active' });
    }

    if (!publicTournament) {
      // Setup Initial 7 Level Array with Time Config
      publicTournament = await Tournament.create({
        name: 'Global Championship', 
        type: 'public', 
        status: 'active',
        levels: [
          { name: 'qualifier 1', coins: 0, points: 0 },
          { name: 'round of 64', coins: 0, points: 0 },
          { name: 'Round of 32', coins: 0, points: 0 },
          { name: 'Round of 16', coins: 0, points: 0 },
          { name: 'Quarter Finals', coins: 0, points: 0 },
          { name: 'Semi Finals', coins: 0, points: 0 },
          { name: 'Finals', coins: 5000, points: 10 }
        ],
        amount: 5000, // Populates grandPrize virtual under the hood
        matchFormat: 3,
        activeTime: { start: '09:00', end: '23:59' },
        launchDate: new Date('2026-06-11T12:00:00.000Z')
      });
    } else {
      let needsSave = false;
      
      if (publicTournament.name !== 'Global Championship') {
        publicTournament.name = 'Global Championship';
        needsSave = true;
      }
      
      // Ensure exactly 7 levels are persisted
      if (!publicTournament.levels || publicTournament.levels.length !== 7) {
        publicTournament.levels = [
          { name: 'qualifier 1', coins: 0, points: 0 },
          { name: 'round of 64', coins: 0, points: 0 },
          { name: 'Round of 32', coins: 0, points: 0 },
          { name: 'Round of 16', coins: 0, points: 0 },
          { name: 'Quarter Finals', coins: 0, points: 0 },
          { name: 'Semi Finals', coins: 0, points: 0 },
          { name: 'Finals', coins: publicTournament.grandPrize?.value || 5000, points: publicTournament.grandPrize?.points || 10 }
        ];
        needsSave = true;
      }

      // Ensure active hours
      if (!publicTournament.activeTime || !publicTournament.activeTime.start) {
         publicTournament.activeTime = { start: '09:00', end: '23:59' };
         needsSave = true;
      }

      // Ensure launch date
      if (!publicTournament.launchDate) {
         publicTournament.launchDate = new Date('2026-06-11T12:00:00.000Z');
         needsSave = true;
      }

      if (needsSave) {
        await publicTournament.save();
      }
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
      .populate('tournamentProgress.tournamentId') 
      .lean();

    if (!user) throw new Error('User not found');
    if (!user.tournamentProgress) user.tournamentProgress = [];

    const publicTournIdStr = publicTournament._id.toString();
    let hasPublicTournament = false;
    
    const validProgressForSave = [];
    let needsCleanup = false;

    for (const progress of user.tournamentProgress) {
      if (progress.tournamentId && typeof progress.tournamentId === 'object' && '_id' in progress.tournamentId) {
        const cleanProgressEntry = {
          ...progress,
          tournamentId: progress.tournamentId._id 
        };
        validProgressForSave.push(cleanProgressEntry);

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
      updateOps.$set = { tournamentProgress: validProgressForSave };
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
        return {
          ...progress.tournamentId, 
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
// 🎮 MAIN HANDLER: NEARBY PLAYERS (OPTIMIZED + PARTIAL DATA)
// -----------------------------------------------------------
export const handleNearbyPlayers = async (
  identifier: string,
  deviceId: string | null = null,
  models: GameModels,
  scope: DataScope = DataScope.DEFAULT
) => {
  const { User, Tournament, Prize, Theme } = models;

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

    // 3.1 Validate Name (Only if missing)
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

    // ---------------------------------------------------------
    // 🎁 AUTO-CLAIM BONUS LOGIC
    // ---------------------------------------------------------
    if (userWithTournament.activeBonus && userWithTournament.activeBonus.status === 'pending') {
      const now = new Date();
      const expiresAt = new Date(userWithTournament.activeBonus.expiresAt);

      if (now < expiresAt) {
        // Claim the bonus
        const bonusAmount = userWithTournament.activeBonus.amount || 0;
        
        await User.findByIdAndUpdate(userId, {
          $inc: { balance: bonusAmount },
          $set: { 
            'activeBonus.status': 'claimed',
            'activeBonus.claimedAt': now
          }
        });

        // Update local object to reflect changes immediately in response
        userWithTournament.balance = (userWithTournament.balance || 0) + bonusAmount;
        userWithTournament.activeBonus.status = 'claimed';
        userWithTournament.activeBonus.claimedAt = now;
      } else {
        // Expire the bonus
        await User.findByIdAndUpdate(userId, {
          $set: { 'activeBonus.status': 'expired' }
        });
        
        userWithTournament.activeBonus.status = 'expired';
      }
    }
    // ---------------------------------------------------------

    // 4. Global Data
    const globalData = await getCachedGlobalData(Tournament, Prize, Theme);
    const { prizes: allPrizes, themes: allThemes } = globalData;

    // ---------------------------------------------------------
    // 🧱 DATA CONSTRUCTION HELPERS
    // ---------------------------------------------------------
    
    // Helper: Payments (Optimized for bandwidth)
    const getPayments = (forceInclude: boolean = false) => {
      const gamesPlayed = userWithTournament.gamesPlayed || 0;
      
      if (!forceInclude && (gamesPlayed < 3 || gamesPlayed > 5)) {
        return undefined; // Do not send anything
      }

      // We check if winRate is explicitly on the user object, or nested in stats.
      const winRate = userWithTournament.winRate ?? userWithTournament.stats?.winRate ?? 0;

      const canWithdraw = !userWithTournament.isBlocked && 
                          userWithTournament.phoneNumber !== '0712345678' && 
                          gamesPlayed >= 3 &&
                          winRate <= 60; // Disabled if winRate > 60

      if (!forceInclude && !canWithdraw) return undefined;

      const payments = [];
      payments.push({ type: 'BUY COINS', min: 500 });
      
      if (canWithdraw) {
        payments.push({
          type: 'SELL COINS', min: 5000,
          charges: [
            { min: 3000, max: 25000, fee: 800 },
            { min: 25001, max: 50000, fee: 1000 },
            { min: 50001, max: Infinity, fee: 1500 },
          ],
        });
      }
      return payments;
    };

    // Helper: Ranks
    const getRanks = async () => {
        const currentPoints = userWithTournament.points || 0;
        const currentId = userWithTournament._id;
        const currentUsername = userWithTournament.username || '';

        const [myRankCount, playerAbove, playerBelow] = await Promise.all([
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
        ]);

        const myPosition = myRankCount + 1;
        const nearby = [];
        if (playerAbove) nearby.push({ userId: playerAbove._id, username: playerAbove.username, points: roundPoints(playerAbove.points), position: playerAbove ? myPosition - 1 : null, active: false });
        nearby.push({ userId: userWithTournament._id, username: userWithTournament.username, points: roundPoints(currentPoints), position: myPosition, active: true });
        if (playerBelow) nearby.push({ userId: playerBelow._id, username: playerBelow.username, points: roundPoints(playerBelow.points), position: playerBelow ? myPosition + 1 : null, active: false });

        User.updateOne({ _id: userId }, { $set: { rank: nearby, position: myPosition } }).exec().catch(() => {});

        return { nearby, myPosition };
    };

    // Helper: MyBattle (Fetches User's Active Battle)
    const getMyBattle = async () => {
        const currentId = userWithTournament._id;
        let myBattle = null;
        const myBattleDoc = await Tournament.findOne({ userId: currentId }).sort({ createdAt: -1 }).select('grandPrize stake _id matchFormat levels type rules activeTime launchDate').lean();
        if (myBattleDoc) {
            myBattle = myBattleDoc;
            const progress = userWithTournament.tournamentProgress?.find((tp: any) => tp.tournamentId && tp.tournamentId._id.toString() === myBattle._id.toString());
            if (progress) {
                myBattle.userProgress = { currentLevel: progress.currentLevel, status: progress.status, lastUpdated: progress.lastUpdated };
            }
        }
        return myBattle;
    };

    // Helper: Themes
    const getThemeData = () => {
        const userOwnedIds = userWithTournament.ownedThemeIds || ['default'];
        const userActiveId = userWithTournament.activeThemeId || 'default';
        return (allThemes || []).map((t: any) => ({
          id: t.id,
          name: t.name,
          price: t.price,
          purchased: userOwnedIds.includes(t.id),
          active: userActiveId === t.id
        }));
    };

    // ---------------------------------------------------------
    // 🚀 BUILD RESPONSE BASED ON SCOPE
    // ---------------------------------------------------------
    
    // 1. Always fetch ranks because rank/position are globally required
    const { nearby, myPosition } = await getRanks();

    // 2. Base object containing universally required fields
    // ✅ ADDED gamesPlayed and seasonType into the base object so it is returned in EVERY scope
    let response: any = {
        _id: userWithTournament._id,
        balance: userWithTournament.balance,
        points: roundPoints(userWithTournament.points || 0),
        rank: nearby,
        position: myPosition,
        gamesPlayed: userWithTournament.gamesPlayed || 0,
        seasonType: SEASON_TYPE // Injected globally
    };

    // 3. Append scope-specific fields
    switch (scope) {
        case DataScope.TOURNAMENT: {
            const myBattle = await getMyBattle();
            response = {
                ...response,
                tournaments: getUserTournaments(userWithTournament),
                myBattle: myBattle || null,
                payments: getPayments(false), 
            };
            break;
        }

        case DataScope.BALANCE: {
            response = {
                ...response,
                payments: getPayments(false), 
            };
            break;
        }

        case DataScope.THEME: {
            response = {
                ...response,
                themes: getThemeData(),
            };
            break;
        }

        case DataScope.DEFAULT:
        default: {
            const myBattle = await getMyBattle();
            response = {
                ...response,
                accountId: userWithTournament.accountId,
                username: userWithTournament.username,
                names: userWithTournament.names || '',
                avatar: userWithTournament.avatar,
                phoneNumber: userWithTournament.phoneNumber,
                winRate: userWithTournament.winRate,
                gamesWon: userWithTournament.gamesWon,
                gamesLost: userWithTournament.gamesLost,
                deviceId: userWithTournament.deviceId,
                tournaments: getUserTournaments(userWithTournament),
                myBattle: myBattle || null,
                payments: getPayments(true),
                prizes: allPrizes,
                themes: getThemeData(),
                isBlocked: userWithTournament.isBlocked,
                createdAt: userWithTournament.createdAt,
                activeBonus: userWithTournament.activeBonus
            };
            break;
        }
    }

    // Clean up undefined keys to minimize JSON size further
    Object.keys(response).forEach(key => response[key] === undefined && delete response[key]);

    return response;

  } catch (err) {
    console.error('❌ handleNearbyPlayers error:', err);
    throw err;
  }
};