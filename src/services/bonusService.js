import User from "../models/User";
import { DateTime } from "luxon";

const BONUS_INTERVAL_HOURS = 4;
const MAX_BONUS_LIVES = 4;

export const processBonusUpdates = async (req) => {
  const now = DateTime.now();
  const thresholdTime = now.minus({ hours: BONUS_INTERVAL_HOURS });
  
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
    if (now.diff(lastBonusTime, 'hours').hours >= BONUS_INTERVAL_HOURS && lives < MAX_BONUS_LIVES) {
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
      
      // Calculate nextBonusIn as timestamp (lastBonusTime + 4 hours)
      const nextBonusIn = lives >= MAX_BONUS_LIVES
        ? null
        : newLastBonusTime.plus({ hours: BONUS_INTERVAL_HOURS }).toMillis();
      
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
      if (livesAdded > 0) {
        await sendPushNotification(
          user.uid,
          `✨ You've Got Bonus Life!`,
          `You've earned ${livesAdded} bonus life${livesAdded > 1 ? 's' : ''}!`,
          { type: 'BONUS_AVAILABLE' },
        );
      }
    }
  }
};