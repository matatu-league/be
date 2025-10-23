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

/**
 * CRITICAL: Send push notification using DATA payload ONLY
 * NO notification object - this prevents Firebase default messaging from displaying
 * The app (Notifee) will handle ALL notification display
 */
const sendPushNotification = async ({
  token,
  type,
  title,
  body,
  data = {},
}: PushNotificationParams): Promise<NotificationResult> => {
  if (!token) {
    return { success: false, error: 'No token provided' };
  }

  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData: Record<string, string> = {};

    // Add notification content to data payload
    // stringifiedData.type = type;
    stringifiedData.title = title || 'Notification';
    stringifiedData.body = body || '';

    console.log('===========data', stringifiedData, data);

    // Convert all other data properties to strings
    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        stringifiedData[key] =
          typeof value === 'string' ? value : JSON.stringify(value);
      }
    });

    // CRITICAL: Only send data payload, NO notification object
    // This ensures Firebase doesn't auto-display and only Notifee handles it
    const message: admin.messaging.Message = {
      data: stringifiedData,
      token,
    };

    const response = await admin.messaging().send(message);
    console.log('✅ Push notification sent via data payload:', {
      type,
      token: token.substring(0, 20) + '...',
      response,
    });
    return { success: true, response };
  } catch (error: any) {
    console.error('❌ Error sending push notification:', error);

    // Clean up invalid tokens
    if (
      error.code === 'messaging/invalid-argument' ||
      error.code === 'messaging/registration-token-not-registered'
    ) {
      try {
        await User.updateOne({ fcmToken: token }, { $unset: { fcmToken: '' } });
        console.log('🧹 Cleaned up invalid FCM token');
      } catch (updateError) {
        console.error('Error cleaning up token:', updateError);
      }
    }

    return { success: false, error: error.message };
  }
};

/**
 * Generate congratulatory or motivational message based on position and prizes
 */
const generateCongratsMessage = (player: Player): CongratsMessage | null => {
  const { position, prize, username } = player;
  const name = username || 'Champion';

  // If no prize, send motivational message instead
  if (
    !prize ||
    (prize.coins === 0 && prize.points === 0) ||
    (!prize.coins && !prize.points)
  ) {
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

/**
 * Send congratulatory notifications to multiple players
 */
const sendCongratulatoryNotifications = async (
  players: Player[],
): Promise<SendCongratulatoryResult> => {
  if (!players.length) {
    console.log('No players to notify');
    return { sent: 0, failed: 0, results: [] };
  }

  console.log(
    `🚀 Sending congratulatory notifications to ${players.length} players...`,
  );

  const results: Array<{
    player?: string;
    success: boolean;
    reason?: string;
    error?: string;
  }> = [];
  let sentCount = 0;
  let failedCount = 0;

  const batchSize = 10;
  for (let i = 0; i < players.length; i += batchSize) {
    const batch = players.slice(i, i + batchSize);

    const batchPromises = batch.map(async (player) => {
      if (!player.fcmToken) {
        console.log(
          `⚠️ Skipping ${player.username || player._id} - No FCM token`,
        );
        return {
          player: player.username,
          success: false,
          reason: 'No FCM token',
        };
      }

      try {
        const message = generateCongratsMessage(player);

        if (!message) {
          console.log(
            `⚠️ Skipping ${
              player.username || player._id
            } - No message generated`,
          );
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
              type: 'TOURNAMENT_RESULT',
              position: player.position,
              prize: player.prize,
            }),
          );
        }

        const notificationType =
          !player.prize ||
          (player.prize.coins === 0 && player.prize.points === 0) ||
          (!player.prize.coins && !player.prize.points)
            ? 'MOTIVATIONAL_MESSAGE'
            : 'PRIZE_CONGRATULATIONS';

        const result = await sendPushNotification({
          token: player.fcmToken,
          type: notificationType,
          title,
          body,
          data: {
            type: notificationType,
            position: player.position.toString(),
            coins: player.prize?.coins?.toString() || '0',
            points: player.prize?.points?.toString() || '0',
            range: player.prize?.range || '',
            userId: player._id.toString(),
            timestamp: new Date().toISOString(),
          },
        });

        if (result.success) {
          sentCount++;
          return {
            player: player.username,
            success: true,
          };
        } else {
          failedCount++;
          return {
            player: player.username,
            success: false,
            error: result.error,
          };
        }
      } catch (error: any) {
        failedCount++;
        console.error(
          `❌ Error sending to ${player.username || player._id}:`,
          error,
        );
        return {
          player: player.username,
          success: false,
          error: error.message,
        };
      }
    });

    const batchResults = await Promise.allSettled(batchPromises);
    results.push(
      ...batchResults.map((r) =>
        r.status === 'fulfilled'
          ? r.value
          : { success: false, error: 'Promise rejected' },
      ),
    );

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
};

