import express, { Router } from 'express';
import {
  getPlayerReferrals,
  sendReferralRequest,
  createReferral,
  updateReferralStatus,
  getReferralStats,
  deleteReferral,
  checkFraudulentPatterns,
  getReferralAnalyticsData,
} from '../controllers/referral.controller';
import { decodeToken } from '../middleware/auth';

const router: Router = express.Router();

// Get player referrals with stats
router.get('/', decodeToken, getPlayerReferrals);

// Send referral request via SMS
router.post('/send', decodeToken, sendReferralRequest);

// Create a new referral manually
router.post('/:accountId/create', createReferral);

// Get referral stats for dashboard
router.get('/:accountId/stats', getReferralStats);

// Get referral analytics (IP, Device, Source breakdown)
router.get('/:accountId/analytics', getReferralAnalyticsData);

// Check for fraudulent referral patterns
router.get('/:accountId/fraud-check', checkFraudulentPatterns);

// Update referral status
router.put('/:referralId/status', updateReferralStatus);

// Delete a referral
router.delete('/:referralId', deleteReferral);

export default router;
