import express from 'express';
import {
  applyReferral,
  verifyReferral,
  getReferralStats,
} from '../controllers/referral.controller';

const router = express.Router();

router.post('/apply', applyReferral);
router.post('/verify', verifyReferral);
router.get('/stats/:accountId', getReferralStats);

export default router;
