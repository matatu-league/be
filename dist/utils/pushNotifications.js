"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendPushNotification = sendPushNotification;
const config_1 = __importDefault(require("../firebase/config"));
const User_1 = __importDefault(require("../models/User"));
async function sendPushNotification(userId, title, body, data = {}) {
    try {
        // 1. Find user by custom `uid` field (not _id)
        const user = await User_1.default.findOne({ uid: userId });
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
        const response = await config_1.default.messaging().send(message);
        return { success: true, response };
    }
    catch (error) {
        console.error('Error sending push notification:', error);
        return { success: false, error: error.message };
    }
}
