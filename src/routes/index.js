import express from 'express';
import userRoutes from './user.routes';
import paymentRoutes from './payment.routes';
import transactionRoutes from './transaction.routes';
import prizesRoutes from './prizes.routes';
import tournamentRoutes from './tournament.routes';
import battleRoutes from './battle.routes';
import { verifyToken } from '../middleware/auth';
// import { sendPushNotification } from '../utils/pushNotifications';
import { sendGameRequestNotification } from '../firebase/notifications';
import Versions from './version';
import themes from './theme.routes';
import userStats from './statistics.routes';
import Telegram from './telegram';
import { sendMessage } from '../services/payments/sms';
import User from '../models/User';
import referralRoutes from './referral.routes';
import WeeklyRanking from '../models/WeeklyRanking';
import GameSession from '../models/GameSession';
import otpRoutes from './otp.routes';
import fs from 'fs';
import path from 'path';

const router = express.Router();

router.use('/users', userRoutes);
router.use('/payments', paymentRoutes);
router.use('/transactions', transactionRoutes);
router.use('/prizes', prizesRoutes);
router.use('/tournaments', tournamentRoutes);
router.use('/battles', battleRoutes);
router.use('/app_v', Versions);
router.use('/themes', themes);
router.use('/stats', userStats);
router.use('/referrals', referralRoutes);
router.use('/telegram', Telegram);
router.use('/otp', otpRoutes);

router.get("/ranking/:weekStart", async (req, res) => {
  try {
    const targetDate = "2025-11-24";

    const start = new Date(`${targetDate}T00:00:00.000Z`);
    const end = new Date(`${targetDate}T00:59:59.999Z`);

    const users = await User.find({
      updatedAt: { $gte: start, $lte: end },
      position: { $ne: 0 }, // 🔥 Skip users with position 0
      balance: { 
        $gt: 5000,  // 🔥 Greater than 5000
        $lte: 10000 // 🔥 Less than or equal to 10000 (not greater than 10000)
      }
    })
      .sort({ updatedAt: 1 }) // 🔥 Sort by updatedAt ascending (oldest first)
      .select("username balance position points updatedAt"); // 🔥 Include updatedAt to see the sort

    const docs = await GameSession.find({
      gameState: {
        $regex: "qIHo1N2BNeTBDC1ZscwgcmPVwGJ3",
        $options: "i"
      }
    }).sort({ updatedAt: -1 });

    return res.status(200).json({ success: true, docs, users });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
});

router.post('/send-bonus-sms', async (req, res) => {
  try {
    const BONUS_AMOUNT = 1000;
    const EXCLUDED_PHONES = ['0752652385', '0773498502'];
    const TESTING_PHONES = ['0770383841', '0766389284'];
    const TWO_DAYS_AGO = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

    // Fetch eligible users
    const users = await User.find({
      phoneNumber: {
        $exists: true,
        $ne: '',
        $nin: [...EXCLUDED_PHONES, '+1234567893'],
      },
      $or: [
        {
          // Testing numbers - no restrictions
          phoneNumber: { $in: TESTING_PHONES }
        },
        {
          // Regular users with restrictions
          lastPlayed: { $gte: TWO_DAYS_AGO },
          isAI: { $ne: true }
        }
      ]
    }).select('username phoneNumber balance lastPlayed isAI');

    console.log(`Found ${users.length} eligible users for bonus SMS`);

    const results = {
      total: users.length,
      successful: [],
      failed: [],
      testing: []
    };

    // Process each user independently
    for (let i = 0; i < users.length; i++) {
      const user = users[i];
      const isTesting = TESTING_PHONES.includes(user.phoneNumber);
      
      try {
        // Add bonus to user balance
        user.balance += BONUS_AMOUNT;
        await user.save();

        // Format balance with commas
        const formattedBalance = user.balance.toLocaleString('en-US');

        // Prepare SMS message
        const message = `You have received a ${BONUS_AMOUNT.toLocaleString('en-US')} UGX bonus on your Matatu League wallet 🎉. New balance: UGX ${formattedBalance}. Withdraw any time. Open the app now: https://bit.ly/_matatu`;

        // Send SMS
        await sendMessage(
          {
            to: [user.phoneNumber],
            message: message
          },
          8
        );

        const resultData = {
          username: user.username,
          phoneNumber: user.phoneNumber,
          oldBalance: user.balance - BONUS_AMOUNT,
          newBalance: user.balance,
          timestamp: new Date().toISOString(),
          isTesting: isTesting
        };

        if (isTesting) {
          results.testing.push(resultData);
          console.log(`✅ [TEST] Sent bonus SMS to ${user.username} (${user.phoneNumber}) - ${i + 1}/${users.length}`);
        } else {
          results.successful.push(resultData);
          console.log(`✅ Sent bonus SMS to ${user.username} (${user.phoneNumber}) - ${i + 1}/${users.length}`);
        }

        // Small delay between sends to avoid overwhelming the SMS service
        if (i < users.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }

      } catch (error) {
        console.error(`❌ Failed to send bonus SMS to ${user.username}:`, error.message);
        
        // Rollback balance if SMS failed
        try {
          user.balance -= BONUS_AMOUNT;
          await user.save();
        } catch (rollbackError) {
          console.error(`⚠️ Failed to rollback balance for ${user.username}:`, rollbackError.message);
        }

        results.failed.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          balance: user.balance,
          error: error.message,
          timestamp: new Date().toISOString(),
          isTesting: isTesting
        });
      }
    }

    // Write failed sends to JSON file
    if (results.failed.length > 0) {
      const logsDir = path.join(__dirname, '../logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }

      const failedLogsPath = path.join(logsDir, `failed-bonus-sms-${Date.now()}.json`);
      fs.writeFileSync(
        failedLogsPath,
        JSON.stringify(results.failed, null, 2),
        'utf8'
      );
      console.log(`📝 Failed sends logged to: ${failedLogsPath}`);
    }

    return res.status(200).json({
      success: true,
      summary: {
        total: results.total,
        successful: results.successful.length,
        failed: results.failed.length,
        testing: results.testing.length
      },
      results: results,
      message: `Bonus SMS campaign completed. ${results.successful.length + results.testing.length}/${results.total} sent successfully (${results.testing.length} testing numbers).`
    });

  } catch (error) {
    console.error('Error in bonus SMS campaign:', error);
    return res.status(500).json({ 
      success: false, 
      error: 'Failed to execute bonus SMS campaign',
      details: error.message 
    });
  }
});


export default router;