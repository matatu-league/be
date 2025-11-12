import { Request, Response } from 'express';
import User from '../models/User';
import Referral from '../models/Referral';

/**
 * POST /api/referral/apply
 * @desc Apply a referral code (referrer's accountId) - Auto-reject suspicious referrals
 */
export const applyReferral = async (req: Request, res: Response) => {
  try {
    const { referredAccountId, referrerAccountId, deviceId } = req.body;
    const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

    // 1️⃣ Ensure both exist
    const referrer = await User.findOne({ accountId: referrerAccountId });
    const referred = await User.findOne({ accountId: referredAccountId });

    if (!referrer || !referred) {
      return res.status(400).json({ message: 'Invalid accounts provided.' });
    }

    // 2️⃣ Prevent self-referral
    if (referrer.accountId === referred.accountId) {
      return res.status(400).json({ message: 'You cannot refer yourself.' });
    }

    // 3️⃣ Check if referred user was already referred
    const existingReferral = await Referral.findOne({
      referredAccountId: referred.accountId,
    });
    if (existingReferral) {
      return res.status(400).json({ message: 'Referral already applied.' });
    }

    // 4️⃣ Check for suspicious activity - Auto-reject if detected
    const countSameIP = await Referral.countDocuments({
      referrerAccountId,
      ipAddress,
    });
    const countSameDevice = await Referral.countDocuments({
      referrerAccountId,
      deviceId,
    });

    let status = 'pending';
    let autoRejected = false;

    // Auto-reject if too many referrals from same IP or device
    if (countSameIP > 3 || countSameDevice > 1) {
      status = 'rejected';
      autoRejected = true;
    }

    // 5️⃣ Create referral (will be rejected if suspicious)
    const referral = await Referral.create({
      referrerAccountId,
      referredAccountId,
      ipAddress: ipAddress?.toString() || '',
      deviceId: deviceId || '',
      status,
    });

    if (autoRejected) {
      return res.status(201).json({
        message: 'Referral automatically rejected due to suspicious activity.',
        referral,
        autoRejected: true,
      });
    }

    res.status(201).json({
      message: 'Referral applied successfully and pending verification.',
      referral,
      autoRejected: false,
    });
  } catch (err) {
    console.error('Referral error:', err);
    res.status(500).json({ message: 'Server error applying referral.' });
  }
};

/**
 * POST /api/referral/verify
 * @desc Verify and reward referrals (e.g., after certain condition)
 */
export const verifyReferral = async (req: Request, res: Response) => {
  try {
    const { referredAccountId } = req.body;

    const referral = await Referral.findOne({
      referredAccountId,
      status: 'pending',
    });
    if (!referral) {
      return res.status(404).json({ message: 'Referral not found or already processed.' });
    }

    const referrer = await User.findOne({ accountId: referral.referrerAccountId });
    const referred = await User.findOne({ accountId: referral.referredAccountId });

    if (!referrer || !referred) {
      return res.status(400).json({ message: 'Invalid referral users.' });
    }

    // Reward logic
    const referrerReward = 1000;
    const referredReward = 50;

    referrer.balance += referrerReward;
    referred.balance += referredReward;

    await referrer.save();
    await referred.save();

    referral.status = 'approved';
    referral.rewardGiven = true;
    await referral.save();

    res.status(200).json({ 
      message: 'Referral verified and rewards added.',
      referrerReward,
      referredReward,
      referral,
    });
  } catch (err) {
    console.error('Verify referral error:', err);
    res.status(500).json({ message: 'Server error verifying referral.' });
  }
};

/**
 * POST /api/referral/reject
 * @desc Manually reject a referral
 */
export const rejectReferral = async (req: Request, res: Response) => {
  try {
    const { referredAccountId, reason } = req.body;

    const referral = await Referral.findOne({
      referredAccountId,
      status: 'pending',
    });

    if (!referral) {
      return res.status(404).json({ message: 'Referral not found or already processed.' });
    }

    referral.status = 'rejected';
    await referral.save();

    res.status(200).json({ 
      message: 'Referral rejected.',
      reason: reason || 'Failed verification requirements',
      referral,
    });
  } catch (err) {
    console.error('Reject referral error:', err);
    res.status(500).json({ message: 'Server error rejecting referral.' });
  }
};

/**
 * GET /api/referral/stats/:accountId
 * @desc Fetch comprehensive referral statistics with full referral list
 */
export const getReferralStats = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;

    // Validate accountId
    const accountIdNum = parseInt(accountId);
    if (isNaN(accountIdNum)) {
      return res.status(400).json({ message: 'Invalid account ID.' });
    }

    // Fetch all referrals for this user
    const referrals = await Referral.find({ referrerAccountId: accountIdNum })
      .sort({ createdAt: -1 });

    // Get referred users details
    const referredAccountIds = referrals.map(r => r.referredAccountId);
    const referredUsers = await User.find({ 
      accountId: { $in: referredAccountIds } 
    }).select('accountId username');

    // Create a map for quick lookup
    const userMap = new Map();
    referredUsers.forEach(user => {
      userMap.set(user.accountId, user.username);
    });

    // Calculate totals
    const totalReferrals = referrals.length;
    const approvedReferrals = referrals.filter(r => r.status === 'approved');
    const rejectedReferrals = referrals.filter(r => r.status === 'rejected');
    const pendingReferrals = referrals.filter(r => r.status === 'pending');

    // Calculate total revenue (1000 per approved referral)
    const REFERRER_REWARD = 1000;
    const totalRevenue = approvedReferrals.filter(r => r.rewardGiven).length * REFERRER_REWARD;

    // Build detailed referral list with username, status, and amount earned
    const referralList = referrals.map(referral => {
      const username = userMap.get(referral.referredAccountId) || 'Unknown User';
      const amountEarned = (referral.status === 'approved' && referral.rewardGiven) ? REFERRER_REWARD : 0;
      
      return {
        id: referral._id,
        username,
        status: referral.status,
        amountEarned,
        createdAt: referral.createdAt,
      };
    });

    res.status(200).json({
      success: true,
      stats: {
        totalReferrals,
        approvedCount: approvedReferrals.length,
        rejectedCount: rejectedReferrals.length,
        pendingCount: pendingReferrals.length,
        totalRevenue,
      },
      referrals: referralList,
    });
  } catch (err) {
    console.error('Referral stats error:', err);
    res.status(500).json({ 
      success: false,
      message: 'Server error fetching referral stats.' 
    });
  }
};

