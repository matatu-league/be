import cron from 'node-cron';
import { sendMessage } from '@common/services/sms';
import { validatePhone } from './payments';
// TODO: Adjust this import path based on where your validatePhone helper is located
// import { validatePhone } from '@common/services/phoneValidation'; 

// Numbers that should NEVER receive automated SMS
const BLOCKED_NUMBERS = ['0752652385', '0773498502', '0762627786'];

const TEMPLATES = {
  weekly_bonus:
    "Hi {userName}, 💰 WEEKLY BONUS ALERT! Win up to 100,000 coins on Matatu League. Play & win 👉 https://matatuleague.com",

  withdraw_money:
    "Hi {userName}, 💰 EASILY WITHDRAW your Matatu game coins via mobile money! Click the Payments button and select the Sell option to cash out now 👉 https://matatuleague.com",

  saturday_bonus:
    "Hi {userName}, ⏰ LAST DAY! Saturday bonus ends today. Win up to 100,000 coins 👉 https://matatuleague.com",

  winner_congrats:
    "🏆 Congrats {winnerName}! Last week’s winner 🎉\n🔥 New week is live {userName}. Win up to 100,000 coins—play now 👉 https://matatuleague.com"
};

// Maximum messages a user can receive in total
const MAX_MESSAGES_PER_USER = 4;
// Limit how often a user gets a text to 1 per day so they can get all 4 in a week
const COOLDOWN_DAYS = 1; 

