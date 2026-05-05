import express from 'express';
import userRoutes from './user.routes';
import paymentRoutes from './payment.routes';
import transactionRoutes from './transaction.routes';
import prizesRoutes from './prizes.routes';
import tournamentRoutes from './tournament.routes';
import { verifyToken } from '../middleware/auth';
import { sendGameRequestNotification, sendPushNotification } from '../firebase/notifications';
import themes from './theme.routes';
import userStats from './statistics.routes';
import Telegram from './telegram';
import WeeklyRanking from '../models/WeeklyRanking';
import GameSession from '../models/GameSession';
import otpRoutes from './otp.routes';
import fs from 'fs';
import path from 'path';
import blockedRoute from './blocked.route';
import announcementRoutes from './announcement.routes'; // <-- Import the new routes
import { trackSmsConversion } from '@matatu/utils/smsScheduler';

const router = express.Router();

router.use('/users', userRoutes);
router.use('/payments', paymentRoutes);
router.use('/transactions', transactionRoutes);
router.use('/prizes', prizesRoutes);
router.use('/tournaments', tournamentRoutes);
router.use('/themes', themes);
router.use('/stats', userStats);
router.use('/telegram', Telegram);
router.use('/otp', otpRoutes);
router.use('/blocked-names', blockedRoute);
router.use('/announcements', announcementRoutes); // <-- Register the new endpoint

router.post('/sms/track-conversion', verifyToken, async (req, res) => {
  // Extract userId from the verified token (fallback to body if necessary for testing)
  const userId = req.user?._id || req.user?.id || req.body.userId;

  if (!userId) {
    return res.status(400).json({ success: false, error: "User ID is required" });
  }

  try {
    // req.db is dynamically injected by the `setGameContext` middleware in server.ts
    // so it will correctly track conversions for either Matatu or Whot
    await trackSmsConversion(req.db, userId);
    
    return res.json({ success: true, message: "SMS conversion tracked successfully" });
  } catch (error) {
    console.error("SMS Conversion Tracking Error:", error);
    return res.status(500).json({ success: false, error: error.message || error });
  }
});


router.get('/sms/stats', async (req, res) => {
  try {
    const { SmsLog } = req.db;
    
    // Total numbers
    const totalSent = await SmsLog.countDocuments({ status: 'sent' });
    const totalFailed = await SmsLog.countDocuments({ status: 'failed' });
    
    // Unique user counts (reached vs converted)
    const uniqueUsersSent = await SmsLog.distinct('userId', { status: 'sent' });
    const uniqueUsersConverted = await SmsLog.distinct('userId', { status: 'sent', converted: true });

    // Calculate rates
    const reachedCount = uniqueUsersSent.length;
    const convertedCount = uniqueUsersConverted.length;
    const conversionRate = reachedCount > 0 ? ((convertedCount / reachedCount) * 100).toFixed(2) + '%' : '0%';

    // Template performance breakdown
    const templateStats = await SmsLog.aggregate([
      { $match: { status: 'sent' } },
      { 
        $group: {
          _id: '$templateName',
          messagesSent: { $sum: 1 },
          conversions: { $sum: { $cond: ['$converted', 1, 0] } }
        }
      },
      {
        $project: {
          templateName: '$_id',
          messagesSent: 1,
          conversions: 1,
          conversionRate: {
            $cond: [
              { $gt: ['$messagesSent', 0] },
              { $multiply: [{ $divide: ['$conversions', '$messagesSent'] }, 100] },
              0
            ]
          },
          _id: 0
        }
      },
      { $sort: { conversions: -1 } }
    ]);

    return res.json({ 
      success: true, 
      stats: {
        totalMessagesSent: totalSent,
        totalMessagesFailed: totalFailed,
        totalUsersReached: reachedCount,
        totalUsersConverted: convertedCount,
        conversionRate: conversionRate
      }, 
      templatePerformance: templateStats 
    });
  } catch (error) {
    console.error("SMS Stats Fetch Error:", error);
    return res.status(500).json({ success: false, error: error.message || error });
  }
});

export default router;