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
router.use('/telegram', Telegram);
router.get('/test', async (req, res) => {
  // const res = await axios.post(
  //   `${process.env.SMS_URL}&recipients=${sms.to}&port=${
  //     sms.to.match(/25675|25670|25674|256200/) ? 8 : 1
  //   }&sms=${sms.message}`,
  // );

  try {
    await sendMessage(
      {
        to: ['0766389284','0766389284'],
        message: 'Hi Baby 2',
      },
      8,
    );
  } catch (error) {
    console.log('===xx===', error);
    
  }

  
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
