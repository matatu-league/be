import { ensureUserTournamentProgress, getUserTournaments } from "../../controllers/user.controller";
import User from "../../models/User";

export const handleNearbyPlayers = async (uid, country = null, deviceId = null, fcmToken = null) => {
  try {
    const roundPoints = (p) => (p % 1 < 0.5 ? Math.floor(p) : Math.floor(p) + 1);

    const user = await User.findOne({ uid });
    if (!user) throw new Error("User not found");

    // -----------------------------------------------------------
    // 🔧 Device info update
    // -----------------------------------------------------------
    const deviceUpdate: any = {};
    if (deviceId) deviceUpdate.deviceId = deviceId;
    if (fcmToken) {
      deviceUpdate.fcmToken = fcmToken;
      deviceUpdate.fcmTokenUpdatedAt = new Date();
    }
    if (Object.keys(deviceUpdate).length > 0) {
      await User.updateOne({ uid }, { $set: deviceUpdate });
    }

    // Ensure tournament progress exists
    const userWithTournament = await ensureUserTournamentProgress(user);

    // -----------------------------------------------------------
    // 🧠 LEADERBOARD: rank + previous + next using aggregation
    // -----------------------------------------------------------
    const leaderboardData = await User.aggregate([
      { $sort: { points: -1 } },
      {
        $setWindowFields: {
          sortBy: { points: -1 },
          output: {
            rank: { $rank: {} }
          }
        }
      },
      {
        $match: {
          uid: {
            $in: [
              userWithTournament.uid,

              // previous user
              ...(await User.find({ points: { $lt: userWithTournament.points } })
                .sort({ points: -1 })
                .limit(1)
                .distinct("uid")),

              // next user
              ...(await User.find({ points: { $gt: userWithTournament.points } })
                .sort({ points: 1 })
                .limit(1)
                .distinct("uid"))
            ]
          }
        }
      },
      {
        $project: {
          uid: 1,
          username: 1,
          points: 1,
          rank: 1
        }
      }
    ]);

    // -----------------------------------------------------------
    // 🧩 Build nearby players array
    // -----------------------------------------------------------
    const current = leaderboardData.find((u) => u.uid === userWithTournament.uid);
    const prev = leaderboardData.find((u) => u.rank === current.rank - 1);
    const next = leaderboardData.find((u) => u.rank === current.rank + 1);

    const nearby = [];

    if (prev) {
      nearby.push({
        userId: prev._id,
        username: prev.username,
        points: roundPoints(prev.points),
        position: prev.rank,
        active: false
      });
    }

    nearby.push({
      userId: current._id,
      username: current.username,
      points: roundPoints(current.points),
      position: current.rank,
      active: true
    });

    if (next) {
      nearby.push({
        userId: next._id,
        username: next.username,
        points: roundPoints(next.points),
        position: next.rank,
        active: false
      });
    }

    // Update the user's leaderboard rank data
    const updated = await User.findOneAndUpdate(
      { uid: user.uid },
      {
        $set: {
          rank: nearby,
          position: current.rank
        }
      },
      { new: true }
    ).select("-password -tournamentProgress");

    // Fetch tournaments
    const tournaments = await getUserTournaments(userWithTournament);

    // -----------------------------------------------------------
    // 💰 Payment configuration - Generic structure
    // -----------------------------------------------------------
    const payments = [];

    // Deposit configuration
    if (country === "UG" || true) { // Add country-specific logic as needed
      payments.push({
        type: "DEPOSIT",
        min: 500
      });
    }

    // Withdraw configuration
    if (country === "UG" || true) { // Add country-specific logic as needed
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
    return {
      ...updated.toObject(),
      points: roundPoints(updated.points),
      tournaments,
      payments
    };

  } catch (err) {
    console.error("❌ handleNearbyPlayers error:", err);
    throw err;
  }
};