import admin from '../firebase/config';
import User from '../models/User';

export async function sendPushNotification(
  userId: string,
  title: string,
  body: string,
  data = {},
) {
  try {
    // 1. Find user by custom `uid` field (not _id)
    const user = await User.findOne({ uid: userId });

    console.log('user', data);

    if (!user || !user.fcmToken) {
      throw new Error('User not found or FCM token missing');
    }
    // 2. Construct the FCM message
    const message = {
      notification: {
        title,
        body,
      },
      data,
      token: user.fcmToken,
    };

    // 3. Send the message
    const response = await admin.messaging().send(message);
    return { success: true, response };
  } catch (error) {
    if (error instanceof Error) {
      console.log('====================================');
      console.log('Error sending push notification:', error.message);
      console.log('====================================');
      return { success: false, error: error.message };
    }

    return { success: false, error: 'Unknown error occurred' };
  }
}
