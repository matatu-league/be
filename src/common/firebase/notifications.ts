/**
 * ✅ ONE-SIGNAL NOTIFICATION SERVICE (FULL VERSION)
 * Targets users via MongoDB _id using include_external_user_ids
 */
// @ts-nocheck
import axios from 'axios';
import { Model } from 'mongoose';
import { clients } from '../../matatu/websocket/state';
import { GameStake } from '../../matatu/websocket/types';

// ═══════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════
const ONE_SIGNAL_APP_ID = "1e295b7f-4155-404d-8d2f-3e5dc337b866";
const REST_API_KEY = "os_v2_app_dyuvw72bkvae3djphzo4gn5ym3xh2hnvcbpuxm42yt2q3dpcufjitx2jkgua6txuuuo4xe55hknsgh2dekpoedx5krob22m5mbr6dxa";
const ONE_SIGNAL_API_URL = "https://onesignal.com/api/v1/notifications";

/**
 * ⚡️ ANDROID CHANNEL ID
 * UUID for the "general" channel. Must have Importance: Urgent.
 */
const ANDROID_CHANNEL_ID = "7360b7b0-2622-4ddd-9279-95c5a321c673"; 

/**
 * 🎨 ICON & SOUND CONFIGURATION
 * smallIcon: monochromatic resource in Android res/drawable
 * largeIcon: full-color resource in Android res/drawable
 * customSound: filename in Android res/raw (without extension)
 */
const DEFAULT_SMALL_ICON = "ic_stat_onesignal_default";
const DEFAULT_LARGE_ICON = "app_logo"; 
const DEFAULT_NOTIFICATION_SOUND = "notification_sound"; 
const GAME_REQUEST_SOUND = "game_invite_sound"; // Different sound for invites
// ═══════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════
// INTERFACES
// ═══════════════════════════════════════════════════════════

interface Prize {
  coins?: number;
  points?: number;
  range?: string;
}

interface Player {
  _id: string;
  username?: string;
  position: number;
  prize?: Prize;
  isAI?: boolean;
}

interface CongratsMessage {
  title: string;
  body: string;
}

interface PushNotificationParams {
  userIds: string[];
  type: string;
  title: string;
  body: string;
  data?: Record<string, any>;
  buttons?: Array<{id: string, text: string, icon?: string}>;
  image?: string;
  sound?: string;
}

interface NotificationResult {
  success: boolean;
  response?: any;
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
  bestOf?: number;
}

