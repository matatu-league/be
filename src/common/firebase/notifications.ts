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
 */
const DEFAULT_SMALL_ICON = "ic_stat_onesignal_default";
const DEFAULT_LARGE_ICON = "app_logo"; 
const DEFAULT_NOTIFICATION_SOUND = "notification_sound"; 
const GAME_REQUEST_SOUND = "game_invite_sound"; 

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
  stake: any;
  gameType?: string;
  tournamentId?: string;
  senderUsername?: string;
  senderId?: string;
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
      priority: 10,                 
      android_visibility: 1,        
      android_channel_id: ANDROID_CHANNEL_ID,
      android_sound: sound || DEFAULT_NOTIFICATION_SOUND,     
      ttl: 3600,
      small_icon: DEFAULT_SMALL_ICON,
      large_icon: DEFAULT_LARGE_ICON,
    };

    if (buttons && buttons.length > 0) payload.buttons = buttons;
    if (image) payload.big_picture = image;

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

const generateCongratsMessage = (player: Player): CongratsMessage | null => {
  const { position, prize } = player;

  const coins = prize?.coins || 0;
  const points = prize?.points || 0;

  // 1. Fallback for players who didn't win any coins or points
  if (coins === 0 && points === 0) {
    return {
      title: '💪 Keep Pushing!',
      body: `You finished #${position}. Keep playing to win next time!`,
    };
  }

  // 2. Dynamically build the reward string based on what they actually won
  const rewards: string[] = [];
  if (coins > 0) rewards.push(`${coins.toLocaleString()} coins`);
  if (points > 0) rewards.push(`${points.toLocaleString()} points`);
  const rewardString = rewards.join(' and ');

  // 3. Determine the Title based on their exact position
  let title = '🎊 Congratulations! 🎊';
  if (position === 1) title = '🏆 CHAMPION! 🏆';

  // 4. Determine the body message
  let body = `Well played! You finished #${position} and won ${rewardString}!`;
  
  if (position === 1) {
    body = `Incredible! You finished 1st and won the grand prize of ${rewardString}!`;
  }

  return {
    title,
    body,
  };
};


// ═══════════════════════════════════════════════════════════
// EXPORTED SERVICES
// ═══════════════════════════════════════════════════════════

const sendGameRequestNotification = async (
  { _id, requestId, stake, gameType, tournamentId, bestOf, senderUsername }: GameRequestParams & { bestOf?: number },
  UserModel: Model<any>
): Promise<NotificationResult | undefined> => {
  try {
    const targetId = String(_id); // Force string
    
    // Check foreground status
    const client = clients.get(targetId);
    if (client && client.isForeground === true) {
      console.log(`User ${targetId} is foreground. Skipping Game Request Push.`);
      return;
    }

    const user = await UserModel.findById(targetId);
    if (user?.isAI || !user) return;

    const isBattle = Boolean(tournamentId);
    let title: string;
    let body: string;
    const displayName = senderUsername || 'Someone';

    if (isBattle) {
      title = `⚔️ ${stake?.amount}/- Battle Invite`;
      const rounds = bestOf || 3;
      body = `${displayName} challenges you to a Best of ${rounds} match!`;
    } else {
      title = `${stake?.amount ? stake.amount + '/-' : 'Free'} Challenge`;
      body = `${displayName} just challenged you.`;
    }

    return await sendPushNotification({
      userIds: [targetId],
      type: 'GAME_REQUEST',
      title,
      body,
      sound: GAME_REQUEST_SOUND, 
      buttons: [
        { id: "accept_request", text: "Accept", icon: "ic_stat_onesignal_default" },
        { id: "decline_request", text: "Decline", icon: "ic_stat_onesignal_default" }
      ],
      data: {
        type: 'GAME_REQUEST',
        requestId,
        stake: stake?.amount?.toString() || '0',
        hostName: displayName,
        isBattle: isBattle.toString()
      },
    });
  } catch (error: any) {
    console.error('Error sending game request:', error.message);
    throw error;
  }
};

