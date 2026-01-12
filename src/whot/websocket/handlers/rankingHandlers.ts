// @ts-nocheck
import { DateTime } from 'luxon';
import {
  runPrizeDistributionWithNotifications,
} from './getTopPlayersWithPrizes';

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

// Helper function to reset weekly rankings
// ✅ NOW ACCEPTS MODELS
export const resetWeeklyRankings = async (models: any): Promise<void> => {
  const { User, WeeklyRanking } = models;

  try {
    const currentWeekStart = getWeekStart();

    // Step 1: Get all users using INJECTED User model
    const users = await User.find().exec();

    // ✅ Pass models to distribution function
    // Ensure getTopPlayersWithPrizes.ts is also updated to accept models!
    await runPrizeDistributionWithNotifications(models);

    // Step 3: Create new week's rankings - simple sequential positioning
    const bulkOps = users.map((user: any, index: number) => ({
      updateOne: {
        filter: { weekStart: currentWeekStart, userId: user._id },
        update: {
          $set: {
            weekStart: currentWeekStart,
            userId: user._id,
            username: user.username,
            position: index + 1, // Simple sequential positioning
          },
        },
        upsert: true,
      },
    }));

    if (bulkOps.length > 0) {
      // ✅ Use INJECTED WeeklyRanking model
      await WeeklyRanking.bulkWrite(bulkOps);
    }
    
    console.log(`✅ Weekly rankings reset for ${currentWeekStart.toISOString()}`);
  } catch (error: any) {
    console.error("❌ Error resetting weekly rankings:", error.message);
  }
};