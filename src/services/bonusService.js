import { sendBonusNotification } from '../firebase/notifications';
import User from '../models/User';
import { DateTime } from 'luxon';
import { clients } from '../websocket/state';

const BONUS_INTERVAL_MINUTES = 240; // 4 hours
const MAX_BONUS_LIVES = 6; // Maximum number of lives a user can have

export const processBonusUpdates = async () => {
  const now = DateTime.now();
  const thresholdTime = now.minus({ minutes: BONUS_INTERVAL_MINUTES });

  // Find users eligible for bonus updates or missing nextBonusIn
  const users = await User.find({
    $or: [
      {
        lives: { $lt: MAX_BONUS_LIVES },
        lastBonusTime: { $lte: thresholdTime.toJSDate() },
        fcmToken: { $exists: true, $ne: null },
      },
      {
        $or: [
          { nextBonusIn: { $exists: false } },
          { nextBonusIn: null },
          { nextBonusIn: 0 },
        ],
      },
    ],
  });

  for (const user of users) {
    // 👇 Log users without username
    if (!user.username) {
      console.log('⚠️ User without username:', {
        id: user._id,
        uid: user.uid,
        email: user.email,
      });
    }

    const lastBonusTime = user.lastBonusTime
      ? DateTime.fromJSDate(user.lastBonusTime)
      : DateTime.fromMillis(0);

    let lives = user.lives || 0;
    let livesAdded = 0;
    let needsUpdate = false;
    let newLastBonusTime = lastBonusTime;

    // Add one life if enough time has passed
    if (
      now.diff(lastBonusTime, 'minutes').minutes >= BONUS_INTERVAL_MINUTES &&
      lives < MAX_BONUS_LIVES
    ) {
      lives += 1;
      livesAdded += 1;
      newLastBonusTime = now;
      needsUpdate = true;
    }

    // Ensure nextBonusIn field is updated
    const hasValidNextBonusIn = user.nextBonusIn && user.nextBonusIn !== 0;
    if (!hasValidNextBonusIn) {
      needsUpdate = true;
    }

    if (needsUpdate) {
      user.lives = lives;
      user.lastBonusTime = newLastBonusTime.toJSDate();

      const nextBonusIn =
        lives >= MAX_BONUS_LIVES
          ? null
          : newLastBonusTime.plus({ minutes: BONUS_INTERVAL_MINUTES }).toMillis();

      user.nextBonusIn = nextBonusIn;

      await user.save();

      // ✅ Send notification only when full lives are reached
      if (livesAdded > 0 && lives === MAX_BONUS_LIVES && user.fcmToken) {
        try {
          await sendBonusNotification(user.uid);
        } catch (error) {
          console.error(
            `Failed to send bonus notification to user ${user.uid}:`,
            error.message
          );
          // Optionally handle invalid tokens
          if (error.code === 'messaging/registration-token-not-registered') {
            user.fcmToken = null;
            await user.save();
          }
        }
      }
    }
  }
};
