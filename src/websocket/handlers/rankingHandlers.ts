
// Updated Reset Function
import { DateTime } from 'luxon';
import { Document } from 'mongoose';
import User from '../../models/User';
import WeeklyRanking from '../../models/WeeklyRanking';

// Type Definitions
interface RankingEntry {
  userId: string;
  username: string;
  points: number;
  position: number;
}

interface WeeklyRankingDocument extends Document {
  weekStart: Date;
  userId: string;
  username: string;
  points: number;
  position: number;
}

// Helper function to get the start of the current week
export const getWeekStart = (
  date: Date | string | DateTime = DateTime.now().setZone('Africa/Nairobi'),
): Date => {
  let dt: DateTime;

  if (date instanceof Date) {
    dt = DateTime.fromJSDate(date).setZone('Africa/Nairobi');
  } else if (typeof date === 'string') {
    dt = DateTime.fromISO(date).setZone('Africa/Nairobi');
  } else {
    dt = date;
  }

  return dt.startOf('week').toJSDate(); // Monday 00:00
};

// Helper function to get the end of a week
export const getWeekEnd = (weekStart: Date): Date => {
  const dt = DateTime.fromJSDate(weekStart).setZone('Africa/Nairobi');
  return dt.endOf('week').toJSDate(); // Sunday 23:59:59
};

// Helper function to update rankings
export const updateRankings = async (): Promise<RankingEntry[]> => {
  const weekStart = getWeekStart();

  // Get all users sorted by points (descending order for ranking)
  const users = await User.find().sort({ points: -1 }).exec();

  // Bulk update weekly rankings
  const bulkOps = users.map((user, index) => ({
    updateOne: {
      filter: { weekStart, userId: user._id },
      update: {
        $set: {
          weekStart,
          userId: user._id,
          username: user.username,
          points: user.points,
          position: index + 1,
        },
      },
      upsert: true,
    },
  }));

  if (bulkOps.length > 0) {
    await WeeklyRanking.bulkWrite(bulkOps);
  }

  // Return rankings for potential broadcast
  return users.map((user, index) => ({
    userId: user._id.toString(),
    username: user.username,
    points: user.points,
    position: index + 1,
  }));
};

// Helper function to reset weekly rankings
export const resetWeeklyRankings = async (): Promise<void> => {
  const currentWeekStart = getWeekStart();
  
  console.log(`Resetting weekly rankings for week starting ${currentWeekStart.toISOString()}`);

  // Step 1: Get all users
  const users = await User.find().exec();
  const totalUsers = users.length;

  // Step 2: Reset all users' points to 0
  await User.updateMany({}, { points: 0 });
  console.log(`Reset points for ${totalUsers} users`);

  // Step 3: Create new week's rankings - simple sequential positioning
  const bulkOps = users.map((user, index) => ({
    updateOne: {
      filter: { weekStart: currentWeekStart, userId: user._id },
      update: {
        $set: {
          weekStart: currentWeekStart,
          userId: user._id,
          username: user.username,
          points: 0,
          position: index + 1, // Simple sequential positioning (1, 2, 3, etc.)
        },
      },
      upsert: true,
    },
  }));

  if (bulkOps.length > 0) {
    await WeeklyRanking.bulkWrite(bulkOps);
  }

  console.log(`Reset ${totalUsers} users for week starting ${currentWeekStart.toISOString()}`);
};

// Helper function to get previous week's rankings (for display purposes)
export const getPreviousWeekRankings = async (weekStart?: Date): Promise<RankingEntry[]> => {
  const targetWeekStart = weekStart || new Date(getWeekStart().getTime() - 7 * 24 * 60 * 60 * 1000);
  
  // Get rankings from the previous week, sorted by position ascending
  const rankings = await WeeklyRanking.find({
    weekStart: targetWeekStart,
  }).sort({ position: 1 }).exec();

  return rankings.map((ranking) => ({
    userId: ranking.userId.toString(),
    username: ranking.username,
    points: ranking.points,
    position: ranking.position,
  }));
};