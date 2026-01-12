import express from 'express';
import userRoutes from './user.routes';
import paymentRoutes from './payment.routes';
import transactionRoutes from './transaction.routes';
import prizesRoutes from './prizes.routes';
import tournamentRoutes from './tournament.routes';
import { verifyToken } from '../middleware/auth';
import { sendGameRequestNotification } from '../firebase/notifications';
import Versions from './version';
import themes from './theme.routes';
import userStats from './statistics.routes';
import Telegram from './telegram';
import { sendMessage } from '../services/payments/sms';
import WeeklyRanking from '../models/WeeklyRanking';
import GameSession from '../models/GameSession';
import otpRoutes from './otp.routes';
import fs from 'fs';
import path from 'path';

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


export default router;