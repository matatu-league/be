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
    const TESTING_PHONES = ['0207637600', '0200922174'];
    const EXPIRY_HOURS = 24;

    // Fetch eligible users with strict filtering
    const users = await User.find({
      // Phone number must exist and not be empty
      phoneNumber: {
        $exists: true,
        $ne: '',
        $ne: null,
        $nin: [...EXCLUDED_PHONES, '+1234567893'],
      },
      // Exclude Player_ usernames
      username: {
        $not: { $regex: '^Player_', $options: 'i' }
      },
      // CRITICAL: Exclude godot_ device IDs
      $and: [
        {
          $or: [
            { deviceId: { $exists: false } },
            { deviceId: null },
            { deviceId: '' },
            { deviceId: { $not: { $regex: '^godot_', $options: 'i' } } }
          ]
        }
      ],
      // Exclude AI users
      isAI: { $ne: true },
      // CRITICAL: No active pending bonus
      $or: [
        { activeBonus: { $exists: false } },
        { activeBonus: null },
        { 
          $and: [
            { 'activeBonus.status': { $ne: 'pending' } }
          ]
        },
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

      // CRITICAL: Double-check Player_ username exclusion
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

      // CRITICAL: Double-check godot_ deviceId exclusion
      if (user.deviceId && user.deviceId.toLowerCase().startsWith('godot_')) {
        results.skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          deviceId: user.deviceId,
          reason: 'DeviceId starts with godot_',
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - godot_ deviceId: ${user.deviceId}`);
        continue;
      }

      // CRITICAL: Double-check for active pending bonus
      if (user.activeBonus && 
          user.activeBonus.status === 'pending' && 
          new Date(user.activeBonus.expiresAt) > new Date()) {
        results.skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          reason: 'Active pending bonus already exists',
          existingBonus: {
            amount: user.activeBonus.amount,
            status: user.activeBonus.status,
            expiresAt: user.activeBonus.expiresAt
          },
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - active pending bonus exists (expires: ${user.activeBonus.expiresAt})`);
        continue;
      }

      // Normalize and validate phone number
      let clean = user.phoneNumber.replace(/[\s\-()]/g, '');
      
      if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
      else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

      // Check if phone number matches valid prefixes
      if (!clean.match(/^(070|075|074|020|076|077|078|079)/)) {
        results.invalidPhone.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          normalizedPhone: clean,
          reason: 'Invalid phone prefix (must be 070, 075, 074, 020, 076, 077, 078, or 079)',
          timestamp: new Date().toISOString()
        });
        console.log(`⏭️ Skipped ${user.username} - invalid phone prefix: ${clean}`);
        continue;
      }

      validUsers.push({
        user,
        normalizedPhone: clean,
        isTesting: TESTING_PHONES.includes(user.phoneNumber)
      });
    }

    results.total = validUsers.length;
    console.log(`\n📊 Processing ${validUsers.length} valid users in batches of 20`);

    // Prepare SMS message
    const message = `You've received 1000 COINS bonus on your Matatu League wallet 🎉. Expires in 24 hours. Withdraw anytime & win weekly UGX 80K https://bit.ly/_matatu`;

    // Extract all phone numbers for batch sending
    const allPhones = validUsers.map(item => item.normalizedPhone);

    try {
      // Send ALL messages at once - sendMessage handles batching internally
      console.log(`\n🚀 Sending SMS to ${allPhones.length} recipients (batches of 20 with 30s cooldown)...`);
      
      await sendMessage({
        to: allPhones,
        message: message
      });

      console.log(`\n✅ All SMS sent successfully! Now updating user records...`);

      // Update all users with active bonus after successful SMS campaign
      for (let i = 0; i < validUsers.length; i++) {
        const item = validUsers[i];
        
        try {
          // CRITICAL: Final check before saving - ensure no active bonus was created in the meantime
          const freshUser = await User.findById(item.user._id);
          
          if (freshUser.activeBonus && 
              freshUser.activeBonus.status === 'pending' && 
              new Date(freshUser.activeBonus.expiresAt) > new Date()) {
            console.log(`⚠️ User ${item.user.username} received a bonus during processing - skipping`);
            results.skipped.push({
              username: item.user.username,
              phoneNumber: item.user.phoneNumber,
              reason: 'Bonus created during processing',
              timestamp: new Date().toISOString()
            });
            continue;
          }

          // Create active bonus object
          freshUser.activeBonus = {
            amount: BONUS_AMOUNT,
            expiresAt: expiresAt,
            claimedAt: null,
            status: 'pending',
            sentAt: new Date()
          };

          // Save user
          await freshUser.save();

          const resultData = {
            username: freshUser.username,
            phoneNumber: freshUser.phoneNumber,
            normalizedPhone: item.normalizedPhone,
            currentBalance: freshUser.balance,
            bonusAmount: BONUS_AMOUNT,
            expiresAt: expiresAt.toISOString(),
            timestamp: new Date().toISOString(),
            isTesting: item.isTesting
          };

          if (item.isTesting) {
            results.testing.push(resultData);
            console.log(`  ✅ [TEST] Updated ${freshUser.username}`);
          } else {
            results.successful.push(resultData);
            console.log(`  ✅ Updated ${freshUser.username} (${i + 1}/${validUsers.length})`);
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
      }

    } catch (smsError) {
      console.error(`\n❌ SMS Campaign Failed:`, smsError.message);
      
      // Check if it's a partial success
      if (smsError.partialSuccess && smsError.successfulResponses) {
        console.log(`⚠️ Partial success detected - some batches succeeded`);
        
        // For partial success, we don't know which specific users succeeded
        // Mark all as failed to be safe
        for (const item of validUsers) {
          results.failed.push({
            username: item.user.username,
            phoneNumber: item.user.phoneNumber,
            normalizedPhone: item.normalizedPhone,
            balance: item.user.balance,
            error: `Partial SMS failure: ${smsError.message}`,
            timestamp: new Date().toISOString(),
            isTesting: item.isTesting
          });
        }
      } else {
        // Complete failure - mark all as failed
        console.log(`❌ Complete SMS failure - no messages sent`);
        
        for (const item of validUsers) {
          results.failed.push({
            username: item.user.username,
            phoneNumber: item.user.phoneNumber,
            normalizedPhone: item.normalizedPhone,
            balance: item.user.balance,
            error: `SMS error: ${smsError.message}`,
            timestamp: new Date().toISOString(),
            isTesting: item.isTesting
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

      return res.status(500).json({
        success: false,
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
        error: smsError.message,
        message: `SMS campaign failed: ${smsError.message}`
      });
    }

    // Write failed saves to JSON file (if any)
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
      console.log(`📝 Failed saves logged to: ${failedLogsPath}`);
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

    // Write skipped users to JSON file for audit trail
    if (results.skipped.length > 0) {
      const logsDir = path.join(__dirname, '../logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }

      const skippedLogsPath = path.join(logsDir, `skipped-bonus-sms-${Date.now()}.json`);
      fs.writeFileSync(
        skippedLogsPath,
        JSON.stringify(results.skipped, null, 2),
        'utf8'
      );
      console.log(`📝 Skipped users logged to: ${skippedLogsPath}`);
    }

    console.log(`\n✅ Bonus SMS campaign completed successfully!`);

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
        to: ['0766389284'],
        message: message
      });

      // Save user with active bonus after successful SMS
      // await user.save();

      // console.log(`✅ [TEST] Sent bonus SMS to ${user.username} (${'clean'})`);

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

router.get('/export-contacts-csv', async (req, res) => {
  try {
    const EXCLUDED_PHONES = ['0752652385', '0773498502', '+1234567893'];
    
    // Fetch eligible users - exclude godot_ deviceIds and test users
    const users = await User.find({
      phoneNumber: {
        $exists: true,
        $ne: '',
        $ne: null,
        $nin: EXCLUDED_PHONES,
      },
      username: {
        $not: { $regex: '^Player_', $options: 'i' }
      },
      deviceId: {
        $not: { $regex: '^godot_', $options: 'i' }
      },
      isAI: { $ne: true }
    }).select('username phoneNumber balance lastPlayed deviceId');

    console.log(`Found ${users.length} eligible users for CSV export`);

    // Arrays to hold contacts for each group
    const mtnGroup = []; // 070, 075, 074, 020
    const airtelGroup = []; // 076, 077, 078, 079

    const skipped = [];
    const invalid = [];

    // Process each user
    for (const user of users) {
      // Skip if phoneNumber is null or undefined
      if (!user.phoneNumber) {
        skipped.push({
          username: user.username,
          reason: 'Phone number is null or empty'
        });
        continue;
      }

      // Skip Player_ usernames (additional check)
      if (user.username?.startsWith('Player_')) {
        skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          reason: 'Username starts with Player_'
        });
        continue;
      }

      // Skip godot_ deviceIds (additional check)
      if (user.deviceId?.startsWith('godot_')) {
        skipped.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          reason: 'DeviceId starts with godot_'
        });
        continue;
      }

      // Normalize phone number
      let clean = user.phoneNumber.replace(/[\s\-()]/g, '');
      
      if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
      else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

      // Validate phone number format
      if (!clean.match(/^(070|075|074|020|076|077|078|079)\d{7}$/)) {
        invalid.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          normalizedPhone: clean,
          reason: 'Invalid phone format'
        });
        continue;
      }

      // Categorize by prefix
      const prefix = clean.substring(0, 3);
      
      const contactData = {
        username: user.username,
        phoneNumber: clean,
        originalPhone: user.phoneNumber,
        balance: user.balance,
        lastPlayed: user.lastPlayed,
        deviceId: user.deviceId
      };

      if (['070', '075', '074', '020'].includes(prefix)) {
        mtnGroup.push(contactData);
      } else if (['076', '077', '078', '079'].includes(prefix)) {
        airtelGroup.push(contactData);
      } else {
        invalid.push({
          username: user.username,
          phoneNumber: user.phoneNumber,
          normalizedPhone: clean,
          reason: 'Unknown prefix'
        });
      }
    }

    // Create CSV content for MTN Group (070, 075, 074, 020)
    const mtnCsvHeader = 'Username,Phone Number,Original Phone,Balance,Last Played,Device ID\n';
    const mtnCsvRows = mtnGroup.map(contact => 
      `${contact.username},${contact.phoneNumber},${contact.originalPhone},${contact.balance},${contact.lastPlayed || 'N/A'},${contact.deviceId || 'N/A'}`
    ).join('\n');
    const mtnCsvContent = mtnCsvHeader + mtnCsvRows;

    // Create CSV content for Airtel Group (076, 077, 078, 079)
    const airtelCsvHeader = 'Username,Phone Number,Original Phone,Balance,Last Played,Device ID\n';
    const airtelCsvRows = airtelGroup.map(contact => 
      `${contact.username},${contact.phoneNumber},${contact.originalPhone},${contact.balance},${contact.lastPlayed || 'N/A'},${contact.deviceId || 'N/A'}`
    ).join('\n');
    const airtelCsvContent = airtelCsvHeader + airtelCsvRows;

    // Create logs directory if it doesn't exist
    const logsDir = path.join(__dirname, '../logs');
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }

    // Generate timestamp for file names
    const timestamp = Date.now();
    
    // Write MTN CSV file
    const mtnCsvPath = path.join(logsDir, `contacts-mtn-${timestamp}.csv`);
    fs.writeFileSync(mtnCsvPath, mtnCsvContent, 'utf8');
    console.log(`📝 MTN contacts CSV saved to: ${mtnCsvPath}`);

    // Write Airtel CSV file
    const airtelCsvPath = path.join(logsDir, `contacts-airtel-${timestamp}.csv`);
    fs.writeFileSync(airtelCsvPath, airtelCsvContent, 'utf8');
    console.log(`📝 Airtel contacts CSV saved to: ${airtelCsvPath}`);

    // Write skipped users to JSON file if any
    if (skipped.length > 0) {
      const skippedPath = path.join(logsDir, `contacts-skipped-${timestamp}.json`);
      fs.writeFileSync(
        skippedPath,
        JSON.stringify(skipped, null, 2),
        'utf8'
      );
      console.log(`📝 Skipped contacts logged to: ${skippedPath}`);
    }

    // Write invalid phone numbers to JSON file if any
    if (invalid.length > 0) {
      const invalidPath = path.join(logsDir, `contacts-invalid-${timestamp}.json`);
      fs.writeFileSync(
        invalidPath,
        JSON.stringify(invalid, null, 2),
        'utf8'
      );
      console.log(`📝 Invalid contacts logged to: ${invalidPath}`);
    }

    return res.status(200).json({
      success: true,
      summary: {
        totalUsers: users.length,
        mtnContacts: mtnGroup.length,
        airtelContacts: airtelGroup.length,
        skipped: skipped.length,
        invalid: invalid.length
      },
      files: {
        mtn: `contacts-mtn-${timestamp}.csv`,
        airtel: `contacts-airtel-${timestamp}.csv`,
        skipped: skipped.length > 0 ? `contacts-skipped-${timestamp}.json` : null,
        invalid: invalid.length > 0 ? `contacts-invalid-${timestamp}.json` : null
      },
      message: `CSV files generated successfully. MTN: ${mtnGroup.length} contacts, Airtel: ${airtelGroup.length} contacts`
    });

  } catch (error) {
    console.error('Error exporting contacts CSV:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to export contacts CSV',
      details: error.message
    });
  }
});

export default router;