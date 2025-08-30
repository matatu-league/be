const admin = require('firebase-admin');
const { default: User } = require('../models/User');
const { clients } = require('../websocket/state');
const { WebSocketMessageType } = require('../types/messageTypes');

const sendPushNotification = async ({ token, type, title, body, data = {} })=> {
  if (!token) return;
  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData = {};

    // Add the type
    stringifiedData.type = type;

    // Convert all other data properties to strings
    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        stringifiedData[key] =
          typeof value === 'string' ? value : JSON.stringify(value);
      }
    });

    const message = {
      notification: {
        title: title || 'Notification',
        body: body || '',
      },
      data: stringifiedData,
      token,
    };

    const response = await admin.messaging().send(message);
    console.log('Push notification sent successfully:', response);
    return { success: true, response };
  } catch (error) {
    console.error('Error sending push notification:', error.message);

    if (
      error.code === 'messaging/invalid-argument' ||
      error.code === 'messaging/registration-token-not-registered'
    ) {
      // Clean up invalid token
      await User.updateOne({ fcmToken: token }, { $unset: { fcmToken: "" } });
      console.log(`Removed invalid FCM token: ${token}`);
    }

    return { success: false, error: error.message };
  }
}


// 🎉 Generate congratulatory message based on position and prizes
const generateCongratsMessage = (
  player,
) => {
  const { position, prize, username } = player;
  const name = username || 'Champion';

  // Top 3 positions get special messages
  if (position === 1) {
    return {
      title: '🏆 CHAMPION! 🏆',
      body: `Congratulations ${name}! You've claimed 1st place and won ${
        prize?.coins?.toLocaleString() || 0
      } coins! You're the ultimate champion!`,
    };
  }

  if (position === 2) {
    return {
      title: '🥈 RUNNER-UP! 🥈',
      body: `Amazing work ${name}! 2nd place secured with ${
        prize?.coins?.toLocaleString() || 0
      } coins! You're a true competitor!`,
    };
  }

  if (position === 3) {
    return {
      title: '🥉 THIRD PLACE! 🥉',
      body: `Well done ${name}! 3rd place finish earns you ${
        prize?.coins?.toLocaleString() || 0
      } coins! Excellent performance!`,
    };
  }

  // Top 10 positions
  if (position <= 10) {
    const reward = prize?.coins
      ? `${prize.coins.toLocaleString()} coins`
      : `${prize?.points || 0} points`;
    return {
      title: '🎯 TOP 10 FINISH! 🎯',
      body: `Great job ${name}! You finished #${position} and earned ${reward}! Keep up the great work!`,
    };
  }

  // Top 20 positions
  if (position <= 20) {
    const reward = prize?.coins
      ? `${prize.coins.toLocaleString()} coins`
      : `${prize?.points || 0} points`;
    return {
      title: '⭐ TOP 20 ACHIEVER! ⭐',
      body: `Congratulations ${name}! Position #${position} earned you ${reward}! You're among the elite players!`,
    };
  }

  // Default message for other positions
  const reward = prize?.coins
    ? `${prize.coins.toLocaleString()} coins`
    : `${prize?.points || 0} points`;
  return {
    title: '🎊 CONGRATULATIONS! 🎊',
    body: `Well played ${name}! You finished #${position} and earned ${reward}! Thank you for participating!`,
  };
};

const sendCongratulatoryNotifications = async (
  players,
)=>{
  if (!players.length) {
    console.log('No players to notify');
    return { sent: 0, failed: 0, results: [] };
  }

  console.log(
    `🚀 Sending congratulatory notifications to ${players.length} players...`,
  );

  const results = [];
  let sentCount = 0;
  let failedCount = 0;

  // Send notifications concurrently (in batches to avoid overwhelming the service)
  const batchSize = 10;
  for (let i = 0; i < players.length; i += batchSize) {
    const batch = players.slice(i, i + batchSize);

    const batchPromises = batch.map(async (player) => {
      // Skip if user doesn't have FCM token
      if (!player.fcmToken) {
        console.log(`Skipping ${player.username || player._id} - No FCM token`);
        return {
          player: player.username,
          success: false,
          reason: 'No FCM token',
        };
      }

      try {
        const { title, body } = generateCongratsMessage(player);

        const client = clients.get(player.uid);

        if (client?.ws) {
          client.ws.send(
            JSON.stringify({
              type: 'LIVES_UPDATE',
            }),
          );
        }
        await sendPushNotification({
          token: player.fcmToken,
          type: 'PRIZE_CONGRATULATIONS',
          title,
          body,
          data: {
            position: player.position.toString(),
            coins: player.prize?.coins?.toString() || '0',
            points: player.prize?.points?.toString() || '0',
            range: player.prize?.range || '',
            userId: player._id.toString(),
            timestamp: new Date().toISOString(),
          },
        });
      } catch (error) {
 
        console.error(
          `Error sending to ${player.username || player._id}:`,
          error,
        );
      }
    });

    // Wait for batch to complete before processing next batch
    const batchResults = await Promise.allSettled(batchPromises);
    results.push(
      ...batchResults.map((r) =>
        r.status === 'fulfilled'
          ? r.value
          : { success: false, error: 'Promise rejected' },
      ),
    );

    // Small delay between batches to avoid rate limiting
    if (i + batchSize < players.length) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  console.log(
    `📊 Notification Summary: ${sentCount} sent, ${failedCount} failed`,
  );

  return {
    sent: sentCount,
    failed: failedCount,
    results,
  };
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
  sendPushNotification({
    title: 'Account Update',
    body: `Your new balance is ${newBalance} points.`,
    token: token,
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

  const client = clients.get(user.uid);

  if (client?.ws) {
    client.ws.send(
      JSON.stringify({
        type: 'LIVES_UPDATE',
      }),
    );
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

const sendTransactionNotification = async (userId, payload) => {
  const user = await User.findOne({ uid: userId });
  if (user) {
    const client = clients.get(user.uid);
    if (payload.type === WebSocketMessageType.TRANSACTION_COMPLETED) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
        }),
      );
    }

    await sendPushNotification({
      token: user.fcmToken,
      title: payload.title || 'Transaction Update',
      body: payload.message || 'Your transaction status has changed',
      data: payload,
    });
  }
};

module.exports = {
  sendGameRequestNotification,
  sendBalanceUpdateNotification,
  sendBonusNotification,
  sendGameLostTimeoutNotification,
  sendTransactionNotification,
  sendCongratulatoryNotifications
};
