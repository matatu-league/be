import express from 'express';
import userRoutes from './user.routes';
import paymentRoutes from './payment.routes';
import transactionRoutes from './transaction.routes';
import prizesRoutes from './prizes.routes';
import tournamentRoutes from './tournament.routes';
import { verifyToken } from '../middleware/auth';
import { sendGameRequestNotification, sendPushNotification } from '../firebase/notifications';
import Versions from './version';
import themes from './theme.routes';
import userStats from './statistics.routes';
import Telegram from './telegram';
import WeeklyRanking from '../models/WeeklyRanking';
import GameSession from '../models/GameSession';
import otpRoutes from './otp.routes';
import fs from 'fs';
import path from 'path';
import blockedRoute from './blocked.route';

const router = express.Router();

router.use('/users', userRoutes);
router.use('/payments', paymentRoutes);
router.use('/transactions', transactionRoutes);
router.use('/prizes', prizesRoutes);
router.use('/tournaments', tournamentRoutes);
router.use('/app_v', Versions);
router.use('/themes', themes);
router.use('/stats', userStats);
router.use('/telegram', Telegram);
router.use('/otp', otpRoutes);
router.use('/blocked-names', blockedRoute); // New Blocked Names Route


router.post('/test-notification', async (req, res) => {
  const { userId, title, body, image } = req.body;

  if (!userId) {
    return res.status(400).json({ success: false, error: "userId is required" });
  }

  try {
    const result = await sendPushNotification({
      userIds: [userId], // Must be an array
      type: 'TEST_MANUAL',
      title: title || "🔔 Test Notification",
      body: body || "This is a manual test from the backend router!",
      image: image || undefined, // Optional: Test image capability
      data: {
        isTest: "true",
        timestamp: new Date().toISOString()
      },
      buttons: [
        { id: "test_btn", text: "It Works! 🚀" }
      ]
    });

    if (result.success) {
      return res.json({ success: true, message: "Notification sent!", data: result });
    } else {
      return res.status(500).json({ success: false, error: result.error });
    }
  } catch (error) {
    console.error("Test route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});


export default router;