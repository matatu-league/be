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
    const TESTING_PHONES = ['0207637600','0200922174'];
    const EXPIRY_HOURS = 24;
    const BATCH_SIZE = 5;

    // Fetch eligible users - make sure phoneNumber is not null
    const users = await User.find({
      phoneNumber: {
        $exists: true,
        $ne: '',
        $ne: null,
        $nin: [...EXCLUDED_PHONES, '+1234567893'],
      },
      username: {
        $not: { $regex: '^Player_', $options: 'i' }
      },
      deviceId: {
        $not: { $regex: '^godot_', $options: 'i' }
      },
      isAI: { $ne: true },
      $or: [
        { activeBonus: { $exists: false } },
        { 'activeBonus.status': { $ne: 'pending' } },
        { 'activeBonus.expiresAt': { $lte: new Date() } }
      ]
    }).select('username phoneNumber balance lastPlayed isAI activeBonus deviceId');

    console.log(`Found ${users.length} eligible users for bonus SMS`);

    const results = {
      total: 0,
      successful: [],
      failed: [],
      testing: [],
      skipped: [],
      invalidPhone: []
    };

    // Validate and prepare users
    const validUsers = [];
    const expiresAt = new Date(Date.now() + EXPIRY_HOURS * 60 * 60 * 1000);

    for (const user of users) {
      // Skip if phoneNumber is null or undefined
      if (!user.phoneNumber) {
        results.skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          reason: 'Phone number is null or empty',
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - no phone number`);
        continue;
      }

      // Additional validation to double-check exclusions
      if (user.username?.startsWith('Player_')) {
        results.skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          reason: 'Username starts with Player_',
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - Player_ username`);
        continue;
      }

      if (user.deviceId?.startsWith('godot_')) {
        results.skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          deviceId: user.deviceId,
          reason: 'DeviceId starts with godot_',
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - godot_ deviceId`);
        continue;
      }

      // Normalize and validate phone number
      let clean = user.phoneNumber.replace(/[\s\-()]/g, '');
      
      if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
      else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

      // Check if phone number matches valid prefixes
      if (!clean.match(/^(070|075|074|02)/)) {
        results.invalidPhone.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          normalizedPhone: clean,
          reason: 'Invalid phone prefix',
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - invalid phone prefix: ${clean}`);
        continue;
      }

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

      validUsers.push({
        user,
        normalizedPhone: clean,
        isTesting: TESTING_PHONES.includes(user.phoneNumber)
      });
    }

    results.total = validUsers.length;
    console.log(`Processing ${validUsers.length} valid users individually`);

    // Prepare SMS message
    const message = `You've received 1000 COINS bonus on your Matatu League wallet 🎉. Expires in 24 hours. Withdraw anytime & win weekly UGX 80K https://bit.ly/_matatu`;

    // Process users individually
    for (let i = 0; i < validUsers.length; i++) {
      const item = validUsers[i];
      
      console.log(`📤 Processing user ${i + 1}/${validUsers.length}: ${item.user.username} (${item.normalizedPhone})...`);

      try {
        // Send SMS to individual user
        await sendMessage({
          to: [item.normalizedPhone],
          message: message
        });

        console.log(`✅ SMS sent successfully to ${item.user.username}`);

        // Update user with active bonus after successful SMS
        try {
          // Create active bonus object
          item.user.activeBonus = {
            amount: BONUS_AMOUNT,
            expiresAt: expiresAt,
            claimedAt: null,
            status: 'pending',
            sentAt: new Date()
          };

          // Save user
          await item.user.save();

          const resultData = {
            username: item.user.username,
            phoneNumber: item.user.phoneNumber,
            normalizedPhone: item.normalizedPhone,
            currentBalance: item.user.balance,
            bonusAmount: BONUS_AMOUNT,
            expiresAt: expiresAt.toISOString(),
            timestamp: new Date().toISOString(),
            isTesting: item.isTesting
          };

          if (item.isTesting) {
            results.testing.push(resultData);
            console.log(`  ✅ [TEST] Updated ${item.user.username}`);
          } else {
            results.successful.push(resultData);
            console.log(`  ✅ Updated ${item.user.username}`);
          }

        } catch (saveError) {
          console.error(`  ❌ Failed to save user ${item.user.username}:`, saveError.message);
          results.failed.push({
            username: item.user.username,
            phoneNumber: item.user.phoneNumber,
            normalizedPhone: item.normalizedPhone,
            balance: item.user.balance,
            error: `Save error: ${saveError.message}`,
            timestamp: new Date().toISOString(),
            isTesting: item.isTesting
          });
        }

        // Small delay between sends to avoid overwhelming the SMS service
        if (i < validUsers.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }

      } catch (smsError) {
        console.error(`❌ Failed to send SMS to ${item.user.username}:`, smsError.message);
        
        results.failed.push({
          username: item.user.username,
          phoneNumber: item.user.phoneNumber,
          normalizedPhone: item.normalizedPhone,
          balance: item.user.balance,
          error: `SMS error: ${smsError.message}`,
          timestamp: new Date().toISOString(),
          isTesting: item.isTesting
        });

        // Continue to next user without retrying
        console.log(`⏭️ Skipping ${item.user.username} and continuing to next user...`);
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

    // Write invalid phone numbers to JSON file
    if (results.invalidPhone.length > 0) {
      const logsDir = path.join(__dirname, '../logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }

      const invalidLogsPath = path.join(logsDir, `invalid-phones-${Date.now()}.json`);
      fs.writeFileSync(
        invalidLogsPath,
        JSON.stringify(results.invalidPhone, null, 2),
        'utf8'
      );
      console.log(`📝 Invalid phone numbers logged to: ${invalidLogsPath}`);
    }

    return res.status(200).json({
      success: true,
      summary: {
        totalEligible: users.length,
        totalValid: results.total,
        successful: results.successful.length,
        failed: results.failed.length,
        testing: results.testing.length,
        skipped: results.skipped.length,
        invalidPhone: results.invalidPhone.length
      },
      results: results,
      message: `Bonus SMS campaign completed. ${results.successful.length + results.testing.length}/${results.total} sent successfully (${results.testing.length} testing, ${results.skipped.length} skipped, ${results.invalidPhone.length} invalid).`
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
    const TEST_PHONE = '0200922174';
    const BONUS_AMOUNT = 1000;
    const EXPIRY_HOURS = 24;

    // Find the test user
    // const user = await User.findOne({ phoneNumber: TEST_PHONE });

    // if (!user) {
    //   return res.status(404).json({
    //     success: false,
    //     message: `Test user with phone ${TEST_PHONE} not found`
    //   });
    // }

    // // Normalize phone number
    // let clean = user.phoneNumber.replace(/[\s\-()]/g, '');
    
    // if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
    // else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

    // // Validate phone number
    // if (!clean.match(/^(070|075|074|02)/)) {
    //   return res.status(400).json({
    //     success: false,
    //     message: `Invalid phone number prefix: ${clean}`,
    //     originalPhone: user.phoneNumber
    //   });
    // }

    // // Set expiry time (24 hours from now)
    // const expiresAt = new Date(Date.now() + EXPIRY_HOURS * 60 * 60 * 1000);

    // // Create active bonus object
    // user.activeBonus = {
    //   amount: BONUS_AMOUNT,
    //   expiresAt: expiresAt,
    //   claimedAt: null,
    //   status: 'pending',
    //   sentAt: new Date()
    // };

    // Prepare SMS message
    const message = `You've received 1000 COINS bonus on your Matatu League wallet 🎉. Expires in 24 hours. Withdraw anytime & win weekly UGX 80K https://bit.ly/_matatu`;

    try {
      // Send actual SMS using normalized phone
      await sendMessage({
        to: ['0200922174'],
        message: message
      });

      // Save user with active bonus after successful SMS
      await user.save();

      console.log(`✅ [TEST] Sent bonus SMS to ${user.username} (${'clean'})`);

      return res.status(200).json({
        success: true,
        message: 'Test bonus SMS sent successfully',
        // testUser: {
        //   username: user.username,
        //   phoneNumber: user.phoneNumber,
        //   normalizedPhone: clean,
        //   currentBalance: user.balance,
        //   bonusAmount: BONUS_AMOUNT,
        //   expiresAt: expiresAt.toISOString(),
        //   activeBonus: user.activeBonus
        // }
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