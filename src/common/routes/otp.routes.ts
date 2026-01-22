// @ts-nocheck
import express from 'express';
import { Model } from 'mongoose';
import { handleNearbyPlayers } from '../../matatu/websocket/handlers/handleNearbyPlayers';
import { checkBlockStatus } from '../middleware/auth';
import { sendMessage } from '@common/services/sms';

const router = express.Router();

const generateOTP = () => Math.floor(1000 + Math.random() * 9000).toString();
const generateAccountId = () => Math.floor(10000000 + Math.random() * 90000000);

const DEMO_PHONE = '0712345678'; // Demo account phone number

const normalizePhoneNumber = (phoneNumber) => {
  let cleaned = phoneNumber.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+')) cleaned = cleaned.substring(1);
  if (cleaned.startsWith('256')) cleaned = '0' + cleaned.substring(3);
  if (!cleaned.startsWith('0')) cleaned = '0' + cleaned;
  return cleaned;
};

const convertToInternationalFormat = (phoneNumber) => {
  let cleaned = phoneNumber.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('0')) return '256' + cleaned.substring(1);
  if (!cleaned.startsWith('256')) return '256' + cleaned;
  return cleaned;
};

// Check and claim active bonus if valid
const checkAndClaimBonus = async (user) => {
  if (!user.activeBonus || user.activeBonus.status !== 'pending') {
    return { bonusClaimed: false };
  }

  // Check if bonus has expired
  if (new Date(user.activeBonus.expiresAt) < new Date()) {
    user.activeBonus.status = 'expired';
    await user.save();
    return { bonusClaimed: false, bonusExpired: true };
  }

  // Claim the bonus
  const bonusAmount = user.activeBonus.amount;
  user.balance += bonusAmount;
  user.activeBonus.claimedAt = new Date();
  user.activeBonus.status = 'claimed';
  await user.save();

  console.log(`🎉 Bonus claimed: ${user.username} received ${bonusAmount} UGX`);

  return {
    bonusClaimed: true,
    bonusAmount: bonusAmount,
    newBalance: user.balance,
  };
};

// Updated: Accepts UserModel
const ensureUserExists = async (
  normalizedPhone,
  country,
  deviceId,
  fcmToken,
  UserModel: Model<any>,
) => {
  let user = await UserModel.findOne({ phoneNumber: normalizedPhone });

  if (!user) {
    const newAccountId = generateAccountId();
    user = await UserModel.create({
      accountId: newAccountId,
      uid: Date.now().toString(),
      username: `Player_${newAccountId}`,
      phoneNumber: normalizedPhone,
      balance: 500,
      country: country,
      deviceId: deviceId || '',
      fcmToken: fcmToken || '',
      isAI: false,
      gamesPlayed: 0,
      gamesWon: 0,
      rank: {},
      createdAt: new Date(),
      lastActive: new Date(),
    });
  } else {
    let updated = false;
    if (deviceId && user.deviceId !== deviceId) {
      user.deviceId = deviceId;
      updated = true;
    }
    if (country && user.country !== country) {
      user.country = country;
      updated = true;
    }
    if (fcmToken && user.fcmToken !== fcmToken) {
      user.fcmToken = fcmToken;
      updated = true;
    }
    if (updated) await user.save();
  }

  return user;
};

// Updated: Accepts models object
const getUserData = async (user, country, deviceId, fcmToken, models) => {
  try {
    const userData = await handleNearbyPlayers(
      user._id.toString(),
      country || '',
      deviceId || null,
      fcmToken || null,
      models, // ✅ Pass models to handler
    );
    return userData || user;
  } catch (error) {
    console.error('Error fetching nearby players:', error);
    return user;
  }
};

