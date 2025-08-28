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
  data = {},
}: PushNotificationPayload): Promise<{
  success: boolean;
  response?: string;
  error?: string;
}> {
  try {
    // Convert all data values to strings as Firebase requires
    const stringifiedData: Record<string, string> = {};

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



