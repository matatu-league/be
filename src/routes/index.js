import express from 'express';
import userRoutes from './user.routes';
import paymentRoutes from './payment.routes';
import transactionRoutes from './transaction.routes';
import prizesRoutes from './prizes.routes';
import tournamentRoutes from './tournament.routes';
import battleRoutes from './battle.routes';
import { verifyToken } from '../middleware/auth';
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
      position: { $ne: 0 },
      balance: { 
        $gt: 5000,
        $lte: 10000
      }
    })
      .sort({ updatedAt: 1 })
      .select("username balance position points updatedAt");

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
    const EXPIRY_HOURS = 24;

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
    }).select('username phoneNumber balance lastPlayed isAI activeBonus');

    console.log(`Found ${users.length} eligible users for bonus SMS`);

    const results = {
      total: users.length,
      successful: [],
      failed: [],
      testing: [],
      skipped: []
    };

    // Process each user independently
    for (let i = 0; i < users.length; i++) {
      const user = users[i];
      const isTesting = TESTING_PHONES.includes(user.phoneNumber);
      
      try {
        // Check if user has an active unexpired bonus
        if (user.activeBonus && 
            user.activeBonus.status === 'pending' && 
            new Date(user.activeBonus.expiresAt) > new Date()) {
          results.skipped.push({
            username: user.username,
            phoneNumber: user.phoneNumber,
            reason: 'Active bonus already exists',
            existingBonus: {
              amount: user.activeBonus.amount,
              expiresAt: user.activeBonus.expiresAt
            },
            timestamp: new Date().toISOString()
          });
          console.log(`⏭️ Skipped ${user.username} - active bonus exists`);
          continue;
        }

        // Set expiry time (24 hours from now)
        const expiresAt = new Date(Date.now() + EXPIRY_HOURS * 60 * 60 * 1000);

        // Create active bonus object (don't add to balance yet)
        user.activeBonus = {
          amount: BONUS_AMOUNT,
          expiresAt: expiresAt,
          claimedAt: null,
          status: 'pending',
          sentAt: new Date()
        };

        // Format the current balance (not including bonus yet)
        const formattedBalance = user.balance.toLocaleString('en-US');

        // Prepare SMS message
        const message = `You’ve received 1,000 COINS bonus on your Matatu League wallet 🎉. Expires in 24 hours. Withdraw anytime & win weekly UGX 80K https://bit.ly/_matatu`;

        // Send SMS
        await sendMessage(
          {
            to: [user.phoneNumber],
            message: message
          },
          8
        );

        // Save user with active bonus after successful SMS
        await user.save();

        const resultData = {
          username: user.username,
          phoneNumber: user.phoneNumber,
          currentBalance: user.balance,
          bonusAmount: BONUS_AMOUNT,
          expiresAt: expiresAt.toISOString(),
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
        testing: results.testing.length,
        skipped: results.skipped.length
      },
      results: results,
      message: `Bonus SMS campaign completed. ${results.successful.length + results.testing.length}/${results.total} sent successfully (${results.testing.length} testing numbers, ${results.skipped.length} skipped).`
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

// Test endpoint to send bonus SMS to specific test number
router.post('/test-bonus-sms', async (req, res) => {
  try {
    const TEST_PHONE = '0766389284';
    const BONUS_AMOUNT = 1000;
    const EXPIRY_HOURS = 24;

    // Find the test user
    const user = await User.findOne({ phoneNumber: TEST_PHONE });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: `Test user with phone ${TEST_PHONE} not found`
      });
    }

    // Set expiry time (24 hours from now)
    const expiresAt = new Date(Date.now() + EXPIRY_HOURS * 60 * 60 * 1000);

    // Create active bonus object
    user.activeBonus = {
      amount: BONUS_AMOUNT,
      expiresAt: expiresAt,
      claimedAt: null,
      status: 'pending',
      sentAt: new Date()
    };

    // Format the current balance (not including bonus yet)
    const formattedBalance = user.balance.toLocaleString('en-US');

    // Prepare SMS message

const message = `You’ve received 1,000 COINS bonus on your Matatu League wallet 🎉. Expires in 24 hours. Withdraw anytime & win weekly UGX 80K https://bit.ly/_matatu`;


    try {
      // Send actual SMS
      await sendMessage(
        {
          to: [TEST_PHONE],
          message: message
        },
        8
      );

      // Save user with active bonus after successful SMS
      await user.save();

      console.log(`✅ [TEST] Sent bonus SMS to ${user.username} (${TEST_PHONE})`);

      return res.status(200).json({
        success: true,
        message: 'Test bonus SMS sent successfully',
        testUser: {
          username: user.username,
          phoneNumber: user.phoneNumber,
          currentBalance: user.balance,
          bonusAmount: BONUS_AMOUNT,
          expiresAt: expiresAt.toISOString(),
          activeBonus: user.activeBonus
        }
      });

    } catch (smsError) {
      console.error(`❌ Failed to send test SMS:`, smsError.message);
      
      return res.status(500).json({
        success: false,
        message: 'Failed to send SMS',
        error: smsError.message
      });
    }

  } catch (error) {
    console.error('Error in test bonus SMS:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to execute test bonus SMS',
      details: error.message
    });
  }
});

export default router;