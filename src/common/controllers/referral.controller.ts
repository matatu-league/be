// @ts-nocheck
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Referral from '../models/Referral';
import User from '../models/User';
import { sendMessage } from '../services/payments/sms';
import {
  validateReferralCreation,
  detectFraudulentReferrals,
  getReferralAnalytics,
  convertToMSISDN,
  convertToLocalFormat,
  validatePhoneNumber,
} from '../../matatu/utils/referral.util';

// Get player referrals by accountId with stats
export const getPlayerReferrals = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.user;

    // Find the user
    const user = await User.findOne({ accountId: Number(accountId) });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Get all referrals for this user
    const referrals = await Referral.find({ referrerId: user._id })
      .populate('registeredUserId', 'username accountId photoURL')
      .sort({ createdAt: -1 })
      .lean();

    // Calculate stats
    const stats = {
      totalReferrals: referrals.length,
      approved: referrals.filter((r) => r.status === 'rewarded').length,
      pending: referrals.filter((r) => r.status === 'pending').length,
      waitingForDeposit: referrals.filter(
        (r) => r.status === 'waiting_for_deposit',
      ).length,
      rejected: referrals.filter((r) => r.status === 'rejected').length,
      totalEarnings: referrals.reduce(
        (sum, r) => sum + (r.rewardAmount || 0),
        0,
      ),
      registered: referrals.filter((r) => r.registered).length,
    };

    return res.status(200).json({
      success: true,
      data: {
        referrals,
        stats,
      },
    });
  } catch (error) {
    console.error('Error fetching player referrals:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch referrals',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

// Send referral request via SMS
export const sendReferralRequest = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.user;
    const { phoneNumbers } = req.body;

    // Validate input
    if (
      !phoneNumbers ||
      !Array.isArray(phoneNumbers) ||
      phoneNumbers.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Phone numbers array is required',
      });
    }

    // Find the referrer
    const referrer = await User.findOne({ accountId: Number(accountId) });
    if (!referrer) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Capture device ID
    const deviceId = req.headers['x-device-id'] || req.body.deviceId || '';

    // Create referral message with username
    const referralMessage = `Hey! ${
      referrer.username || 'Your friend'
    } invited you to join Matatu League and get bonus coins! Use code: ${
      referrer.accountId
    }. Download: [APP_LINK]`;

    // Step 1: Convert all phone numbers to local format and check for duplicates
    const normalizedPhones = phoneNumbers.map((phone: string) => {
      const msisdn = convertToMSISDN(phone);
      const localFormat = convertToLocalFormat(msisdn);
      return {
        original: phone,
        msisdn,
        localFormat,
      };
    });

    // Check for existing referrals for this referrer with these phone numbers
    const localFormats = normalizedPhones.map((p) => p.localFormat);
    const existingReferrals = await Referral.find({
      referrerId: referrer._id,
      phoneNumber: { $in: localFormats },
    }).select('phoneNumber');

    const existingPhoneSet = new Set(
      existingReferrals.map((r) => r.phoneNumber),
    );

    // Process each phone number: validate and create referral
    const referralPromises = normalizedPhones.map(async (phoneData) => {
      try {
        const { original, msisdn, localFormat } = phoneData;

        // Check if this phone number already exists for this referrer
        if (existingPhoneSet.has(localFormat)) {
          return {
            phoneNumber: original,
            localFormat,
            success: false,
            status: 'duplicate',
            rejectionReason: 'Phone number already referred by this user',
            message: 'Duplicate referral - already exists',
            smsSent: false,
          };
        }

        // Step 2: Validate phone number with API
        let phoneValidationError = null;
        try {
          await validatePhoneNumber(msisdn);
        } catch (validationError) {
          phoneValidationError =
            validationError instanceof Error
              ? validationError.message
              : 'Phone validation failed';
        }

        // Step 3: Check business logic validation (limits, etc.)
        let businessValidationError = null;
        let businessValidation = { isValid: true, reasons: [] };

        try {
          businessValidation = await validateReferralCreation(
            referrer._id,
            localFormat,
            deviceId as string,
          );

          if (!businessValidation.isValid) {
            businessValidationError = businessValidation.reasons.join(', ');
          }
        } catch (error) {
          businessValidationError =
            error instanceof Error
              ? error.message
              : 'Business validation failed';
        }

        // Determine overall status and rejection reason
        let status: 'pending' | 'rejected' = 'pending';
        let rejectionReason: string | undefined = undefined;

        if (phoneValidationError || businessValidationError) {
          status = 'rejected';
          const reasons = [phoneValidationError, businessValidationError]
            .filter(Boolean)
            .join('; ');
          rejectionReason = reasons;
        }

        // Step 4: Create referral record (even if validation failed)
        const referral = await Referral.create({
          referrerId: referrer._id,
          referrerAccountId: referrer.accountId,
          phoneNumber: localFormat, // Store in DB with 0...
          sourceOfReference: 'sms',
          status,
          rejectionReason,
          deviceId,
          smsSent: false,
          smsError: null,
        });

        // Step 5: Send SMS if status is pending
        let smsSent = false;
        let smsError = null;

        if (status === 'pending') {
          try {
            await sendMessage({
              to: original, // Send to original format
              message: referralMessage,
            });
            smsSent = true;

            // Update referral with SMS success
            await Referral.findByIdAndUpdate(referral._id, {
              smsSent: true,
            });
          } catch (smsErr) {
            console.error(`SMS sending error for ${original}:`, smsErr);
            smsError =
              smsErr instanceof Error ? smsErr.message : 'SMS sending failed';

            // Update referral with SMS failure
            await Referral.findByIdAndUpdate(referral._id, {
              smsSent: false,
              smsError: smsError,
            });
          }
        }

        return {
          phoneNumber: original,
          localFormat,
          success: status === 'pending',
          status,
          rejectionReason,
          referralId: referral._id,
          smsSent,
          smsError,
          message:
            status === 'pending'
              ? smsSent
                ? 'Referral created and SMS sent successfully'
                : `Referral created but SMS failed: ${smsError}`
              : `Referral rejected: ${rejectionReason}`,
        };
      } catch (error) {
        // Check if it's a duplicate key error from MongoDB
        if (error.code === 11000 || error.message?.includes('duplicate')) {
          return {
            phoneNumber: phoneData.original,
            localFormat: phoneData.localFormat,
            success: false,
            status: 'duplicate',
            rejectionReason: 'Phone number already referred by this user',
            message: 'Duplicate referral - already exists',
            smsSent: false,
          };
        }

        // If we fail to create the referral record itself, try one more time with rejected status
        try {
          const fallbackReason =
            error instanceof Error
              ? error.message
              : 'Failed to create referral';

          const referral = await Referral.create({
            referrerId: referrer._id,
            referrerAccountId: referrer.accountId,
            phoneNumber: phoneData.localFormat,
            sourceOfReference: 'sms',
            status: 'rejected',
            rejectionReason: fallbackReason,
            deviceId,
            smsSent: false,
            smsError: null,
          });

          return {
            phoneNumber: phoneData.original,
            localFormat: phoneData.localFormat,
            success: false,
            status: 'rejected',
            rejectionReason: fallbackReason,
            referralId: referral._id,
            smsSent: false,
            message: `Referral rejected: ${fallbackReason}`,
          };
        } catch (finalError) {
          // Check again for duplicate error
          if (
            finalError.code === 11000 ||
            finalError.message?.includes('duplicate')
          ) {
            return {
              phoneNumber: phoneData.original,
              localFormat: phoneData.localFormat,
              success: false,
              status: 'duplicate',
              rejectionReason: 'Phone number already referred by this user',
              message: 'Duplicate referral - already exists',
              smsSent: false,
            };
          }

          // Absolute last resort - couldn't even create a rejected record
          return {
            phoneNumber: phoneData.original,
            success: false,
            status: 'failed',
            message:
              finalError instanceof Error
                ? finalError.message
                : 'Critical error: could not create referral record',
            smsSent: false,
          };
        }
      }
    });

    const referralResults = await Promise.all(referralPromises);

    // Categorize results
    const successCount = referralResults.filter(
      (r) => r.status === 'pending',
    ).length;
    const rejectedCount = referralResults.filter(
      (r) => r.status === 'rejected',
    ).length;
    const duplicateCount = referralResults.filter(
      (r) => r.status === 'duplicate',
    ).length;
    const failedCount = referralResults.filter(
      (r) => r.status === 'failed',
    ).length;
    const smsSentCount = referralResults.filter((r) => r.smsSent).length;
    const smsFailedCount = referralResults.filter(
      (r) => r.status === 'pending' && !r.smsSent,
    ).length;

    return res.status(200).json({
      success: true,
      message: 'Referral requests processed',
      data: {
        totalRequested: phoneNumbers.length,
        successful: successCount,
        rejected: rejectedCount,
        duplicates: duplicateCount,
        failed: failedCount,
        smsSent: smsSentCount,
        smsFailed: smsFailedCount,
        referralResults,
      },
    });
  } catch (error) {
    console.error('Error sending referral request:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to send referral requests',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};
// Create a new referral manually
export const createReferral = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;
    const { phoneNumber, sourceOfReference = 'direct' } = req.body;

    if (!phoneNumber) {
      return res.status(400).json({
        success: false,
        message: 'Phone number is required',
      });
    }

    const referrer = await User.findOne({ accountId: Number(accountId) });
    if (!referrer) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Check if referral already exists
    const existingReferral = await Referral.findOne({
      referrerId: referrer._id,
      phoneNumber,
    });

    if (existingReferral) {
      return res.status(400).json({
        success: false,
        message: 'Referral already exists for this phone number',
      });
    }

    // Capture device ID (IP address validation removed)
    const deviceId = req.headers['x-device-id'] || req.body.deviceId || '';

    const referral = await Referral.create({
      referrerId: referrer._id,
      referrerAccountId: referrer.accountId,
      phoneNumber,
      sourceOfReference,
      deviceId,
    });

    return res.status(201).json({
      success: true,
      message: 'Referral created successfully',
      data: referral,
    });
  } catch (error) {
    console.error('Error creating referral:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create referral',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

// Update referral status
export const updateReferralStatus = async (req: Request, res: Response) => {
  try {
    const { referralId } = req.params;
    const { status, rejectionReason, rewardAmount, addedCredit } = req.body;

    const referral = await Referral.findById(referralId);
    if (!referral) {
      return res.status(404).json({
        success: false,
        message: 'Referral not found',
      });
    }

    // Update referral
    referral.status = status || referral.status;
    if (rejectionReason) referral.rejectionReason = rejectionReason;
    if (addedCredit !== undefined) referral.addedCredit = addedCredit;
    if (rewardAmount !== undefined) referral.rewardAmount = rewardAmount;

    // Set rewarded date if status is rewarded
    if (status === 'rewarded' && !referral.rewardedAt) {
      referral.rewardedAt = new Date();

      // Update referrer's balance
      if (rewardAmount > 0) {
        await User.findByIdAndUpdate(referral.referrerId, {
          $inc: { balance: rewardAmount },
        });
      }
    }

    await referral.save();

    return res.status(200).json({
      success: true,
      message: 'Referral updated successfully',
      data: referral,
    });
  } catch (error) {
    console.error('Error updating referral:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update referral',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

// Mark referral as registered (called when referred user signs up)
export const markReferralRegistered = async (
  phoneNumber: string,
  userId: mongoose.Types.ObjectId,
) => {
  try {
    const referral = await Referral.findOne({
      phoneNumber,
      registered: false,
    });

    if (referral) {
      referral.registered = true;
      referral.registeredUserId = userId;
      referral.registeredAt = new Date();
      referral.status = 'waiting_for_deposit';
      await referral.save();

      return referral;
    }

    return null;
  } catch (error) {
    console.error('Error marking referral as registered:', error);
    return null;
  }
};

// Get referral stats for dashboard
export const getReferralStats = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;

    const user = await User.findOne({ accountId: Number(accountId) });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    const stats = await Referral.aggregate([
      { $match: { referrerId: user._id } },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          totalEarnings: { $sum: '$rewardAmount' },
        },
      },
    ]);

    const formattedStats = {
      total: 0,
      pending: 0,
      waiting_for_deposit: 0,
      rejected: 0,
      rewarded: 0,
      totalEarnings: 0,
    };

    stats.forEach((stat) => {
      formattedStats.total += stat.count;
      formattedStats[stat._id as keyof typeof formattedStats] = stat.count;
      formattedStats.totalEarnings += stat.totalEarnings || 0;
    });

    return res.status(200).json({
      success: true,
      data: formattedStats,
    });
  } catch (error) {
    console.error('Error fetching referral stats:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch referral stats',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

// Delete a referral
export const deleteReferral = async (req: Request, res: Response) => {
  try {
    const { referralId } = req.params;

    const referral = await Referral.findByIdAndDelete(referralId);
    if (!referral) {
      return res.status(404).json({
        success: false,
        message: 'Referral not found',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Referral deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting referral:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete referral',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

// Check for fraudulent referral patterns (IP validation removed)
export const checkFraudulentPatterns = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;

    const user = await User.findOne({ accountId: Number(accountId) });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Get current user's device ID only (no IP)
    const currentUserDeviceId = req.headers['x-device-id'] || '';

    const fraudCheck = await detectFraudulentReferrals(
      user._id,
      currentUserDeviceId as string,
    );

    return res.status(200).json({
      success: true,
      data: fraudCheck,
    });
  } catch (error) {
    console.error('Error checking fraudulent patterns:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to check fraudulent patterns',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

// Get referral analytics (IP, Device, Source breakdown)
export const getReferralAnalyticsData = async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;

    const user = await User.findOne({ accountId: Number(accountId) });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    const analytics = await getReferralAnalytics(user._id);

    return res.status(200).json({
      success: true,
      data: analytics,
    });
  } catch (error) {
    console.error('Error getting referral analytics:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to get referral analytics',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};
