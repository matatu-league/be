const admin = require('firebase-admin');
const { default: User } = require('../models/User');


async function sendPushNotification({
  token,
  type,
  data = {},
}) {
  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData = {};

    // Add the type and channelId
    stringifiedData.type = type;
    // stringifiedData.channelId = getChannelIdForType(type);

    // Convert all other data properties to strings
    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        stringifiedData[key] =
          typeof value === 'string' ? value : JSON.stringify(value);
      }
    });

    const message = {
      data: stringifiedData, // Now this is properly typed as Record<string, string>
      token,
    };

    const response = await admin.messaging().send(message);
    console.log('Push notification sent successfully:', response);
    return { success: true, response };
  } catch (error) {
    if (error instanceof Error) {
      console.error('Error sending push notification:', error.message);
      return { success: false, error: error.message };
    }

    return { success: false, error: 'Unknown error occurred' };
  }
}


// 1. Game Request
const sendGameRequestNotification = async ({ uid, requestId, stake }) => {
  
  const user = await User.findOne({ uid });

  if (user.uid.match('ai_bot')) {
    return;
  }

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