export const startSmsScheduler = (models: any) => {
  const { User, SmsLog, WeeklyRanking } = models;

  // Run every 5 minutes instead of hourly
  cron.schedule('*/5 * * * *', async () => {
    console.log('⏳ Running 5-Minute Inactive User SMS Job...');
    try {
      const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
      const cooldownDate = new Date(Date.now() - COOLDOWN_DAYS * 24 * 60 * 60 * 1000);

      // 0. If it's Sunday, attempt to fetch the previous week's winner
      const dayOfWeek = new Date().getDay(); // 0 = Sunday, 6 = Saturday
      let winnerName = null;

      if (dayOfWeek === 0 && WeeklyRanking) {
        // Find recent winners from the WeeklyRanking collection
        const recentWinners = await WeeklyRanking.find({ position: 1 })
          .sort({ weekStart: -1 }) // Sort by most recent week
          .limit(5) // Fetch a few in case the top player is an AI or has no name
          .lean();

        for (const rank of recentWinners) {
          // Look up the actual user by the userId stored in the ranking
          const topPlayer = await User.findById(rank.userId).lean();
          
          if (topPlayer && !topPlayer.isAI && topPlayer.names && typeof topPlayer.names === 'string' && topPlayer.names.trim() !== '') {
            winnerName = topPlayer.names.trim();
            break; // Found the most recent human winner with a valid name
          }
        }
      }

      // 1. Find users who haven't played in 5+ days and have a phone number
      // FIX: Use aggregate with $sample to prevent getting stuck on the same failed/blocked numbers
      const inactiveUsers = await User.aggregate([
        {
          $match: {
            $or: [
              { lastPlayed: { $lte: fiveDaysAgo } },
              // Fallback just in case some old users don't have a lastPlayed date yet
              { lastPlayed: { $exists: false }, createdAt: { $lte: fiveDaysAgo } }
            ],
            phoneNumber: { $exists: true, $ne: '' },
            isAI: false
          }
        },
        { $sample: { size: 200 } } // Grab a random 200 to sift through
      ]);

      console.log(`🔍 Found ${inactiveUsers.length} potential inactive users this run.`);

      let successCount = 0;
      let skipStats = { blocked: 0, maxSent: 0, maxFails: 0, cooldown: 0, validationFailed: 0 };

      for (const user of inactiveUsers) {
        if (successCount >= 10) break; // Hard limit 10 per 5 minutes

        // Rule: STRICT Blocklist check
        if (BLOCKED_NUMBERS.includes(user.phoneNumber)) {
          skipStats.blocked++;
          continue;
        }

        // 2. Check their entire SMS history DURING this specific inactive period
        const targetDate = user.lastPlayed || user.createdAt || new Date(0);
        const allLogs = await SmsLog.find({ 
          userId: user._id, 
          // We removed `status: 'sent'` so we can analyze both successes AND failures
          sentAt: { $gt: targetDate } 
        }).sort({ sentAt: -1 });

        // Separate the logs for accurate tracking
        const sentLogs = allLogs.filter((log: any) => log.status === 'sent');
        const failedLogs = allLogs.filter((log: any) => log.status === 'failed');

        // Rule: Max 4 SUCCESSFUL messages per inactive streak
        if (sentLogs.length >= MAX_MESSAGES_PER_USER) {
          skipStats.maxSent++;
          continue;
        }

        // Rule: Prevent Infinite Loops on Bad Numbers. If it failed 3 times, stop trying.
        if (failedLogs.length >= 3) {
          skipStats.maxFails++;
          continue;
        }

        // Rule: Cooldowns based on the VERY LAST attempt
        let onCooldown = false;
        if (allLogs.length > 0) {
          const lastLog = allLogs[0];
          
          // If the last message was successful, wait 1 day (24 hours)
          if (lastLog.status === 'sent' && lastLog.sentAt > cooldownDate) {
            onCooldown = true;
          }

          // If the last message FAILED, wait 2 hours before retrying
          // This ensures we try to resend, but don't spam the Android bridge every 5 minutes
          const failedCooldownDate = new Date(Date.now() - 2 * 60 * 60 * 1000); // 2 hours ago
          if (lastLog.status === 'failed' && lastLog.sentAt > failedCooldownDate) {
            onCooldown = true;
          }
        }

        if (onCooldown) {
          skipStats.cooldown++;
          continue;
        }

        // ----------------------------------------------------------------------
        // 3. Name Verification & Extraction
        // ----------------------------------------------------------------------
        const validationRes = await validatePhone(user.phoneNumber);
        
        // Handle both success formats or failure (skipping instead of returning a 422 in a cron loop)
        if (!validationRes || (!validationRes.success && !validationRes.valid)) {
            console.warn(`⚠️ Skipping ${user.phoneNumber}: Identity verification failed.`);
            skipStats.validationFailed++;
            continue;
        }

        // Extract name (handle 'customer_name' or fallback to 'name', with a final fallback to 'Player')
        const realName = validationRes.customer_name || validationRes.name || "Player";
        
        // Split the customer name by space, take first portion, and capitalize it correctly (e.g. HAWAH -> Hawah)
        const rawFirstName = realName.trim().split(' ')[0];
        const firstName = rawFirstName.charAt(0).toUpperCase() + rawFirstName.slice(1).toLowerCase();

        // ----------------------------------------------------------------------
        // 4. Determine the right template
        // ----------------------------------------------------------------------
        const receivedKeys = sentLogs.map((l: any) => l.templateName);
        let templateKey: keyof typeof TEMPLATES = 'weekly_bonus';

        if (dayOfWeek === 6) {
          templateKey = 'saturday_bonus';
        } else if (dayOfWeek === 0 && winnerName && !receivedKeys.includes('winner_congrats')) {
          // Send winner congrats on Sunday if available
          templateKey = 'winner_congrats';
        } else {
          // Check what they've already received so we don't repeat standard templates
          if (!receivedKeys.includes('withdraw_money')) templateKey = 'withdraw_money';
          else templateKey = 'weekly_bonus';
        }

        // Dynamically replace the user's name and winner's name if applicable
        let messageText = TEMPLATES[templateKey];
        messageText = messageText.replace('{userName}', firstName);

        if (templateKey === 'winner_congrats') {
          messageText = messageText.replace('{winnerName}', winnerName);
        }

        // ----------------------------------------------------------------------
        // 5. Send the SMS individually to track specific failures
        // ----------------------------------------------------------------------
        try {
          const response = await sendMessage({
            to: user.phoneNumber,
            message: messageText
          });
          
          // Your sendMessage service returns response.data on success, or undefined on fail
          if (response) {
            // Success: Record it as 'sent' for this specific user
            await SmsLog.create({
              userId: user._id,
              phoneNumber: user.phoneNumber,
              templateName: templateKey,
              content: messageText,
              status: 'sent'
            });
            
            successCount++;
            console.log(`✅ SMS logged for ${user.phoneNumber} (Template: ${templateKey})`);

          } else {
            throw new Error(`sendMessage service failed or returned no response`);
          }
        } catch (error: any) {
          // Failed: Record it as 'failed' precisely for this user
          console.error(`❌ Failed to send SMS to ${user.phoneNumber}:`, error.message);
          
          await SmsLog.create({
            userId: user._id,
            phoneNumber: user.phoneNumber,
            templateName: templateKey,
            content: messageText,
            status: 'failed'
          });
        }
      }
      
      console.log(`📊 Skip Stats: Blocked=${skipStats.blocked}, MaxSent=${skipStats.maxSent}, MaxFails=${skipStats.maxFails}, Cooldown=${skipStats.cooldown}, ValidationFailed=${skipStats.validationFailed}`);
      console.log(`✅ SMS Job complete. Successfully sent ${successCount} messages.`);
    } catch (error) {
      console.error('❌ Error in SMS Cron Job:', error);
    }
  });
};

/**
 * Call this function whenever a user successfully logs in, starts a game, 
 * or their `lastPlayed` is updated. It checks if they came back after an SMS.
 */
export const trackSmsConversion = async (models: any, userId: string) => {
  try {
    const { SmsLog } = models;
    
    // Find the most recent sent SMS that hasn't been marked as converted
    const recentSms = await SmsLog.findOne({ 
      userId, 
      status: 'sent', 
      converted: false 
    }).sort({ sentAt: -1 });

    if (recentSms) {
      recentSms.converted = true;
      recentSms.convertedAt = new Date();
      await recentSms.save();
      console.log(`📈 SMS Conversion tracked for user: ${userId}`);
    }
  } catch (error) {
    console.error('❌ Error tracking SMS conversion:', error);
  }
};