/**
 * 1. Send game request notification
 */
const sendGameRequestNotification = async ({
  uid,
  requestId,
  stake,
  gameType,
  tournamentId,
  bestOf,
}: GameRequestParams & { bestOf?: number }): Promise<
  NotificationResult | undefined
> => {
  try {
    const user = (await User.findOne({ uid })) as UserDocument | null;

    if (user?.uid.match('ai_bot')) {
      console.log('Skipping notification for bot user');
      return;
    }

    if (!user || !user.fcmToken) {
      console.warn(uid, 'User not found or FCM token missing');
      return;
    }

    const isBattle = Boolean(tournamentId);
    const isPublic = isBattle && !bestOf; // <-- public if tournamentId exists but bestOf missing

    let title: string;
    let body: string;

    if (isPublic) {
      // PUBLIC TOURNAMENT
      title = `₵${stake} public battle by ${user.username}`;
      body = 'Join now and compete with players from everywhere.';
    } else if (isBattle) {
      // PRIVATE BATTLE
      title = `${user.username} invites you to a ₵${stake} battle (Best of ${bestOf})`;
      body = 'Tap to join and see who dominates the series.';
    } else {
      // DIRECT CHALLENGE
      title = `₵${stake} challenge from ${user.username}`;
      body = 'Tap to accept and prove who’s the boss.';
    }

    return await sendPushNotification({
      type: 'GAME_REQUEST',
      title,
      body,
      token: user.fcmToken,
      data: {
        type: 'GAME_REQUEST',
        gameType,
        tournamentId: tournamentId || '',
        stake: stake?.toString() || '0',
        bestOf: bestOf?.toString() || '',
        isPublic: isPublic ? 'true' : 'false',
        requestId,
        user: JSON.stringify({
          username: user.username,
          uid: user.uid,
          avatar: user.avatar || '',
        }),
      },
    });
  } catch (error: any) {
    console.error('Error sending game request notification:', error.message);
    throw error;
  }
};

/**
 * 2. Send account balance update notification
 */
