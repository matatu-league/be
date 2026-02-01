import cron from 'node-cron';
import { Model } from 'mongoose';
import { DateTime } from 'luxon';
import { sendDailyBonusReminder } from '@common/firebase/notifications';
// import { sendDailyBonusReminder } from '@common/services/notificationService';

/**
 * Starts the Cron Scheduler for Daily Bonus Reminders
 * @param User - The Mongoose User Model
 */
export const startDailyBonusScheduler = (User: Model<any>) => {
  console.log('⏰ Daily Bonus Scheduler Started (EAT Timezone)');

  const TIMEZONE = 'Africa/Nairobi';

  const findUnclaimedUsers = async () => {
    // Current time in Nairobi
    const now = DateTime.now().setZone(TIMEZONE);
    // Start of TODAY (00:00:00) in Nairobi
    const startOfToday = now.startOf('day').toJSDate();

    // Find users who have NOT claimed since start of today
    // Logic: lastClaimedAt < startOfToday OR lastClaimedAt does not exist
    const users = await User.find({
      isAI: { $ne: true }, // Exclude bots
      $or: [
        { 'dailyLoginBonus.lastClaimedAt': { $lt: startOfToday } },
        { 'dailyLoginBonus.lastClaimedAt': { $exists: false } },
        { 'dailyLoginBonus': { $exists: false } }
      ]
    }).select('_id').lean();

    return users.map((u: any) => u._id.toString());
  };

  // 1. 🌅 Morning Reminder (9:00 AM EAT)
  cron.schedule('0 9 * * *', async () => {
    try {
      console.log('Running Morning Bonus Reminder...');
      const userIds = await findUnclaimedUsers();
      if (userIds.length > 0) {
        await sendDailyBonusReminder(userIds, 'morning');
        console.log(`✅ Sent Morning Reminder to ${userIds.length} users.`);
      }
    } catch (e) {
      console.error('Error in Morning Reminder:', e);
    }
  }, { timezone: TIMEZONE });

  // 2. 🕑 Afternoon Reminder (2:00 PM EAT)
  cron.schedule('0 14 * * *', async () => {
    try {
      console.log('Running Afternoon Bonus Reminder...');
      const userIds = await findUnclaimedUsers();
      if (userIds.length > 0) {
        await sendDailyBonusReminder(userIds, 'afternoon');
        console.log(`✅ Sent Afternoon Reminder to ${userIds.length} users.`);
      }
    } catch (e) {
      console.error('Error in Afternoon Reminder:', e);
    }
  }, { timezone: TIMEZONE });

  // 3. ⏳ Evening/Final Reminder (9:00 PM EAT)
  cron.schedule('0 21 * * *', async () => {
    try {
      console.log('Running Evening Bonus Reminder...');
      const userIds = await findUnclaimedUsers();
      if (userIds.length > 0) {
        await sendDailyBonusReminder(userIds, 'evening');
        console.log(`✅ Sent Evening Reminder to ${userIds.length} users.`);
      }
    } catch (e) {
      console.error('Error in Evening Reminder:', e);
    }
  }, { timezone: TIMEZONE });
};