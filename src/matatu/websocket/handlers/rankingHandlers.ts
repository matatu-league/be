// @ts-nocheck
import { DateTime } from 'luxon';
import mongoose from 'mongoose'; // Added to access global models safely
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
export const resetWeeklyRankings = async (models: any): Promise<void> => {
  // ✅ BULLETPROOF FALLBACK: If 'server.ts' forgets to pass the models, fall back to the global Mongoose registry
  const User = models?.User || mongoose.models.User;
  const WeeklyRanking = models?.WeeklyRanking || mongoose.models.WeeklyRanking;

  if (!WeeklyRanking) {
    console.error("❌ CRITICAL ERROR: WeeklyRanking model is completely missing and could not be found in the global mongoose registry. Please ensure `import '@common/models/WeeklyRanking';` is in your server.ts file.");
    return;
  }

  if (!User) {
    console.error("❌ CRITICAL ERROR: User model is missing!");
    return;
  }

  try {
    const currentWeekStart = getWeekStart();

    // Step 1: Get all users using INJECTED User model
    const users = await User.find().exec();

    // ✅ Pass models to distribution function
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
            points: user.points || 0, // ✅ Populated points based on your current schema
            position: index + 1, 
          },
        },
        upsert: true,
      },
    }));

    if (bulkOps.length > 0) {
      // ✅ Safely perform bulkWrite
      await WeeklyRanking.bulkWrite(bulkOps);
      console.log(`✅ Successfully saved ${bulkOps.length} users to Weekly Rankings.`);
    }
  } catch (error: any) {
    console.error("❌ Error resetting weekly rankings:", error.message);
  }
};
