const admin = require('firebase-admin');
const { sendPushNotification } = require('../utils/pushNotifications');
const { default: User } = require('../models/User');

// 1. Game Request
const sendGameRequestNotification = async ({ uid, requestId, stake }) => {
  if (user.uid.match('ai_bot')) {
    return;
  }
  const user = await User.findOne({ uid });
  if (!user || !user.fcmToken) {
    throw new Error('User not found or FCM token missing');
  }

  return sendPushNotification({
    type: 'GAME_REQUEST',
    title: `For ${stake} ₡, 🆚 ${user.username}`,
    body: `Tap to accept and prove who's the boss.`,
    token: user.fcmToken,
    data: {
      type: 'GAME_REQUEST',
      stake: stake,
      requestId,
      user: {
        username: user.username,
        uid: user.uid,
        avatar: user.avatar,
      },
    },
  });
};

// 2. Account Balance Update
const sendBalanceUpdateNotification = ({ token, newBalance }) =>
  sendPushNotification(token, {
    title: 'Account Update',
    body: `Your new balance is ${newBalance} points.`,
    data: {
      type: 'BALANCE_UPDATE',
      newBalance: String(newBalance),
    },
  });

// 3. Bonus Amount Update
const sendBonusNotification = async (uid) => {
  if (uid.match('ai_bot')) {
    return;
  }
  const user = await User.findOne({ uid });
  if (!user || !user.fcmToken) {
    throw new Error('User not found or FCM token missing');
  }
  return sendPushNotification({
    type: 'LIVES_UPDATE',
    title: '+1 Life!',
    body: `Your revival is here—get back in and win!`,
    token: user.fcmToken,
    data: {
      type: 'LIVES_UPDATE',
      stake: user.lives,
    },
  });
};

// 4. Game Lost Due to Timeout
const sendGameLostTimeoutNotification = async ({ uid, stake }) => {
  if (uid.match('ai_bot')) {
    return;
  }

  const user = await User.findOne({ uid });

  if (!user || !user.fcmToken) {
    throw new Error('User not found or FCM token missing');
  }

  return sendPushNotification({
    type: 'GAME_LOST_TIMEOUT',
    title: 'Game Lost ⏱️',
    body: `You lost the game due to timeout`,
    token: user.fcmToken,
    data: {
      type: 'GAME_LOST_TIMEOUT',
      stake: String(stake),
    },
  });
};

module.exports = {
  sendGameRequestNotification,
  sendBalanceUpdateNotification,
  sendBonusNotification,
  sendGameLostTimeoutNotification,
};
