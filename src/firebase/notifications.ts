import admin from 'firebase-admin';
import User from '../models/User';
import { clients } from '../websocket/state';
import { WebSocketMessageType } from '../types/messageTypes';
import { GameStake } from '../websocket/types';

// Types and Interfaces
interface Prize {
  coins?: number;
  points?: number;
  range?: string;
}

interface Player {
  _id: string;
  uid: string;
  username?: string;
  fcmToken?: string;
  position: number;
  prize?: Prize;
}

interface CongratsMessage {
  title: string;
  body: string;
}

interface PushNotificationParams {
  token: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, any>;
}

interface NotificationResult {
  success: boolean;
  response?: string;
  error?: string;
}

interface SendCongratulatoryResult {
  sent: number;
  failed: number;
  results: Array<{
    player?: string;
    success: boolean;
    reason?: string;
    error?: string;
  }>;
}

interface GameRequestParams {
  uid: string;
  requestId: string;
  stake?: GameStake;
  gameType: string;
  tournamentId?: string;
}

interface BalanceUpdateParams {
  token: string;
  newBalance: number;
}

interface GameLostTimeoutParams {
  uid: string;
  stake: GameStake;
}

interface TransactionPayload {
  type: string;
  title?: string;
  message?: string;
  [key: string]: any;
}

interface UserDocument {
  _id: string;
  uid: string;
  username: string;
  fcmToken?: string;
  avatar?: string;
  lives?: number;
}

interface AppUpdateParams {
  version: string;
  releaseNotes?: string;
  isForced?: boolean;
  platform?: 'ios' | 'android' | 'both';
}

interface BulkNotificationResult {
  totalUsers: number;
  sent: number;
  failed: number;
  errors: Array<{
    uid: string;
    error: string;
  }>;
}

// Send push notification via Firebase
const sendPushNotification = async ({
  token,
  type,
  title,
  body,
  data = {},
}: PushNotificationParams): Promise<NotificationResult> => {
  if (!token) return { success: false };

  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData: Record<string, string> = {};

    // Add the type
    stringifiedData.type = type;

    // Convert all other data properties to strings
    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        stringifiedData[key] =
          typeof value === 'string' ? value : JSON.stringify(value);
      }
    });

    const message: admin.messaging.Message = {
      notification: {
        title: title || 'Notification',
        body: body || '',
      },
      data: stringifiedData,
      token,
    };

    const response = await admin.messaging().send(message);
    return { success: true, response };
  } catch (error: any) {
    console.error('Error sending push notification:', error.message);

    if (
      error.code === 'messaging/invalid-argument' ||
      error.code === 'messaging/registration-token-not-registered'
    ) {
      // Clean up invalid token
      await User.updateOne({ fcmToken: token }, { $unset: { fcmToken: '' } });
    }

    return { success: false, error: error.message };
  }
};

// Generate congratulatory or motivational message based on position and prizes
const generateCongratsMessage = (player: Player): CongratsMessage | null => {
  const { position, prize, username } = player;
  const name = username || 'Champion';

  // If no prize, send motivational message instead
  if (!prize || (prize.coins === 0 && prize.points === 0) || (!prize.coins && !prize.points)) {
    return {
      title: '💪 Keep Pushing!',
      body: `${name}, you finished #${position}. Keep practicing - you'll get there!`,
    };
  }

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

  // Positions 21-50 get rewards and congratulations
  if (position <= 50 && (prize.coins || prize.points)) {
    const reward = prize.coins
      ? `${prize.coins.toLocaleString()} coins`
      : `${prize.points || 0} points`;
    return {
      title: '🎊 CONGRATULATIONS! 🎊',
      body: `Well played ${name}! You finished #${position} and earned ${reward}! Thank you for participating!`,
    };
  }

  // Default motivational message for positions beyond prize range
  return {
    title: '💪 Keep Pushing!',
    body: `${name}, you finished #${position}. Keep practicing - you'll get there!`,
  };
};