interface BalanceUpdateParams {
  userId: string;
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

// ═══════════════════════════════════════════════════════════
// CORE SENDER
// ═══════════════════════════════════════════════════════════

/**
 * CORE: Send push notification using OneSignal REST API
 * Targets users via 'include_external_user_ids' (Matches MongoDB _id)
 */
const sendPushNotification = async (
  { userIds, type, title, body, data = {}, buttons, image, sound }: PushNotificationParams
): Promise<NotificationResult> => {
  if (!userIds || userIds.length === 0) {
    return { success: false, error: 'No user IDs provided' };
  }

  try {
    const payload: any = {
      app_id: ONE_SIGNAL_APP_ID,
      include_external_user_ids: userIds,
      headings: { en: title || 'Notification' },
      contents: { en: body || '' },
      data: { ...data, type },
      
      // 🚀 HIGH PRIORITY FLAGS
      priority: 10,                 
      android_visibility: 1,        
      android_accent_color: "FFD700",
      android_channel_id: ANDROID_CHANNEL_ID,
      
      // ✅ CUSTOM SOUND: Uses provided sound or the default notification sound
      android_sound: sound || DEFAULT_NOTIFICATION_SOUND,     
      ttl: 3600,
      
      // 🎨 ICON CONFIGURATION
      small_icon: DEFAULT_SMALL_ICON,
      large_icon: DEFAULT_LARGE_ICON,
    };

    if (buttons && buttons.length > 0) {
      payload.buttons = buttons;
    }

    if (image) {
      payload.big_picture = image;
    }

    const response = await axios.post(
      ONE_SIGNAL_API_URL,
      payload,
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Basic ${REST_API_KEY}`
        }
      }
    );

    return { success: true, response: response.data };

  } catch (error: any) {
    console.error('❌ OneSignal Error:', error.response ? error.response.data : error.message);
    return { 
      success: false, 
      error: error.response ? JSON.stringify(error.response.data) : error.message 
    };
  }
};

// ═══════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════

/**
 * Generate congratulatory or motivational message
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
      body: `${name}, you finished #${position}. Keep practicing!`,
    };
  }

  if (position === 1) {
    return {
      title: '🏆 CHAMPION! 🏆',
      body: `Congratulations ${name}! You won ${prize?.coins?.toLocaleString() || 0} coins!`,
    };
  }

  return {
    title: '🎊 Congratulations! 🎊',
    body: `Well played ${name}! You finished #${position}.`,
  };
};

// ═══════════════════════════════════════════════════════════
// EXPORTED SERVICES
// ═══════════════════════════════════════════════════════════

/**
 * 1. Send game request notification
 * Uses GAME_REQUEST_SOUND for a distinct alert
 */
const sendGameRequestNotification = async (
  { _id, requestId, stake, gameType, tournamentId, bestOf }: GameRequestParams & { bestOf?: number },
  UserModel: Model<any>
): Promise<NotificationResult | undefined> => {
  try {
    // 🛡️ CHECK: Is the recipient active in the foreground?
    // If yes, we SKIP the push notification because they see the in-game modal.
    // If no (offline or background), we SEND the push.
    const client = clients.get(_id);
    if (client && client.isForeground === true) {
        console.log(`[Notification] User ${_id} is in Foreground. Skipping push.`);
        return;
    }

    const user = (await UserModel.findById(_id)) as UserDocument | null;
    if (user?.isAI || !user) return;

    const isBattle = Boolean(tournamentId);
    let title: string;
    let body: string;

    // ✅ LOGIC: Custom Text for Battles/Tournaments
    if (isBattle) {
        title = `⚔️ ${stake?.amount}/- Battle Invite`;
        // Format: "User wants to join your battle ground! Best of 3"
        // Or generic: "User challenges you to a Best of 3 match!"
        const rounds = bestOf || 3;
        body = `${user.username} challenges you to a Best of ${rounds} match!`;
    } else {
        // Normal Games
        title = `${stake?.amount ? stake.amount + '/-' : 'Free'} Challenge`;
        body = `${user.username} just challenged you.`;
    }

    return await sendPushNotification({
      userIds: [user._id.toString()],
      type: 'GAME_REQUEST',
      title,
      body,
      // ✅ Specific sound for game requests
      sound: GAME_REQUEST_SOUND, 
      buttons: [
        { id: "accept_invite", text: "Accept", icon: "ic_stat_onesignal_default" },
        { id: "decline_invite", text: "Decline", icon: "ic_stat_onesignal_default" }
      ],
      data: {
        type: 'GAME_REQUEST',
        requestId,
        stake: stake?.amount?.toString() || '0',
        hostName: user.username,
        isBattle: isBattle.toString()
      },
    });
  } catch (error: any) {
    console.error('Error sending game request:', error.message);
    throw error;
  }
};

/**
 * 2. Send account balance update notification
 */
const sendBalanceUpdateNotification = async (
  { userId, newBalance }: BalanceUpdateParams,
  UserModel?: Model<any>
): Promise<NotificationResult> => {
  const client = clients.get(userId);
  if (client && client.isForeground === true) return;

  return await sendPushNotification({
    userIds: [userId],
    type: 'BALANCE_UPDATE',
    title: '💰 Balance Update',
    body: `Your new balance is ${newBalance.toLocaleString()} points.`,
    data: { newBalance: String(newBalance) },
  });
};

/**
 * 3. Send congratulatory notifications
 */
const sendCongratulatoryNotifications = async (
  players: Player[],
  UserModel: Model<any> 
): Promise<SendCongratulatoryResult> => {
  if (!players.length) return { sent: 0, failed: 0, results: [] };

  const results: any[] = [];
  let sentCount = 0;
  
  for (const player of players) {
    if (player.isAI) continue;
    
    // Skip if active
    const client = clients.get(player._id.toString());
    if (client && client.isForeground === true) continue;

    const message = generateCongratsMessage(player);
    if (!message) continue;

    const result = await sendPushNotification({
      userIds: [player._id.toString()],
      type: 'PRIZE_CONGRATULATIONS',
      title: message.title,
      body: message.body,
      data: { position: player.position.toString(), coins: player.prize?.coins?.toString() || '0' },
    });

    if (result.success) sentCount++;
  }

  return { sent: sentCount, results };
};

/**
 * 4. Send game lost timeout notification
 */
const sendGameLostTimeoutNotification = async (
  user: GameLostTimeoutParams,
  stake: GameStake,
  UserModel: Model<any>
): Promise<NotificationResult> => {
  if (user.isAI) return { success: false, error: 'Bot user' };

  const targetId = user._id.toString();
  const client = clients.get(targetId);
  if (client && client.isForeground === true) return;

  return await sendPushNotification({
    userIds: [targetId],
    type: 'GAME_LOST_TIMEOUT',
    title: 'Game Lost ⏱️',
    body: `You lost ${stake.amount} due to timeout.`,
    data: { stake: stake.amount },
  });
};

/**
 * 5. Send transaction notification
 */
const sendTransactionNotification = async (
  userId: string,
  payload: TransactionPayload,
  UserModel: Model<any>
): Promise<void> => {
  try {
    const client = clients.get(userId);
    if (client?.ws) {
      client.ws.send(JSON.stringify({ type: 'TRANSACTION_COMPLETED', ...payload }));
      if (client.isForeground === true) return;
    }

    await sendPushNotification({
      userIds: [userId],
      type: payload.type,
      title: payload.title || 'Transaction Update',
      body: payload.message || 'Status updated',
      data: payload,
    });
  } catch (error) {
    console.error('Error sending transaction notification:', error);
  }
};

/**
 * 6. Send app update notification
 */
const sendAppUpdateNotification = async (
  { version, releaseNotes = 'Bug fixes.', isForced = false }: AppUpdateParams,
  UserModel: Model<any>
): Promise<BulkNotificationResult> => {
  const users = await UserModel.find({ isAI: { $ne: true } }).select('_id');
  const userIds = users.map((u: any) => u._id.toString());
  if (userIds.length === 0) return { totalUsers: 0, sent: 0 };

  const BATCH_SIZE = 2000;
  let sentCount = 0;

  for (let i = 0; i < userIds.length; i += BATCH_SIZE) {
    const result = await sendPushNotification({
      userIds: userIds.slice(i, i + BATCH_SIZE),
      type: 'APP_UPDATE',
      title: isForced ? '🚨 Update Required' : '🎉 New Version!',
      body: `Version ${version} is available.`,
      data: { version, isForced: isForced.toString() }
    });
    if (result.success) sentCount += BATCH_SIZE;
  }

  return { totalUsers: userIds.length, sent: sentCount };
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