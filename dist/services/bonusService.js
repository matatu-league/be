'use strict';
var __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.processBonusUpdates = void 0;
// services/bonusService.js
const User_1 = __importDefault(require('../models/User'));
const pushNotifications_1 = require('../utils/pushNotifications');
const BONUS_INTERVAL_MS = 60 * 1000; // ✅ 1 minute
const MAX_BONUS_COINS = 4;
const processBonusUpdates = async (req) => {
  const now = Date.now();
  const thresholdTime = new Date(now - BONUS_INTERVAL_MS);
  // Find users who are eligible for bonus coins
  const users = await User_1.default.find({
    lives: { $lt: MAX_BONUS_COINS },
    lastBonusTime: { $lte: thresholdTime },
    fcmToken: { $exists: true, $ne: null },
  });
  console.log(
    'Eligible users:',
    users.map((u) => u.uid),
  );
  for (const user of users) {
    let lastBonus = user.lastBonusTime ? user.lastBonusTime.getTime() : 0;
    let lives = user.lives || 0;
    let coinsAdded = 0;
    while (now - lastBonus >= BONUS_INTERVAL_MS && lives < MAX_BONUS_COINS) {
      lives += 1;
      coinsAdded += 1;
      lastBonus += BONUS_INTERVAL_MS;
    }
    if (coinsAdded > 0) {
      user.lives = lives;
      user.lastBonusTime = new Date(lastBonus);
      await user.save();
      // Optional: Notify via socket if online
      if (req && typeof req.sendToUser === 'function') {
        req.sendToUser(user.uid, {
          type: 'BONUS_UPDATE',
          data: {
            lives: user.lives,
            lastBonusTime: user.lastBonusTime,
          },
        });
      }
      // Optional: Push notification
      await (0, pushNotifications_1.sendPushNotification)(
        user.uid,
        `✨ You've Got Bonus Life!`,
        `You've earned 1 bonus life! Don't let it go to waste!`,
        { type: 'BONUS_AVAILABLE' },
      );
    }
  }
};
exports.processBonusUpdates = processBonusUpdates;