// Send congratulatory notifications to multiple players
const sendCongratulatoryNotifications = async (
  players: Player[]
): Promise<SendCongratulatoryResult> => {
  if (!players.length) {
    console.log('No players to notify');
    return { sent: 0, failed: 0, results: [] };
  }

  console.log(
    `🚀 Sending congratulatory notifications to ${players.length} players...`
  );

  const results: Array<{
    player?: string;
    success: boolean;
    reason?: string;
    error?: string;
  }> = [];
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
        const message = generateCongratsMessage(player);
        
        if (!message) {
          console.log(`Skipping notification for ${player.username || player._id} - No message generated`);
          return {
            player: player.username,
            success: false,
            reason: 'No message generated',
          };
        }

        const { title, body } = message;

        const client = clients.get(player.uid);

        if (client?.ws) {
          client.ws.send(
            JSON.stringify({
              type: 'LIVES_UPDATE',
            })
          );
        }

        const notificationType = (!player.prize || 
          (player.prize.coins === 0 && player.prize.points === 0) || 
          (!player.prize.coins && !player.prize.points))
          ? 'MOTIVATIONAL_MESSAGE'
          : 'PRIZE_CONGRATULATIONS';

        await sendPushNotification({
          token: player.fcmToken,
          type: notificationType,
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

        return {
          player: player.username,
          success: true,
        };
      } catch (error: any) {
        console.error(
          `Error sending to ${player.username || player._id}:`,
          error
        );
        return {
          player: player.username,
          success: false,
          error: error.message,
        };
      }
    });

    // Wait for batch to complete before processing next batch
    const batchResults = await Promise.allSettled(batchPromises);
    results.push(
      ...batchResults.map((r) =>
        r.status === 'fulfilled'
          ? r.value
          : { success: false, error: 'Promise rejected' }
      )
    );

    // Small delay between batches to avoid rate limiting
    if (i + batchSize < players.length) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  console.log(
    `📊 Notification Summary: ${sentCount} sent, ${failedCount} failed`
  );

  return {
    sent: sentCount,
    failed: failedCount,
    results,
  };
};

