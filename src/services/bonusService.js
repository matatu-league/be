import { sendBonusNotification } from "../firebase/notifications";
import User from "../models/User";
import { DateTime } from "luxon";

const BONUS_INTERVAL_MINUTES = 240; // 4 hours
const MAX_BONUS_LIVES = 6; // Can now store up to 6 lives

export const processBonusUpdates = async (req) => {
  const now = DateTime.now();
  const thresholdTime = now.minus({ minutes: BONUS_INTERVAL_MINUTES }); // Changed to minutes
  
  // Find users who need bonus updates OR missing nextBonusIn
  const users = await User.find({
    $or: [
      // Users eligible for bonus lives
      {
        lives: { $lt: MAX_BONUS_LIVES },
        lastBonusTime: { $lte: thresholdTime.toJSDate() },
        fcmToken: { $exists: true, $ne: null },
      },
      // Users missing nextBonusIn or it's 0/null
      {
        $or: [
          { nextBonusIn: { $exists: false } },
          { nextBonusIn: null },
          { nextBonusIn: 0 }
        ]
      }
    ]
  });

  for (const user of users) {
    const lastBonusTime = user.lastBonusTime ? DateTime.fromJSDate(user.lastBonusTime) : DateTime.fromMillis(0);
    let lives = user.lives || 0;
    let livesAdded = 0;
    let needsUpdate = false;
    let newLastBonusTime = lastBonusTime;

    // Check if user needs bonus lives (only add 1 life per execution)
    if (now.diff(lastBonusTime, 'minutes').minutes >= BONUS_INTERVAL_MINUTES && lives < MAX_BONUS_LIVES) { // Changed to minutes
      lives += 1;
      livesAdded += 1;
      newLastBonusTime = now; // Set to current time when life is awarded
      needsUpdate = true;
    }

    // Check if user needs nextBonusIn field added/updated
    const hasValidNextBonusIn = user.nextBonusIn && user.nextBonusIn !== 0;
    if (!hasValidNextBonusIn) {
      needsUpdate = true;
    }

    if (needsUpdate) {
      user.lives = lives;
      user.lastBonusTime = newLastBonusTime.toJSDate();
      
      // Calculate nextBonusIn as timestamp (lastBonusTime + 1 minute)
      const nextBonusIn = lives >= MAX_BONUS_LIVES
        ? null
        : newLastBonusTime.plus({ minutes: BONUS_INTERVAL_MINUTES }).toMillis(); // Changed to minutes
      
      // Update nextBonusIn in database
      user.nextBonusIn = nextBonusIn;
      await user.save(); // save all updated fields including nextBonusIn

      // Notify via WebSocket (only if lives were actually added)
      if (livesAdded > 0 && req?.sendToUser) {
        req.sendToUser(user.uid, {
          type: 'LIVES_UPDATE',
          data: {
            lives,
            lastBonusTime: user.lastBonusTime,
            nextBonusIn,
          },
        });
      }

      // Push notification (only if lives were actually added)
      if (livesAdded > 0 && user.fcmToken) {
        try {
          await sendBonusNotification(user.uid);
          
        } catch (error) {
          console.error(`Failed to send push notification to user ${user.uid}:`, error);
          // Optionally, mark FCM token as invalid if it's expired
          if (error.code === 'messaging/registration-token-not-registered') {
            user.fcmToken = null;
            await user.save();
          }
        }
      }
    }
  }
};