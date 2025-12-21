import express from 'express';
import {
  processDeposit,
  handlePaymentWebhook,
  withdrawMoney,
  createTransfer,
} from '../controllers/payment.controller';
import { decodeToken, verifyToken } from '../middleware/auth';
import User from '../models/User';

const router = express.Router();

export const transactionTypeMiddleware = async (req, res, next) => {
  switch (req.body.type?.toLowerCase()) {
    case 'deposit':
      req.controller = processDeposit;
      break;
    case 'withdraw':
      req.controller = withdrawMoney;
      break;
    default:
      return res.status(400).json({ message: 'Invalid type' });
  }
  next();
};

router.post('/', transactionTypeMiddleware, (req, res, next) => {
  req.controller(req, res, next);
});

router.post('/balance', verifyToken, processDeposit);
router.post('/webhook', handlePaymentWebhook);

export default router;