const sendBalanceUpdateNotification = async ({
  token,
  newBalance,
}: BalanceUpdateParams): Promise<NotificationResult> => {
  try {
    return await sendPushNotification({
      type: 'BALANCE_UPDATE',
      title: 'Account Update',
      body: `Your new balance is ${newBalance} points.`,
      token,
      data: {
        type: 'BALANCE_UPDATE',
        newBalance: String(newBalance),
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    console.error('Error sending balance update notification:', error.message);
    throw error;
  }
};

/**
 * 3. Send bonus/lives update notification
 */
const sendBonusNotification = async (
  uid: string,
): Promise<NotificationResult | undefined> => {
  try {
    if (uid.match('ai_bot')) {
      console.log('Skipping bonus notification for bot user');
      return;
    }

    const user = (await User.findOne({ uid })) as UserDocument | null;

    if (!user || !user.fcmToken) {
      console.log('User not found or FCM token missing');
      return;
    }

    // Update client in real time if connected via WebSocket
    const client = clients.get(user.uid);
    if (client?.ws) {
      client.ws.send(
        JSON.stringify({
          type: 'LIVES_UPDATE',
          lives: user.lives || 0,
        }),
      );
    }

    // Updated title and body for full lives restoration
    const title = 'Your lives are fully restored!';
    const body = 'You’re back to full strength — jump in and play now.';

    return await sendPushNotification({
      type: 'LIVES_UPDATE',
      title,
      body,
      token: user.fcmToken,
      data: {
        type: 'LIVES_UPDATE',
        lives: (user.lives || 0).toString(),
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    console.error('Error sending bonus notification:', error.message);
    throw error;
  }
};

/**
 * 4. Send game lost timeout notification
 */
const sendGameLostTimeoutNotification = async ({
  uid,
  stake,
}: GameLostTimeoutParams): Promise<NotificationResult> => {
  try {
    if (uid.match('ai_bot')) {
      return { success: false, error: 'Bot user' };
    }

    const user = (await User.findOne({ uid })) as UserDocument | null;

    if (!user || !user.fcmToken) {
      throw new Error('User not found or FCM token missing');
    }

    return await sendPushNotification({
      type: 'GAME_LOST_TIMEOUT',
      title: 'Game Lost ⏱️',
      body: `You lost ₡${stake.amount} due to timeout`,
      token: user.fcmToken,
      data: {
        type: 'GAME_LOST_TIMEOUT',
        stake: stake.amount,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    console.error(
      'Error sending game lost timeout notification:',
      error.message,
    );
    throw error;
  }
};

/**
 * 5. Send transaction notification
 */
const sendTransactionNotification = async (
  userId: string,
  payload: TransactionPayload,
): Promise<void> => {
  try {
    const user = (await User.findOne({ uid: userId })) as UserDocument | null;

    if (!user) {
      console.log('User not found for transaction notification');
      return;
    }

    const client = clients.get(user.uid);
    if (client?.ws) {
      client.ws.send(
        JSON.stringify({
          type: payload.type,
          ...payload,
        }),
      );
    }

    if (user.fcmToken) {
      await sendPushNotification({
        token: user.fcmToken,
        type: payload.type,
        title: payload.title || 'Transaction Update',
        body: payload.message || 'Your transaction status has changed',
        data: {
          ...payload,
          type: payload.type,
          timestamp: new Date().toISOString(),
        },
      });
    }
  } catch (error: any) {
    console.error('Error sending transaction notification:', error);
    throw error;
  }
};

/**
 * 6. Send app update notification to multiple users
 */
const sendAppUpdateNotification = async ({
  version,
  releaseNotes = 'Bug fixes and performance improvements',
  isForced = false,
  platform = 'both',
}: AppUpdateParams): Promise<BulkNotificationResult> => {
  console.log(
    `🚀 Sending app update notifications for version ${version} (Platform: ${platform})...`,
  );

  const errors: Array<{ uid: string; error: string }> = [];
  let sentCount = 0;
  let failedCount = 0;

  try {
    const query: any = {
      fcmToken: { $exists: true, $ne: null },
      uid: { $not: /ai_bot/ },
    };

    if (platform !== 'both') {
      query.platform = platform;
    }

    const users = (await User.find(query).select(
      'uid fcmToken username',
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

    const title = isForced
      ? '🚨 Important Update Available'
      : '🎉 New Version Available!';

    const body = isForced
      ? `Version ${version} is now available. Please update to continue using the app.`
      : `Version ${version} is ready! ${releaseNotes}`;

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
              type: 'APP_UPDATE',
              version,
              releaseNotes,
              isForced: isForced.toString(),
              platform,
              updateUrl:
                platform === 'ios'
                  ? 'https://apps.apple.com/app/yourapp'
                  : 'https://play.google.com/store/apps/details?id=com.yourapp',
              timestamp: new Date().toISOString(),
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

      if (i + batchSize < users.length) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    console.log(
      `📊 App Update Notification Summary: ${sentCount} sent, ${failedCount} failed out of ${users.length} total users`,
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
  sendPushNotification,
  sendGameRequestNotification,
  sendBalanceUpdateNotification,
  sendBonusNotification,
  sendGameLostTimeoutNotification,
  sendTransactionNotification,
  sendCongratulatoryNotifications,
  sendAppUpdateNotification,
};
