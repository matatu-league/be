// @ts-nocheck
import Referral from '@common/models/Referral';
import User from '@common/models/User';
import mongoose from 'mongoose';
import axios from 'axios';

export const convertToMSISDN = (phone: string): string => {
  // Remove all non-digit characters except leading +
  let cleaned = phone.trim();

  // Remove the + if present
  if (cleaned.startsWith('+')) {
    cleaned = cleaned.substring(1);
  }

  // Now remove any remaining non-digit characters
  cleaned = cleaned.replace(/\D/g, '');

  // If starts with 0, replace with 256
  if (cleaned.startsWith('0')) {
    cleaned = '256' + cleaned.substring(1);
  }
  // If starts with 256, it's already in correct format
  else if (cleaned.startsWith('256')) {
    // Already in correct format
  }
  // If it's just 9 digits (without country code or leading 0)
  else if (cleaned.length === 9) {
    cleaned = '256' + cleaned;
  }

  return cleaned;
};

// Helper function to convert MSISDN back to local format (0...)
export const convertToLocalFormat = (msisdn: string): string => {
  // Remove all non-digit characters
  let cleaned = msisdn.replace(/\D/g, '');

  // Remove country code 256 and add leading 0
  if (cleaned.startsWith('256')) {
    return '0' + cleaned.substring(3);
  }
  // If already starts with 0, return as is
  if (cleaned.startsWith('0')) {
    return cleaned;
  }
  // If it's just 9 digits, add leading 0
  if (cleaned.length === 9) {
    return '0' + cleaned;
  }
  return cleaned;
};

/**
 * Check and process referral when a new user registers
 * Call this function in your user registration handler
 */
export const processNewUserReferral = async (
  phoneNumber: string,
  userId: mongoose.Types.ObjectId,
  deviceId?: string,
): Promise<{
  referralFound: boolean;
  referral?: any;
  fraudDetected?: boolean;
}> => {
  try {
    const localFormat = convertToLocalFormat(phoneNumber);

    // Find any pending referrals for this phone number
    const referral = await Referral.findOne({
      phoneNumber: localFormat,
      registered: false,
    }).populate('referrerId');

    if (referral) {
      // Check for fraud - same device
      if (deviceId && referral.deviceId === deviceId) {
        console.log(`⚠️ FRAUD: Same device for referral and registration`);

        referral.status = 'rejected';
        referral.rejectionReason =
          'Same device used for referral and registration - potential self-referral';
        referral.registered = true;
        referral.registeredUserId = userId;
        referral.registeredAt = new Date();
        await referral.save();

        return {
          referralFound: true,
          referral,
          fraudDetected: true,
        };
      }

      // Perform fraud detection
      if (referral.referrerId) {
        const fraudCheck = await detectFraudulentReferrals(
          referral.referrerId._id,
          deviceId,
        );

        if (fraudCheck.isSuspicious) {
          console.log(`⚠️ Suspicious referral pattern:`, fraudCheck.reasons);

          referral.status = 'rejected';
          referral.rejectionReason = `Suspicious activity: ${fraudCheck.reasons.join(
            '; ',
          )}`;
          referral.registered = true;
          referral.registeredUserId = userId;
          referral.registeredAt = new Date();
          await referral.save();

          return {
            referralFound: true,
            referral,
            fraudDetected: true,
          };
        }
      }

      // All checks passed - mark as registered
      referral.registered = true;
      referral.registeredUserId = userId;
      referral.registeredAt = new Date();
      referral.status = 'waiting_for_deposit';

      // Update device if provided
      if (deviceId && !referral.deviceId) {
        referral.deviceId = deviceId;
      }

      await referral.save();

      console.log(
        `✅ Referral processed for user ${userId}, referred by ${referral.referrerAccountId}`,
      );

      return {
        referralFound: true,
        referral,
        fraudDetected: false,
      };
    }

    return {
      referralFound: false,
    };
  } catch (error) {
    console.error('Error processing new user referral:', error);
    return {
      referralFound: false,
    };
  }
};

/**
 * Check if user has made their first deposit and update referral accordingly
 * Call this function in your payment/deposit handler
 */
