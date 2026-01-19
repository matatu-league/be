// @ts-nocheck
import admin from 'firebase-admin';
import { Model } from 'mongoose'; // ✅ Import Model type
import { clients } from '../../matatu/websocket/state';
import { WebSocketMessageType } from '../types/messageTypes';
import { GameStake } from '../../matatu/websocket/types';

// Types and Interfaces
interface Prize {
  coins?: number;
  points?: number;
  range?: string;
}

interface Player {
  _id: string;
  username?: string;
  fcmToken?: string;
  position: number;
  prize?: Prize;
  isAI?: boolean;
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
  _id: string;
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
  _id: string;
  isAI: boolean;
}

interface TransactionPayload {
  type: string;
  title?: string;
  message?: string;
  [key: string]: any;
}

interface UserDocument {
  _id: string;
  username: string;
  fcmToken?: string;
  avatar?: string;
  isAI?: boolean; 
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
    _id: string;
    error: string;
  }>;
}

/**
 * CRITICAL: Send push notification using DATA payload ONLY
 * ✅ UPDATED: Accepts UserModel to perform token cleanup
 */
const sendPushNotification = async (
  { token, type, title, body, data = {} }: PushNotificationParams,
  UserModel?: Model<any> // Optional to avoid breaking calls where cleanup isn't critical
): Promise<NotificationResult> => {
  if (!token || token) {
    return { success: false, error: 'No token provided' };
  }

  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData: Record<string, string> = {};

    stringifiedData.title = title || 'Notification';
    stringifiedData.body = body || '';

    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        stringifiedData[key] =
          typeof value === 'string' ? value : JSON.stringify(value);
      }
    });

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

    // Clean up invalid tokens IF UserModel is provided
    if (
      UserModel && 
      (error.code === 'messaging/invalid-argument' ||
      error.code === 'messaging/registration-token-not-registered')
    ) {
      try {
        await UserModel.updateOne({ fcmToken: token }, { $unset: { fcmToken: '' } });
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

  if (position <= 10) {
    const reward = prize?.coins
      ? `${prize.coins.toLocaleString()} coins`
      : `${prize?.points || 0} points`;
    return {
      title: '🎯 TOP 10 FINISH! 🎯',
      body: `Great job ${name}! You finished #${position} and earned ${reward}! Keep up the great work!`,
    };
  }

  if (position <= 20) {
    const reward = prize?.coins
      ? `${prize.coins.toLocaleString()} coins`
      : `${prize?.points || 0} points`;
    return {
      title: '⭐ TOP 20 ACHIEVER! ⭐',
      body: `Congratulations ${name}! Position #${position} earned you ${reward}! You're among the elite players!`,
    };
  }

  if (position <= 50 && (prize.coins || prize.points)) {
    const reward = prize.coins
      ? `${prize.coins.toLocaleString()} coins`
      : `${prize.points || 0} points`;
    return {
      title: '🎊 CONGRATULATIONS! 🎊',
      body: `Well played ${name}! You finished #${position} and earned ${reward}! Thank you for participating!`,
    };
  }

  return {
    title: '💪 Keep Pushing!',
    body: `${name}, you finished #${position}. Keep practicing - you'll get there!`,
  };
};

/**
 * Send congratulatory notifications to multiple players
 * ✅ UPDATED: Accepts UserModel
 */
const sendCongratulatoryNotifications = async (
  players: Player[],
  UserModel: Model<any>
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
      if (player.isAI || !player.fcmToken) {
        return {
          player: player.username,
          success: false,
          reason: player.isAI ? 'AI Player' : 'No FCM token',
        };
      }

      try {
        const message = generateCongratsMessage(player);

        if (!message) {
          return {
            player: player.username,
            success: false,
            reason: 'No message generated',
          };
        }

        const { title, body } = message;

        const client = clients.get(player._id);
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

        // ✅ Pass UserModel for potential token cleanup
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
        }, UserModel);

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
 * ✅ UPDATED: Requires UserModel
 */
const sendGameRequestNotification = async (
  { _id, requestId, stake, gameType, tournamentId, bestOf }: GameRequestParams & { bestOf?: number },
  UserModel: Model<any>
): Promise<NotificationResult | undefined> => {
  return;
  try {
    // ✅ Use injected UserModel
    const user = (await UserModel.findById(_id)) as UserDocument | null;

    console.log('Sending game request notification to user:', _id);

    if (user?.isAI) {
      console.log('Skipping notification for bot user');
      return;
    }

    if (!user || !user.fcmToken) {
      console.warn(_id, 'User not found or FCM token missing');
      return;
    }

    const isBattle = Boolean(tournamentId);
    const isPublic = isBattle && !bestOf; 

    let title: string;
    let body: string;

    if (isPublic) {
      title = `${stake.amount}/- Public Battle`;
      body = `${user.username} started a public match.`;
    } else if (isBattle) {
      title = `${stake.amount}/- Private Battle (Best of ${bestOf})`;
      body = `${user.username} invited you to a private battle.`;
    } else {
      title = `${stake.amount ? stake.amount + '/-' : 'Free'} Challenge`;
      body = `${user.username} just challenged you. Ready to play?`;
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
        stake: stake.amount?.toString() || '0',
        bestOf: bestOf?.toString() || '',
        isPublic: isPublic ? 'true' : 'false',
        requestId,
        user: JSON.stringify({
          username: user.username,
          _id: user._id,
          avatar: user.avatar || '',
        }),
      },
    }, UserModel);
  } catch (error: any) {
    console.error('Error sending game request notification:', error.message);
    throw error;
  }
};