const sendBalanceUpdateNotification = async ({ userId, newBalance }: BalanceUpdateParams): Promise<NotificationResult> => {
  const targetId = String(userId);
  
  // Check foreground status
  const client = clients.get(targetId);
  if (client && client.isForeground === true) return;

  return await sendPushNotification({
    userIds: [targetId],
    type: 'BALANCE_UPDATE',
    title: '💰 Balance Update',
    body: `Your new balance is ${newBalance.toLocaleString()} points.`,
    data: { newBalance: String(newBalance) },
  });
};

const sendCongratulatoryNotifications = async (players: Player[]): Promise<SendCongratulatoryResult> => {
  if (!players.length) return { sent: 0, failed: 0, results: [] };
  const results: any[] = [];
  let sentCount = 0;
  
  for (const player of players) {
    if (player.isAI) continue;
    const targetId = String(player._id);

    // Check foreground status
    const client = clients.get(targetId);
    if (client && client.isForeground === true) continue;

    const message = generateCongratsMessage(player);
    if (!message) continue;

    const result = await sendPushNotification({
      userIds: [targetId],
      type: 'PRIZE_CONGRATULATIONS',
      title: message.title,
      body: message.body,
      data: { position: player.position.toString(), coins: player.prize?.coins?.toString() || '0' },
    });
    if (result.success) sentCount++;
  }
  return { sent: sentCount, results };
};

const sendGameLostTimeoutNotification = async (user: GameLostTimeoutParams, stake: GameStake): Promise<NotificationResult> => {
  if (user.isAI) return { success: false, error: 'Bot user' };
  const targetId = String(user._id);

  // Check foreground status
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
 * ✅ UPDATED TRANSACTION NOTIFICATION
 * Handles WebSocket errors safely and checks foreground status
 */
const sendTransactionNotification = async (userId: string, payload: TransactionPayload): Promise<void> => {
  try {
    const targetId = String(userId); // Ensure String for OneSignal
    const client = clients.get(targetId);

    // 1. Try WebSocket first
    if (client?.ws) {
      try {
        client.ws.send(JSON.stringify({ type: 'TRANSACTION_COMPLETED', ...payload }));
        
        // If user is actively using the app, don't send Push
        if (client.isForeground === true) {
            console.log(`User ${targetId} is foreground. Skipping Transaction Push.`);
            return; 
        }
      } catch (wsError) {
        console.error("WS Send failed, falling back to Push:", wsError);
        // Do not return here; allow execution to proceed to Push Notification
      }
    }

    // 2. Send Push Notification (if WS failed or user is background)
    console.log(`Sending Transaction Push to ${targetId}`);
    
    await sendPushNotification({
      userIds: [targetId],
      type: payload.type,
      title: payload.title || 'Transaction Update',
      body: payload.message || 'Status updated',
      data: payload,
    });

  } catch (error) {
    console.error('Error sending transaction notification:', error);
  }
};

const sendAppUpdateNotification = async ({ version, releaseNotes = 'Bug fixes.', isForced = false }: AppUpdateParams, UserModel: Model<any>): Promise<BulkNotificationResult> => {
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

const sendDailyBonusReminder = async (userIds: string[], messageType: 'morning' | 'afternoon' | 'evening'): Promise<NotificationResult> => {
  if (!userIds || userIds.length === 0) return { success: false, error: 'No users' };

  let title = '🌞 Daily Bonus';
  let body = 'Your daily reward is waiting!';

  if (messageType === 'morning') {
    title = '🌞 Good Morning!';
    body = 'Start your day with a win! Claim your daily bonus now.';
  } else if (messageType === 'afternoon') {
    title = '🕑 Don\'t Forget!';
    body = 'Your daily reward is still waiting. Don\'t lose your streak!';
  } else if (messageType === 'evening') {
    title = '⏳ Last Chance!';
    body = 'Your daily bonus expires at midnight. Claim it before it\'s gone!';
  }

  // Send in batches of 2000 (OneSignal Limit)
  const BATCH_SIZE = 2000;
  
  try {
    for (let i = 0; i < userIds.length; i += BATCH_SIZE) {
      await sendPushNotification({
        userIds: userIds.slice(i, i + BATCH_SIZE),
        type: 'DAILY_BONUS_REMINDER',
        title,
        body,
        data: { type: 'DAILY_BONUS' },
        sound: DEFAULT_NOTIFICATION_SOUND,
      });
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error sending daily bonus reminders', e);
    return { success: false, error: e.message };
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
  sendDailyBonusReminder
};