// 1. Game Request
const sendGameRequestNotification = async ({
  uid,
  requestId,
  stake,
  gameType,
  tournamentId,
}: GameRequestParams): Promise<NotificationResult | undefined> => {
  const user = (await User.findOne({ uid })) as UserDocument | null;

  if (user?.uid.match('ai_bot')) {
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
      gameType,
      tournamentId,
      stake: stake?.toString(),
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
const sendBalanceUpdateNotification = ({
  token,
  newBalance,
}: BalanceUpdateParams): Promise<NotificationResult> =>
  sendPushNotification({
    type: 'BALANCE_UPDATE',
    title: 'Account Update',
    body: `Your new balance is ${newBalance} points.`,
    token: token,
    data: {
      type: 'BALANCE_UPDATE',
      newBalance: String(newBalance),
    },
  });

// 3. Bonus Amount Update
const sendBonusNotification = async (
  uid: string
): Promise<NotificationResult | undefined> => {
  if (uid.match('ai_bot')) {
    return;
  }

  const user = (await User.findOne({ uid })) as UserDocument | null;

  if (!user || !user.fcmToken) {
    console.log('User not found or FCM token missing');
    return;
  }

  const client = clients.get(user.uid);

  if (client?.ws) {
    client.ws.send(
      JSON.stringify({
        type: 'LIVES_UPDATE',
      })
    );
  }

  return sendPushNotification({
    type: 'LIVES_UPDATE',
    title: '+1 Life!',
    body: `Your revival is here—get back in and win!`,
    token: user.fcmToken,
    data: {
      type: 'LIVES_UPDATE',
      stake: user.lives?.toString() || '0',
    },
  });
};

// 4. Game Lost Due to Timeout
const sendGameLostTimeoutNotification = async ({
  uid,
  stake,
}: GameLostTimeoutParams): Promise<NotificationResult> => {
  if (uid.match('ai_bot')) {
    return { success: false };
  }

  const user = (await User.findOne({ uid })) as UserDocument | null;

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

// 5. Transaction Notification
const sendTransactionNotification = async (
  userId: string,
  payload: TransactionPayload
): Promise<void> => {
  const user = (await User.findOne({ uid: userId })) as UserDocument | null;

  if (user) {
    const client = clients.get(user.uid);

    if (payload.type === WebSocketMessageType.TRANSACTION_COMPLETED) {
      client?.ws?.send(
        JSON.stringify({
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
        })
      );
    }

    await sendPushNotification({
      token: user.fcmToken || '',
      type: payload.type,
      title: payload.title || 'Transaction Update',
      body: payload.message || 'Your transaction status has changed',
      data: payload,
    });
  }
};

// 6. App Update Notification - NEW FUNCTION
const sendAppUpdateNotification = async ({
  version,
  releaseNotes = 'Bug fixes and performance improvements',
  isForced = false,
  platform = 'both',
}: AppUpdateParams): Promise<BulkNotificationResult> => {
  console.log(
    `🚀 Sending app update notifications for version ${version} (Platform: ${platform})...`
  );

  const errors: Array<{ uid: string; error: string }> = [];
  let sentCount = 0;
  let failedCount = 0;

  try {
    // Query users with FCM tokens, excluding bots
    const query: any = {
      fcmToken: { $exists: true, $ne: null },
      uid: { $not: /ai_bot/ },
    };

    // Add platform filter if specific platform is targeted
    if (platform !== 'both') {
      query.platform = platform;
    }

    const users = (await User.find(query).select(
      'uid fcmToken username'
    )) as UserDocument[];

    console.log(`Found ${users.length} users to notify`);

    if (users.length === 0) {
      return {
        totalUsers: 0,
        sent: 0,
        failed: 0,
        errors: [],
      };
    }

    // Prepare notification content
    const title = isForced
      ? '🚨 Important Update Available'
      : '🎉 New Version Available!';
    
    const body = isForced
      ? `Version ${version} is now available. Please update to continue using the app.`
      : `Version ${version} is ready! ${releaseNotes}`;

    // Process in batches to avoid rate limits
    const batchSize = 100;
    for (let i = 0; i < users.length; i += batchSize) {
      const batch = users.slice(i, i + batchSize);

      const batchPromises = batch.map(async (user) => {
        try {
          const result = await sendPushNotification({
            token: user.fcmToken!,
            type: 'APP_UPDATE',
            title,
            body,
            data: {
              version,
              releaseNotes,
              isForced: isForced.toString(),
              platform,
              updateUrl: platform === 'ios'
                ? 'https://apps.apple.com/app/yourapp'
                : 'https://play.google.com/store/apps/details?id=com.yourapp',
            },
          });

          if (result.success) {
            sentCount++;
          } else {
            failedCount++;
            if (result.error) {
              errors.push({ uid: user.uid, error: result.error });
            }
          }

          return result;
        } catch (error: any) {
          failedCount++;
          errors.push({
            uid: user.uid,
            error: error.message || 'Unknown error',
          });
          return { success: false, error: error.message };
        }
      });

      await Promise.allSettled(batchPromises);

      // Add delay between batches
      if (i + batchSize < users.length) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    console.log(
      `📊 App Update Notification Summary: ${sentCount} sent, ${failedCount} failed out of ${users.length} total users`
    );

    return {
      totalUsers: users.length,
      sent: sentCount,
      failed: failedCount,
      errors,
    };
  } catch (error: any) {
    console.error('Error sending app update notifications:', error);
    throw error;
  }
};

export {
  sendGameRequestNotification,
  sendBalanceUpdateNotification,
  sendBonusNotification,
  sendGameLostTimeoutNotification,
  sendTransactionNotification,
  sendCongratulatoryNotifications,
  sendAppUpdateNotification,
};