export const checkReferralFirstDeposit = async (
  userId: mongoose.Types.ObjectId,
  depositAmount: number,
  rewardConfig = { minDeposit: 1000, referrerReward: 500, refereeBonus: 200 },
): Promise<{ rewarded: boolean; referral?: any }> => {
  try {
    // Find referral where this user is the registered user
    const referral = await Referral.findOne({
      registeredUserId: userId,
      status: 'waiting_for_deposit',
    }).populate('referrerId');

    if (!referral) {
      return { rewarded: false };
    }

    // Check if deposit meets minimum requirement
    if (depositAmount < rewardConfig.minDeposit) {
      return { rewarded: false };
    }

    // Update referral status
    referral.status = 'rewarded';
    referral.addedCredit = depositAmount;
    referral.rewardAmount = rewardConfig.referrerReward;
    referral.rewardedAt = new Date();
    await referral.save();

    // Reward the referrer
    await User.findByIdAndUpdate(referral.referrerId, {
      $inc: { balance: rewardConfig.referrerReward },
    });

    // Give bonus to the new user (referee)
    await User.findByIdAndUpdate(userId, {
      $inc: { balance: rewardConfig.refereeBonus },
    });

    console.log(
      `✅ Referral rewarded: Referrer ${referral.referrerAccountId} received ${rewardConfig.referrerReward}, ` +
        `Referee received ${rewardConfig.refereeBonus}`,
    );

    return {
      rewarded: true,
      referral,
    };
  } catch (error) {
    console.error('Error checking referral first deposit:', error);
    return { rewarded: false };
  }
};

/**
 * Get referral code link for sharing
 */
export const generateReferralLink = (
  accountId: number,
  appLink: string = 'https://matatuleague.app',
): string => {
  return `${appLink}?ref=${accountId}`;
};

/**
 * Validate phone number format using external API
 */
export const validatePhoneNumber = async (msisdn: string): Promise<boolean> => {
  try {
    const apiKey = process.env.PHONE_VALIDATION_API_KEY;

    if (!apiKey) {
      console.warn(
        '⚠️ Phone validation API key not configured, skipping validation',
      );
      return true; // Skip validation if API key not set
    }

    const response = await axios.get(
      `https://api.phonevalidation.com/v1/validate`,
      {
        params: {
          phone: msisdn,
          apikey: apiKey,
        },
        timeout: 5000, // 5 second timeout
      },
    );

    if (response.data && response.data.valid) {
      console.log(`✅ Phone number ${msisdn} validated successfully`);
      return true;
    } else {
      console.log(`❌ Phone number ${msisdn} validation failed`);
      throw new Error('Invalid phone number format');
    }
  } catch (error) {
    if (error.code === 'ECONNABORTED') {
      console.warn('⚠️ Phone validation timeout, accepting number');
      return true; // Accept on timeout
    }

    console.error('Phone validation error:', error.message);
    throw new Error(`Phone validation failed: ${error.message}`);
  }
};

/**
 * Format phone number to standard format
 */
export const formatPhoneNumber = (phoneNumber: string): string => {
  // Remove spaces and special characters
  let cleaned = phoneNumber.replace(/\s/g, '').replace(/[^\d+]/g, '');

  // Convert local format to international
  if (cleaned.startsWith('0')) {
    cleaned = '+256' + cleaned.substring(1);
  } else if (!cleaned.startsWith('+')) {
    cleaned = '+256' + cleaned;
  }

  return cleaned;
};

/**
 * Bulk import referrals from CSV or array
 */
