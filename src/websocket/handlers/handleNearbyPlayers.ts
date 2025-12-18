import User from "../../models/User";
import Tournament from "../../models/Tournament";
import AppVersion from "../../models/VersionHistory";
import mongoose from "mongoose";

// -----------------------------------------------------------
// 🏆 ENSURE PUBLIC TOURNAMENT EXISTS
// -----------------------------------------------------------
export const ensurePublicTournament = async () => {
  try {
    let publicTournament = await Tournament.findOne({ 
      type: 'public',
      status: 'active'
    });

    if (!publicTournament) {
      console.log('📋 Creating new public tournament...');
      publicTournament = await Tournament.create({
        name: 'Public Tournament',
        type: 'public',
        status: 'active',
        levels: 10,
        grandPrize: 0,
        matchFormat: 'best-of-3',
        stake: 0,
        levelNames: []
      });
      console.log('✅ Public tournament created');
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
    console.log('🎮 Ensuring tournament progress for user:', userId);

    const publicTournament = await ensurePublicTournament();
    if (!publicTournament) throw new Error('Failed to ensure public tournament exists');

    let user = await User.findById(userId)
      .populate('tournamentProgress.tournamentId', 
        'name type levels grandPrize status allowedUsers matchFormat stake levelNames')
      .lean(); 

    if (!user) throw new Error('User not found');

    if (!user.tournamentProgress) user.tournamentProgress = [];

    const validProgress = [];
    const invalidIds = [];

    for (const progress of user.tournamentProgress) {
      if (progress.tournamentId && typeof progress.tournamentId === 'object' && '_id' in progress.tournamentId) {
        validProgress.push(progress);
      } else if (progress.tournamentId) {
        invalidIds.push(progress.tournamentId);
      }
    }

    const hasPublicTournament = validProgress.some(
      (progress) => progress.tournamentId._id.toString() === publicTournament._id.toString()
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
      const updatedUser = await User.findByIdAndUpdate(
        userId,
        updateOps,
        { new: true }
      ).populate('tournamentProgress.tournamentId',
        'name type levels grandPrize status allowedUsers matchFormat stake levelNames');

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
    if (!user || !user.tournamentProgress || user.tournamentProgress.length === 0) {
      return [];
    }

    return user.tournamentProgress
      .filter((progress) => progress.tournamentId && typeof progress.tournamentId === 'object')
      .map((progress) => ({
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
          levels: progress.levels,
          opponentsPlayed: progress.opponentsPlayed,
          status: progress.status,
          lastUpdated: progress.lastUpdated
        }
      }));
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    return [];
  }
};

// -----------------------------------------------------------
// 🎮 MAIN HANDLER: NEARBY PLAYERS (OPTIMIZED)
// -----------------------------------------------------------
export const handleNearbyPlayers = async (
  identifier,
  country = null,
  deviceId = null,
  fcmToken = null
) => {
  try {
    const roundPoints = (p) => (p % 1 < 0.5 ? Math.floor(p) : Math.floor(p) + 1);

    // 1. Identify User
    const isPhoneNumber = (str) => /^0\d{9}$/.test(str);
    let userId = identifier;
    
    if (isPhoneNumber(identifier)) {
      const u = await User.findOne({ phoneNumber: identifier }).select('_id');
      if (!u) throw new Error("User not found");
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
      User.updateOne({ _id: userId }, { $set: deviceUpdate }).exec().catch(e => console.error("Device update failed", e));
    }

    // 3. Load User Data with Progress
    const userWithTournament = await ensureUserTournamentProgress(userId);
    
    if (!userWithTournament) {
      throw new Error("Failed to ensure user tournament progress");
    }
    
    const currentPoints = userWithTournament.points || 0;
    const currentId = userWithTournament._id;
    
    // -----------------------------------------------------------
    // ⚡ OPTIMIZED FETCH: LEADERBOARD, VERSION, & MY BATTLE
    // -----------------------------------------------------------
    
    const [myRankCount, playerAbove, playerBelow, latestAppVersion, myBattle] = await Promise.all([
      // A: Calculate My Rank
      User.countDocuments({ points: { $gt: currentPoints } }),

      // B: Find One User Above
      User.findOne({ 
        points: { $gte: currentPoints }, 
        _id: { $ne: currentId } 
      })
      .sort({ points: 1 }) 
      .select('username points _id'),

      // C: Find One User Below
      User.findOne({ 
        points: { $lte: currentPoints }, 
        _id: { $ne: currentId } 
      })
      .sort({ points: -1 }) 
      .select('username points _id'),

      // D: Fetch Latest Active App Version
      AppVersion.findOne({ isActive: true }).sort({ createdAt: -1 }),

      // E: Fetch My Battle (Filtered fields)
      Tournament.findOne({ userId: currentId })
        .sort({ createdAt: -1 })
        .select('grandPrize stake _id matchFormat') // ✅ Only specified fields selected
    ]);

    // Calculate actual positions
    const myPosition = myRankCount + 1;
    const nearby = [];

    // Add Player Above
    if (playerAbove) {
      let aboveRank = myPosition - 1; 
      if (playerAbove.points === currentPoints) aboveRank = myPosition;
      else if (aboveRank < 1) aboveRank = 1; 

      nearby.push({
        userId: playerAbove._id,
        username: playerAbove.username,
        points: roundPoints(playerAbove.points),
        position: aboveRank,
        active: false
      });
    }

    // Add Current Player
    nearby.push({
      userId: userWithTournament._id,
      username: userWithTournament.username,
      points: roundPoints(currentPoints),
      position: myPosition,
      active: true
    });

    // Add Player Below
    if (playerBelow) {
      let belowRank = myPosition + 1;
      if (playerBelow.points === currentPoints) belowRank = myPosition;

      nearby.push({
        userId: playerBelow._id,
        username: playerBelow.username,
        points: roundPoints(playerBelow.points),
        position: belowRank,
        active: false
      });
    }

    // -----------------------------------------------------------
    // 📊 Update user rank (fire and forget)
    // -----------------------------------------------------------
    User.updateOne(
      { _id: userId },
      { 
        $set: { 
          rank: nearby, 
          position: myPosition 
        } 
      }
    ).exec().catch(e => console.error("Rank update failed", e));

    // -----------------------------------------------------------
    // 🏆 Get tournaments (no DB call)
    // -----------------------------------------------------------
    const tournaments = getUserTournaments(userWithTournament);

    // -----------------------------------------------------------
    // 💰 Payment configuration
    // -----------------------------------------------------------
    const payments = [];

    if (country === "UG" || true) {
      payments.push({ type: "DEPOSIT", min: 500 });
    }

    if (country === "UG") {
      payments.push({
        type: "WITHDRAW",
        min: 3000,
        charges: [
          { min: 3000, max: 5000, fee: 500 },
          { min: 5001, max: 25000, fee: 800 },
          { min: 25001, max: 50000, fee: 1000 },
          { min: 50001, max: Infinity, fee: 1500 }
        ]
      });
    }

    // -----------------------------------------------------------
    // 📦 FINAL RESPONSE
    // -----------------------------------------------------------
    const response = {
      _id: userWithTournament._id,
      username: userWithTournament.username,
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
      themes: userWithTournament.themes || [],
    };

    return response;

  } catch (err) {
    console.error("❌ handleNearbyPlayers error:", err);
    throw err;
  }
};
