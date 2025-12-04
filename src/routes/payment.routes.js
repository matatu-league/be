import express from 'express';
import {
  processDeposit,
  handlePaymentWebhook,
  withdrawMoney,
  createTransfer,
} from '../controllers/payment.controller';
import { decodeToken, verifyToken } from '../middleware/auth';

const router = express.Router();

export const transactionTypeMiddleware = (req, res, next) => {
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

router.post('/', decodeToken, transactionTypeMiddleware, (req, res, next) => {
  req.controller(req, res, next);
});


router.post('/balance', verifyToken, processDeposit);
router.post('/webhook', handlePaymentWebhook);

export default router;