export const bulkCreateReferrals = async (
  referrerAccountId: number,
  phoneNumbers: string[],
  sourceOfReference: string = 'bulk_import',
): Promise<{ success: number; failed: number; errors: any[] }> => {
  try {
    const referrer = await User.findOne({ accountId: referrerAccountId });
    if (!referrer) {
      throw new Error('Referrer not found');
    }

    let success = 0;
    let failed = 0;
    const errors: any[] = [];

    for (const phone of phoneNumbers) {
      try {
        const formattedPhone = formatPhoneNumber(phone);

        // Check if referral already exists
        const existing = await Referral.findOne({
          referrerId: referrer._id,
          phoneNumber: formattedPhone,
        });

        if (existing) {
          failed++;
          errors.push({ phone, error: 'Already exists' });
          continue;
        }

        await Referral.create({
          referrerId: referrer._id,
          referrerAccountId: referrer.accountId,
          phoneNumber: formattedPhone,
          sourceOfReference,
        });

        success++;
      } catch (error) {
        failed++;
        errors.push({
          phone,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return { success, failed, errors };
  } catch (error) {
    console.error('Error in bulk create referrals:', error);
    throw error;
  }
};

/**
 * Get referral leaderboard
 */
export const getReferralLeaderboard = async (limit: number = 10) => {
  try {
    const leaderboard = await Referral.aggregate([
      {
        $match: {
          status: 'rewarded',
        },
      },
      {
        $group: {
          _id: '$referrerId',
          totalReferrals: { $sum: 1 },
          totalEarnings: { $sum: '$rewardAmount' },
        },
      },
      {
        $sort: { totalReferrals: -1 },
      },
      {
        $limit: limit,
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      {
        $unwind: '$user',
      },
      {
        $project: {
          username: '$user.username',
          accountId: '$user.accountId',
          photoURL: '$user.photoURL',
          totalReferrals: 1,
          totalEarnings: 1,
        },
      },
    ]);

    return leaderboard;
  } catch (error) {
    console.error('Error getting referral leaderboard:', error);
    throw error;
  }
};

/**
 * Fraud detection - Check for suspicious referral patterns (Device-based only)
 */
export const detectFraudulentReferrals = async (
  referrerId: mongoose.Types.ObjectId,
  currentUserDeviceId?: string,
): Promise<{
  isSuspicious: boolean;
  reasons: string[];
  details: any;
}> => {
  try {
    const referrals = await Referral.find({ referrerId });

    const reasons: string[] = [];
    const details: any = {};

    // Check if referrer is using their own device for referrals
    if (currentUserDeviceId) {
      const sameDeviceReferrals = referrals.filter(
        (ref) => ref.deviceId && ref.deviceId === currentUserDeviceId,
      );
      if (sameDeviceReferrals.length > 0) {
        reasons.push(
          `${sameDeviceReferrals.length} referral(s) created from referrer's own device`,
        );
        details.referrerDeviceMatches = sameDeviceReferrals.length;
      }
    }

    // Check for same device ID usage across different referrals
    const deviceCounts: { [key: string]: number } = {};
    referrals.forEach((ref) => {
      if (ref.deviceId) {
        deviceCounts[ref.deviceId] = (deviceCounts[ref.deviceId] || 0) + 1;
      }
    });

    const suspiciousDevices = Object.entries(deviceCounts).filter(
      ([_, count]) => count > 3,
    );
    if (suspiciousDevices.length > 0) {
      reasons.push('Multiple referrals from same device');
      details.suspiciousDevices = suspiciousDevices;
    }

    // Check for referrals created in quick succession (< 5 seconds apart)
    const sortedReferrals = referrals.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );

    let rapidReferrals = 0;
    for (let i = 1; i < sortedReferrals.length; i++) {
      const timeDiff =
        sortedReferrals[i].createdAt.getTime() -
        sortedReferrals[i - 1].createdAt.getTime();
      if (timeDiff < 5000) {
        // 5 seconds
        rapidReferrals++;
      }
    }

    if (rapidReferrals > 5) {
      reasons.push('Unusually rapid referral creation');
      details.rapidReferrals = rapidReferrals;
    }

    // Check for high number of referrals with low registration rate
    const registeredCount = referrals.filter((r) => r.registered).length;
    const registrationRate =
      referrals.length > 0 ? registeredCount / referrals.length : 0;

    if (referrals.length > 10 && registrationRate < 0.1) {
      reasons.push('Low registration rate (< 10%)');
      details.registrationRate = (registrationRate * 100).toFixed(2) + '%';
    }

    // Check for self-referral (same phone pattern)
    const referrerUser = await User.findById(referrerId);
    if (referrerUser?.phoneNumber) {
      const similarPhones = referrals.filter((ref) => {
        const refPhone = ref.phoneNumber.replace(/\D/g, '');
        const userPhone = referrerUser.phoneNumber.replace(/\D/g, '');
        // Check if phone numbers are similar (differ by only 1-2 digits)
        if (refPhone.length !== userPhone.length) return false;
        let differences = 0;
        for (let i = 0; i < refPhone.length; i++) {
          if (refPhone[i] !== userPhone[i]) differences++;
        }
        return differences <= 2 && differences > 0;
      });

      if (similarPhones.length > 0) {
        reasons.push('Potential self-referral detected');
        details.similarPhones = similarPhones.length;
      }
    }

    return {
      isSuspicious: reasons.length > 0,
      reasons,
      details,
    };
  } catch (error) {
    console.error('Error detecting fraudulent referrals:', error);
    throw error;
  }
};

/**
 * Get referral analytics by Device and Source
 */
export const getReferralAnalytics = async (
  referrerId: mongoose.Types.ObjectId,
): Promise<{
  byDevice: Array<{ device: string; count: number }>;
  bySource: Array<{ source: string; count: number }>;
}> => {
  try {
    const [deviceStats, sourceStats] = await Promise.all([
      // Group by Device
      Referral.aggregate([
        { $match: { referrerId, deviceId: { $ne: '' } } },
        { $group: { _id: '$deviceId', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
        { $project: { device: '$_id', count: 1, _id: 0 } },
      ]),

      // Group by Source
      Referral.aggregate([
        { $match: { referrerId } },
        { $group: { _id: '$sourceOfReference', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $project: { source: '$_id', count: 1, _id: 0 } },
      ]),
    ]);

    return {
      byDevice: deviceStats,
      bySource: sourceStats,
    };
  } catch (error) {
    console.error('Error getting referral analytics:', error);
    throw error;
  }
};

/**
 * Validate referral creation in real-time to prevent fraud (Device-based only)
 * Call this BEFORE creating a new referral
 */
export const validateReferralCreation = async (
  referrerId: mongoose.Types.ObjectId,
  phoneNumber: string,
  deviceId: string,
): Promise<{
  isValid: boolean;
  reasons: string[];
}> => {
  try {
    const reasons: string[] = [];

    // Get referrer's info
    const referrer = await User.findById(referrerId);
    if (!referrer) {
      reasons.push('Referrer not found');
      return { isValid: false, reasons };
    }

    // Check if referring their own phone number
    if (referrer.phoneNumber) {
      const cleanReferrerPhone = referrer.phoneNumber.replace(/\D/g, '');
      const cleanTargetPhone = phoneNumber.replace(/\D/g, '');

      if (cleanReferrerPhone === cleanTargetPhone) {
        reasons.push('Cannot refer your own phone number');
      }

      // Check for very similar phone numbers (1-2 digit difference)
      if (cleanReferrerPhone.length === cleanTargetPhone.length) {
        let differences = 0;
        for (let i = 0; i < cleanReferrerPhone.length; i++) {
          if (cleanReferrerPhone[i] !== cleanTargetPhone[i]) differences++;
        }
        if (differences <= 2 && differences > 0) {
          reasons.push('Phone number too similar to your own');
        }
      }
    }

    // Check existing referrals from this referrer
    const existingReferrals = await Referral.find({ referrerId });

    // Check if this specific phone was already referred
    const duplicatePhone = existingReferrals.find(
      (ref) => ref.phoneNumber === phoneNumber,
    );
    if (duplicatePhone) {
      reasons.push('This phone number has already been referred');
    }

    // Count referrals from same device
    if (deviceId) {
      const sameDeviceCount = existingReferrals.filter(
        (ref) => ref.deviceId && ref.deviceId === deviceId,
      ).length;

      if (sameDeviceCount >= 1) {
        reasons.push(
          `Too many referrals from this device (${sameDeviceCount} already created)`,
        );
      }
    }

    // Check for rapid referral creation (last 5 minutes)
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    const recentReferrals = existingReferrals.filter(
      (ref) => ref.createdAt >= fiveMinutesAgo,
    );

    // if (recentReferrals.length >= 10) {
    //   reasons.push('Too many referrals created in the last 5 minutes. Please slow down.');
    // }

    // Check daily limit
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayReferrals = existingReferrals.filter(
      (ref) => ref.createdAt >= todayStart,
    );

    // if (todayReferrals.length >= 50) {
    //   reasons.push('Daily referral limit reached (50 per day)');
    // }

    return {
      isValid: reasons.length === 0,
      reasons,
    };
  } catch (error) {
    console.error('Error validating referral creation:', error);
    return {
      isValid: false,
      reasons: ['Validation error occurred'],
    };
  }
};