/**
 * 2. Send account balance update notification
 * ✅ UPDATED: Accepts optional UserModel for cleanup
 */
const sendBalanceUpdateNotification = async (
  { token, newBalance }: BalanceUpdateParams,
  UserModel?: Model<any>
): Promise<NotificationResult> => {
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
    }, UserModel);
  } catch (error: any) {
    console.error('Error sending balance update notification:', error.message);
    throw error;
  }
};

/**
 * 4. Send game lost timeout notification
 * ✅ UPDATED: Requires UserModel
 */
const sendGameLostTimeoutNotification = async (
  user: GameLostTimeoutParams,
  stake: GameStake,
  UserModel: Model<any>
): Promise<NotificationResult> => {
  try {
    if (user.isAI) {
      return { success: false, error: 'Bot user' };
    }

    // ✅ Use injected UserModel
    const foundUser = (await UserModel.findById(user._id)) as UserDocument | null;

    if (!foundUser || !foundUser.fcmToken) {
      return { success: false, error: 'User not found or no FCM token' };
    }

    return await sendPushNotification({
      type: 'GAME_LOST_TIMEOUT',
      title: 'Game Lost ⏱️',
      body: `You lost ${stake.amount} due to timeout`,
      token: foundUser.fcmToken,
      data: {
        type: 'GAME_LOST_TIMEOUT',
        stake: stake.amount,
        timestamp: new Date().toISOString(),
      },
    }, UserModel);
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
 * ✅ UPDATED: Requires UserModel
 */
const sendTransactionNotification = async (
  userId: string,
  payload: TransactionPayload,
  UserModel: Model<any>
): Promise<void> => {
  try {
    // ✅ Use injected UserModel
    const user = (await UserModel.findOne({ _id: userId })) as UserDocument | null;

    if (!user) {
      console.log('User not found for transaction notification');
      return;
    }

    const client = clients.get(userId);

    if (client?.ws) {
      client.ws.send(
        JSON.stringify({
          type: 'TRANSACTION_COMPLETED',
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
      }, UserModel);
    }
  } catch (error: any) {
    console.error('Error sending transaction notification:', error);
    throw error;
  }
};

/**
 * 6. Send app update notification to multiple users
 * ✅ UPDATED: Requires UserModel
 */
const sendAppUpdateNotification = async (
  { version, releaseNotes = 'Bug fixes and performance improvements', isForced = false, platform = 'both' }: AppUpdateParams,
  UserModel: Model<any>
): Promise<BulkNotificationResult> => {
  console.log(
    `🚀 Sending app update notifications for version ${version} (Platform: ${platform})...`,
  );

  const errors: Array<{ _id: string; error: string }> = [];
  let sentCount = 0;
  let failedCount = 0;

  try {
    const query: any = {
      fcmToken: { $exists: true, $ne: null },
      isAI: { $ne: true },
    };

    if (platform !== 'both') {
      query.platform = platform;
    }

    // ✅ Use injected UserModel
    const users = (await UserModel.find(query).select(
      '_id fcmToken username isAI',
    )) as UserDocument[];

    console.log(`Found ${users.length} users to notify`);

    if (users.length === 0) {
      return { totalUsers: 0, sent: 0, failed: 0, errors: [] };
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
          }, UserModel); // ✅ Pass model

          if (result.success) {
            sentCount++;
          } else {
            failedCount++;
            if (result.error) {
              errors.push({ _id: user._id, error: result.error });
            }
          }

          return result;
        } catch (error: any) {
          failedCount++;
          errors.push({
            _id: user._id,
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
  sendGameLostTimeoutNotification,
  sendTransactionNotification,
  sendCongratulatoryNotifications,
  sendAppUpdateNotification,
};