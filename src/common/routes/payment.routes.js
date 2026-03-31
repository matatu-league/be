// @ts-nocheck
import express from 'express';
import {
  processDeposit,
  handlePaymentWebhook,
  withdrawMoney,
  createTransfer,
} from '../controllers/payment.controller';
import { decodeToken, verifyToken } from '../middleware/auth';

const router = express.Router();

export const transactionTypeMiddleware = async (req, res, next) => {
  // Normalize the input: convert to lowercase and remove extra spaces
  const type = req.body.type?.toLowerCase()?.trim();

  switch (type) {
    case 'buy':
    case 'buy coins':
      req.controller = processDeposit;
      break;
    case 'sell':
    case 'sell coins':
      req.controller = withdrawMoney;
      break;
    default:
      return res.status(400).json({ 
        message: 'Invalid transaction type. Expected "BUY COINS" or "SELL COINS".' 
      });
  }
  
  next();
};

router.post('/', transactionTypeMiddleware, (req, res, next) => {
  req.controller(req, res, next);
});

router.post('/balance', verifyToken, processDeposit);
router.post('/webhook', handlePaymentWebhook);

export default router;