// POST /otp/send
router.post('/send', async (req, res) => {
  // ✅ Extract models
  if (!req.db)
    return res
      .status(500)
      .json({ success: false, message: 'DB Context Missing' });
  const { User, Otp, Tournament, Prize, AppVersion } = req.db;

  try {
    const { phoneNumber, deviceId, country, fcmToken } = req.body;

    if (!phoneNumber) {
      return res
        .status(400)
        .json({ success: false, message: 'Phone number is required' });
    }

    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    if (!normalizedPhone.startsWith('07') || normalizedPhone.length !== 10) {
      return res.status(400).json({
        success: false,
        message:
          'Invalid phone number format. Must be a valid Ugandan number (07XXXXXXXX)',
      });
    }

    // 🔒 ONE DEVICE ACCOUNT POLICY CHECK
    if (deviceId) {
      const existingDeviceUser = await User.findOne({ deviceId });

      // If a user exists for this device AND the phone number doesn't match the one being entered
      if (
        existingDeviceUser &&
        existingDeviceUser.phoneNumber !== normalizedPhone
      ) {
        console.log(
          `🔒 Device ${deviceId} is restricted to user ${existingDeviceUser.phoneNumber}. Blocking ${normalizedPhone}.`,
        );

        // Get full data for the bound user to allow "Continue as..."
        const boundUserData = await getUserData(
          existingDeviceUser,
          country,
          deviceId,
          fcmToken,
          { User, Tournament, Prize, AppVersion },
        );

        return res.status(200).json({
          success: true,
          status: 'DEVICE_BOUND',
          message: 'This device is linked to another account.',
          user: boundUserData,
          autoLogin: false, // Explicitly false so frontend shows the bound UI
        });
      }
    }

    let existingUser = await User.findOne({ phoneNumber: normalizedPhone });
    const isDemoAccount = normalizedPhone === DEMO_PHONE;

    // AUTO-LOGIN LOGIC
    // Only auto-login if the user ALREADY exists and matches criteria.
    // If account is not found, shouldAutoLogin will be false (except for demo), preventing creation here.
    const shouldAutoLogin =
      isDemoAccount ||
      (existingUser && deviceId && existingUser.deviceId === deviceId) ||
      (existingUser && existingUser.username === normalizedPhone);

    if (shouldAutoLogin) {
      // Ensure user exists (for Demo account creation or existing user updates)
      const user = await ensureUserExists(
        normalizedPhone,
        country,
        deviceId,
        fcmToken,
        User,
      );

      // Check and claim bonus
      const bonusResult = await checkAndClaimBonus(user);

      const userData = await getUserData(user, country, deviceId, fcmToken, {
        User,
        Tournament,
        Prize,
        AppVersion,
      });

      return res.status(200).json({
        success: true,
        message: 'Auto-login successful',
        user: userData,
        autoLogin: true,
        bonusClaimed: bonusResult.bonusClaimed,
        bonusAmount: bonusResult.bonusAmount || 0,
        bonusExpired: bonusResult.bonusExpired || false,
      });
    }

    // --- Standard OTP Flow (Real SMS) ---
    // If code reaches here, the user either does not exist OR exists but is on a new device.
    // We must verify ownership via SMS.

    const code = generateOTP();
    const smsPhone = convertToInternationalFormat(normalizedPhone);
    const message = `Your Matatu verification code is: ${code}`;
    console.log(code);
    try {
      // Send real SMS
      await sendMessage({ to: smsPhone, message });

      // Save OTP to database
      await Otp.findOneAndUpdate(
        { phoneNumber: normalizedPhone },
        {
          otp: code,
          channel: 'sms',
          createdAt: new Date(),
        },
        { upsert: true, new: true },
      );

      return res.status(200).json({
        success: true,
        message: 'OTP sent successfully via SMS',
        channel: 'sms',
        phoneNumber: normalizedPhone,
      });
    } catch (sendError) {
      console.error('📱 SMS send failed:', sendError.message);

      // STRICT MODIFICATION:
      // Previously, this block auto-created accounts as a fallback.
      // This has been removed to ensure users MUST verify via OTP to create an account.

      return res.status(500).json({
        success: false,
        message:
          'Failed to send verification code. Please check your number or try again later.',
      });
    }
  } catch (error) {
    console.error('OTP Send Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error processing request. Please try again.',
    });
  }
});

// POST /otp/verify
router.post('/verify', checkBlockStatus, async (req, res) => {
  // ✅ Extract models
  if (!req.db)
    return res
      .status(500)
      .json({ success: false, message: 'DB Context Missing' });
  const { User, Otp, Tournament, Prize, AppVersion } = req.db;

  try {
    const { phoneNumber, code, country, deviceId, fcmToken } = req.body;

    if (!phoneNumber || !code) {
      return res.status(400).json({
        success: false,
        message: 'Phone number and code are required',
      });
    }

    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    const record = await Otp.findOne({ phoneNumber: normalizedPhone });

    if (!record) {
      return res.status(400).json({
        success: false,
        message: 'OTP expired or not found. Please request a new code.',
      });
    }

    const otpAge = Date.now() - new Date(record.createdAt).getTime();
    const fiveMinutes = 5 * 60 * 1000;

    if (otpAge > fiveMinutes) {
      await Otp.deleteOne({ _id: record._id });
      return res.status(400).json({
        success: false,
        message: 'OTP has expired. Please request a new code.',
      });
    }

    if (record.otp !== code) {
      return res.status(400).json({
        success: false,
        message: 'Invalid verification code',
      });
    }

    await Otp.deleteOne({ _id: record._id });

    // ✅ ACCOUNT CREATION POINT
    // This is the ONLY place a new account is created for non-demo users.
    // ensureUserExists will create the user if they don't exist.
    const user = await ensureUserExists(
      normalizedPhone,
      country,
      deviceId,
      fcmToken,
      User,
    );

    // Check and claim bonus for existing users
    const bonusResult = await checkAndClaimBonus(user);

    // ✅ Pass all needed models
    const userData = await getUserData(user, country, deviceId, fcmToken, {
      User,
      Tournament,
      Prize,
      AppVersion,
    });

    return res.status(200).json({
      success: true,
      message: 'Verification successful',
      user: userData,
      bonusClaimed: bonusResult.bonusClaimed,
      bonusAmount: bonusResult.bonusAmount || 0,
      bonusExpired: bonusResult.bonusExpired || false,
    });
  } catch (error) {
    console.error('OTP Verify Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Verification failed. Please try again.',
    });
  }
});

export default router;
