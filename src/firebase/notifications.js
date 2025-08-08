const admin = require('firebase-admin');
const { sendPushNotification } = require('../utils/pushNotifications');
const { default: User } = require('../models/User');

// const sendPushNotification = async (token, payload) => {
//   if (!token) throw new Error('No FCM token provided');

//   const message = {
//     token,
//     notification: {
//       title: payload.title,
//       body: payload.body,
//     },
//     data: payload.data || {},
//     android: {
//       priority: 'high',
//     },
//     apns: {
//       payload: {
//         aps: {
//           contentAvailable: true,
//         },
//       },
//     },
//   };

//   try {
//     const response = await admin.messaging().send(message);
//     console.log('✅ Push notification sent:', response);
//     return response;
//   } catch (error) {
//     console.error('❌ Failed to send push notification:', error);
//     throw error;
//   }
// };

// 1. Game Request
const sendGameRequestNotification = async ({ uid, requestId, stake }) => {
  const user = await User.findOne({ uid });

  if (!user || !user.fcmToken) {
    throw new Error('User not found or FCM token missing');
  }

  return sendPushNotification({
    type: 'GAME_REQUEST',
    title: `For ${stake}  &#8353;, 🆚 ${user.username}`,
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
const sendBonusNotification = ({ token, bonusAmount }) =>
  sendPushNotification(token, {
    title: 'Bonus Received!',
    body: `You just received a bonus of ${bonusAmount} points.`,
    data: {
      type: 'LIVES_UPDATE',
      bonusAmount: String(bonusAmount),
    },
  });

module.exports = {
  sendGameRequestNotification,
  sendBalanceUpdateNotification,
  sendBonusNotification,
};
