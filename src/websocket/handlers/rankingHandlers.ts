// Updated Reset Function
import { DateTime } from 'luxon';
import { Document } from 'mongoose';
import User from '../../models/User';
import WeeklyRanking from '../../models/WeeklyRanking';
import { runPrizeDistribution, runPrizeDistributionWithNotifications } from './getTopPlayersWithPrizes';
// import { assignPrizesToPlayersFromDB, testPrizeAssignmentWithDB } from './getTopPlayersWithPrizes';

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
export const resetWeeklyRankings = async (): Promise<void> => {
  try {
    const currentWeekStart = getWeekStart();

    // // console.log(`Resetting weekly rankings for week starting ${currentWeekStart.toISOString()}`);

    // // Step 1: Get all users
    const users = await User.find().exec();

    await runPrizeDistributionWithNotifications();

    // Step 3: Create new week's rankings - simple sequential positioning
    const bulkOps = users.map((user, index) => ({
      updateOne: {
        filter: { weekStart: currentWeekStart, userId: user._id },
        update: {
          $set: {
            weekStart: currentWeekStart,
            userId: user._id,
            username: user.username,
            position: index + 1, // Simple sequential positioning (1, 2, 3, etc.)
          },
        },
        upsert: true,
      },
    }));

    if (bulkOps.length > 0) {
      await WeeklyRanking.bulkWrite(bulkOps);
    }
  } catch (error) {
    console.log('========',error.message);
  }
};