/**
 * GET /api/referral/my-referrals/:accountId
 * @desc Get simplified list of user's referrals with optional status filter
 */
export const getMyReferrals = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;
    const { status } = req.query;

    const accountIdNum = parseInt(accountId);
    if (isNaN(accountIdNum)) {
      return res.status(400).json({ message: 'Invalid account ID.' });
    }

    const query: any = { referrerAccountId: accountIdNum };
    if (status && ['pending', 'approved', 'rejected'].includes(status as string)) {
      query.status = status;
    }

    const referrals = await Referral.find(query)
      .sort({ createdAt: -1 })
      .limit(100);

    const referredAccountIds = referrals.map(r => r.referredAccountId);
    const referredUsers = await User.find({ 
      accountId: { $in: referredAccountIds } 
    }).select('accountId username');

    const userMap = new Map();
    referredUsers.forEach(user => {
      userMap.set(user.accountId, user.username);
    });

    const REFERRER_REWARD = 1000;
    const referralsList = referrals.map(referral => ({
      id: referral._id,
      username: userMap.get(referral.referredAccountId) || 'Unknown User',
      status: referral.status,
      amountEarned: (referral.status === 'approved' && referral.rewardGiven) ? REFERRER_REWARD : 0,
      createdAt: referral.createdAt,
    }));

    res.status(200).json({
      success: true,
      count: referrals.length,
      referrals: referralsList,
    });
  } catch (err) {
    console.error('Get referrals error:', err);
    res.status(500).json({ 
      success: false,
      message: 'Server error fetching referrals.' 
    });
  }
};

/**
 * GET /api/referral/revenue/:accountId
 * @desc Get detailed revenue breakdown from referrals
 */
export const getReferralRevenue = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;

    const accountIdNum = parseInt(accountId);
    if (isNaN(accountIdNum)) {
      return res.status(400).json({ message: 'Invalid account ID.' });
    }

    const approvedReferrals = await Referral.find({ 
      referrerAccountId: accountIdNum,
      status: 'approved',
    }).sort({ createdAt: 1 });

    const REFERRER_REWARD = 1000;
    const paidReferrals = approvedReferrals.filter(r => r.rewardGiven);
    const unpaidReferrals = approvedReferrals.filter(r => !r.rewardGiven);

    const totalRevenue = paidReferrals.length * REFERRER_REWARD;
    const pendingRevenue = unpaidReferrals.length * REFERRER_REWARD;

    // Revenue by month
    const revenueByMonth = paidReferrals.reduce((acc: any, referral) => {
      const month = new Date(referral.createdAt).toISOString().slice(0, 7);
      if (!acc[month]) {
        acc[month] = { revenue: 0, count: 0 };
      }
      acc[month].revenue += REFERRER_REWARD;
      acc[month].count += 1;
      return acc;
    }, {});

    res.status(200).json({
      success: true,
      summary: {
        totalRevenue,
        pendingRevenue,
        totalPotential: totalRevenue + pendingRevenue,
        totalApprovedReferrals: approvedReferrals.length,
        paidReferrals: paidReferrals.length,
        unpaidReferrals: unpaidReferrals.length,
        averageRewardPerReferral: REFERRER_REWARD,
      },
      breakdown: {
        byMonth: revenueByMonth,
      },
      recentPayouts: paidReferrals.slice(-10).reverse().map(r => ({
        id: r._id,
        referredAccountId: r.referredAccountId,
        reward: REFERRER_REWARD,
        paidAt: r.updatedAt,
      })),
    });
  } catch (err) {
    console.error('Revenue stats error:', err);
    res.status(500).json({ 
      success: false,
      message: 'Server error fetching revenue stats.' 
    });
  }
};

/**
 * GET /api/referral/code/:accountId
 * @desc Get user's referral code/link
 */
export const getReferralCode = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;

    const accountIdNum = parseInt(accountId);
    if (isNaN(accountIdNum)) {
      return res.status(400).json({ message: 'Invalid account ID.' });
    }

    const user = await User.findOne({ accountId: accountIdNum });
    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const referralCode = accountIdNum.toString();
    const referralLink = `${req.protocol}://${req.get('host')}/signup?ref=${referralCode}`;

    res.status(200).json({
      success: true,
      referralCode,
      referralLink,
      accountId: accountIdNum,
    });
  } catch (err) {
    console.error('Get referral code error:', err);
    res.status(500).json({ 
      success: false,
      message: 'Server error fetching referral code.' 
    });
  }
};