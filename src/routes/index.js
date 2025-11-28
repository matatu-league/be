import express from 'express';
import userRoutes from './user.routes';
import paymentRoutes from './payment.routes';
import transactionRoutes from './transaction.routes';
import prizesRoutes from './prizes.routes';
import tournamentRoutes from './tournament.routes';
import battleRoutes from './battle.routes';
import { verifyToken } from '../middleware/auth';
// import { sendPushNotification } from '../utils/pushNotifications';
import { sendGameRequestNotification } from '../firebase/notifications';
import Versions from './version';
import themes from './theme.routes';
import userStats from './statistics.routes';
import Telegram from './telegram';
import { sendMessage } from '../services/payments/sms';
import User from '../models/User';
import referralRoutes from './referral.routes';
import WeeklyRanking from '../models/WeeklyRanking';
import GameSession from '../models/GameSession';

const router = express.Router();

router.use('/users', userRoutes);
router.use('/payments', paymentRoutes);
router.use('/transactions', transactionRoutes);
router.use('/prizes', prizesRoutes);
router.use('/tournaments', tournamentRoutes);
router.use('/battles', battleRoutes);
router.use('/app_v', Versions);
router.use('/themes', themes);
router.use('/stats', userStats);
router.use('/referrals', referralRoutes);
router.use('/telegram', Telegram);
router.get("/ranking/:weekStart", async (req, res) => {
  try {
    const targetDate = "2025-11-24";

    const start = new Date(`${targetDate}T00:00:00.000Z`);
    const end = new Date(`${targetDate}T00:59:59.999Z`);

    const users = await User.find({
      updatedAt: { $gte: start, $lte: end },
      position: { $ne: 0 }, // 🔥 Skip users with position 0
      balance: { 
        $gt: 5000,  // 🔥 Greater than 5000
        $lte: 10000 // 🔥 Less than or equal to 10000 (not greater than 10000)
      }
    })
      .sort({ updatedAt: 1 }) // 🔥 Sort by updatedAt ascending (oldest first)
      .select("username balance position points updatedAt"); // 🔥 Include updatedAt to see the sort

    const docs = await GameSession.find({
      gameState: {
        $regex: "qIHo1N2BNeTBDC1ZscwgcmPVwGJ3",
        $options: "i"
      }
    }).sort({ updatedAt: -1 });

    return res.status(200).json({ success: true, docs, users });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
});

router.get('/test', async (req, res) => {
  // const res = await axios.post(
  //   `${process.env.SMS_URL}&recipients=${sms.to}&port=${
  //     sms.to.match(/25675|25670|25674|256200/) ? 8 : 1
  //   }&sms=${sms.message}`,
  // );

  // export const sendMoMoExchangeSMS = async (req, res) => {
  try {
    // Fetch users that have a valid phone number
    const users = await User.find(
      {
        phoneNumber: {
          $exists: true,
          $ne: '',
          $nin: ['+1234567893'],
        },
        gamesPlayed: { $gte: 5 },
        balance: { $gt: 3000 },
      },
      {
        username: 1,
        phoneNumber: 1,
        balance: 1,
        _id: 0,
      }
    );
    

    // Extract phone numbers into an array
    const phoneNumbers = users.map((u) => u.phoneNumber);

    console.log('Phone numbers:', phoneNumbers.length, phoneNumbers);

    // Split phone numbers into batches of 5
    const batchSize = 50;
    const batches = [];
    for (let i = 0; i < phoneNumbers.length; i += batchSize) {
      batches.push(phoneNumbers.slice(i, i + batchSize));
    }

    console.log(
      `Sending ${batches.length} batches of up to ${batchSize} messages`,
    );

    // Send batches with 1 minute cooldown between each batch
    const results = [];
    // for (let i = 0; i < batches.length; i++) {
    //   const batch = batches[i];

    //   console.log(
    //     `Sending batch ${i + 1}/${batches.length} with ${
    //       batch.length
    //     } recipients`,
    //   );

    //   try {
    //     const result = await sendMessage(
    //       {
    //         to: batch,
    //         message:
    //           'You’re now eligible to widraw your matatu league coins via MoMo! 🎉\nLink: coinflex.up.railway.app\nLogin with your MATATU LEAGUE account Details.',
    //       },
    //       8, // your app ID / sender ID
    //     );
    //     results.push({ batch: i + 1, success: true, count: batch.length });
    //   } catch (error) {
    //     console.error(`Error sending batch ${i + 1}:`, error);
    //     results.push({ batch: i + 1, success: false, error: error.message });
    //   }

    //   // Wait 60 seconds before sending next batch (except for the last batch)
    //   if (i < batches.length - 1) {
    //     console.log(`Waiting 60 seconds before next batch...`);
    //     await new Promise((resolve) => setTimeout(resolve, 60000));
    //   }
    // }

    return res.status(200).json({
      success: true,
      totalRecipients: phoneNumbers.length,
      totalBatches: batches.length,
      batchSize: batchSize,
      results: phoneNumbers,
      message: 'SMS batches sent with cooldown',
    });
  } catch (error) {
    console.error('Error fetching phone numbers:', error);
    res.status(500).json({ success: false, error: 'Failed to send messages' });
  }

  // async function getUsersBalanceLeaderboard() {
  //   try {
  //     const users = await User.find({
  //       balance: { $gte: 3000 },
  //       isAI: { $ne: true } // Exclude AI users
  //     })
  //     .select('username balance points') // Only return these fields
  //     .sort({ balance: -1 }) // Sort by balance descending
  //     .lean(); // Convert to plain JavaScript objects for better performance

  //     // return users;
  //     return res.send({users});
  //   } catch (error) {
  //     console.error('Error fetching users balance leaderboard:', error);
  //     throw error;
  //   }
  // }

  // await sendMessage(
  //   {
  //     to: ['0774093748','0766389284'],
  //     message: "Congs! You can now exchange your coins to MoMo.\nClaim Now: tiny.cc/coinFlex\nUse your MLEAGUE login details",
  //   },
  //   8,
  // );
  // await getUsersBalanceLeaderboard()

  //   const user = {
  //     _id: '684245c0a3f6cfa741f9a41c',
  //     uid: 'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
  //     accountId: 2020,
  //     username: 'swaibu',
  //     email: 'rumbiiha.swaibu@gmail.com',
  //     photoURL:
  //       'https://lh3.googleusercontent.com/a/ACg8ocL5JYdBR0IchCZk7E92NKgGaW3A8ncZi5AhJKXvAwH1Kwjeeg=s96-c',
  //     balance: 99950,
  //     position: 1,
  //     points: 1039,
  //     gamesPlayed: 401,
  //     gamesWon: 86,
  //     winRate: 21,
  //     fcmToken:
  //       'eKmu4KM7QZiqCtrWm9yc3E:APA91bHbyVGYWKlYGB4hI3H9OEhtM5rHqUms-ky_0S2q3Ooo-KzX3-JlaRG2a5Trdhn0GQ_W-96Lbfq976XDCW_Ez5pyIE8mBBkf_43q4oQTCxOcQ7YgkCc',
  //     bonusCoins: 4,
  //     __v: 0,
  //     avatar: 11,
  //     phoneNumber: '0758307272',
  //     nextBonusIn: null,
  //     lastStartedGame: 1754319842282,
  //     isAI: false,
  //   };

  // sendGameRequestNotification({
  //   uid: 'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
  //   requestId: 'requestId',
  //   stake: {
  //     amount: 25,
  //   },
  // });
  //   sendPushNotification(
  //     'zy3OEw5wQNhGMLuxGZ3ekkYvY7X2',
  //     'Test Notification',
  //     'This is a test notification from the server.',
  //     { test: 'data' },
  //   );
  return res.send('Test notification sent');
});

export default router;
