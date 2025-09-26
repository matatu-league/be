import express from 'express';
import {
  processDeposit,
  handlePaymentWebhook,
  withdrawMoney,
  createTransfer,
} from '../controllers/payment.controller';
import { verifyToken } from '../middleware/auth';

const router = express.Router();

router.post("/transfer", createTransfer);
router.post('/deposit', verifyToken, processDeposit);
router.post('/withdraw', verifyToken, withdrawMoney);
router.post('/webhook', handlePaymentWebhook);

export default router;
