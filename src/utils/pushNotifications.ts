import admin from '../firebase/config';

interface PushNotificationPayload {
  token: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, any>; // Changed from Record<string, string> to allow any values
}

export async function sendPushNotification({
  token,
  type,
  title,
  body,
  data = {},
}: PushNotificationPayload): Promise<{
  success: boolean;
  response?: string;
  error?: string;
}> {

  console.log('====================================');
  console.log('Original data:', data);
  console.log('====================================');
  
  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData: Record<string, string> = {};
    
    // Add the type and channelId
    stringifiedData.type = type;
    stringifiedData.channelId = getChannelIdForType(type);
    
    // Convert all other data properties to strings
    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        stringifiedData[key] = typeof value === 'string' ? value : JSON.stringify(value);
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

// Helper function to determine channel ID based on notification type
function getChannelIdForType(type: string): string {
  switch (type) {
    case 'GAME_REQUEST':
      return 'game_requests';
    case 'LIVES_UPDATE':
      return 'lives_updates';
    default:
      return 'general';
  }
}

// Enhanced version with avatar support for game requests
export async function sendGameRequestNotification({
  token,
  title,
  body,
  gameId,
  playerId,
  playerName,
  avatarUrl,
  priority = 'normal',
}: {
  token: string;
  title: string;
  body: string;
  gameId: string;
  playerId: string;
  playerName: string;
  avatarUrl?: string;
  priority?: 'normal' | 'high';
}): Promise<{
  success: boolean;
  response?: string;
  error?: string;
}> {
  return sendPushNotification({
    token,
    type: 'GAME_REQUEST',
    title,
    body,
    data: {
      gameId,
      playerId,
      playerName,
      avatarUrl: avatarUrl || '',
      priority,
      timestamp: Date.now().toString(),
    },
  });
}

// Enhanced version for lives updates
export async function sendLivesUpdateNotification({
  token,
  title,
  body,
  livesCount,
  maxLives,
  nextLifeTime,
}: {
  token: string;
  title: string;
  body: string;
  livesCount: number;
  maxLives: number;
  nextLifeTime?: number;
}): Promise<{
  success: boolean;
  response?: string;
  error?: string;
}> {
  return sendPushNotification({
    token,
    type: 'LIVES_UPDATE',
    title,
    body,
    data: {
      livesCount: livesCount.toString(),
      maxLives: maxLives.toString(),
      nextLifeTime: nextLifeTime?.toString() || '',
      timestamp: Date.now().toString(),
    },
  });
}