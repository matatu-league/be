// @ts-nocheck
import express from 'express';
import { Model } from 'mongoose';
import { handleNearbyPlayers } from '../../matatu/websocket/handlers/handleNearbyPlayers';
import { checkBlockStatus } from '../middleware/auth';
import { sendMessage } from '@common/services/sms';
import { validatePhone } from '@matatu/utils/payments';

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

  // If user does NOT exist, perform validation and creation logic
  if (!user) {
    // 1. Validate Phone Number to get Real Name
    let msisdn = normalizedPhone;
    if (msisdn.startsWith('0')) msisdn = '+256' + msisdn.slice(1);
    else if (msisdn.startsWith('256')) msisdn = '+' + msisdn;

    const validationRes = await validatePhone(msisdn);

    if (!validationRes.success || !validationRes.customer_name) {
      throw new Error('Validation Failed: Could not verify identity.');
    }

    const realName = validationRes.customer_name;

    // 2. Check if this Real Name already exists in the system (Unique Constraint)
    const existingNameUser = await UserModel.findOne({ names: realName });
    if (existingNameUser) {
      throw new Error(
        `The name "${realName}" is already linked to another account.`,
      );
    }

    // 3. Generate Username from First Name
    const rawFirstName = realName.split(' ')[0]; // e.g., "RONALD" from "RONALD JUUKO"
    let baseUsername = rawFirstName.toLowerCase();

    // Ensure username is unique
    let finalUsername = baseUsername;
    while (await UserModel.findOne({ username: finalUsername })) {
      finalUsername = `${baseUsername}${generateAccountId().toString().slice(0, 3)}`; 
    }

    const newAccountId = generateAccountId();

    user = await UserModel.create({
      accountId: newAccountId,
      uid: Date.now().toString(),
      username: finalUsername,
      names: realName, 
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
    // Existing user update logic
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
      models,
    );
    return userData || user;
  } catch (error) {
    console.error('Error fetching nearby players:', error);
    return user;
  }
};

// POST /otp/send
router.post('/send', async (req, res) => {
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

    if (!/^(02|03|07)\d{8}$/.test(normalizedPhone)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid phone number format.',
      });
    }

    // 🔒 ONE DEVICE ACCOUNT POLICY CHECK
    if (deviceId) {
      const existingDeviceUser = await User.findOne({ deviceId });

      // If a user exists for this device AND the phone number doesn't match
      if (
        existingDeviceUser &&
        existingDeviceUser.phoneNumber !== normalizedPhone
      ) {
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
          autoLogin: false,
        });
      }
    }

    let existingUser = await User.findOne({ phoneNumber: normalizedPhone });
    const isDemoAccount = normalizedPhone === DEMO_PHONE;

    // AUTO-LOGIN LOGIC (Existing User on same device)
    const shouldAutoLogin =
      isDemoAccount ||
      (existingUser && deviceId && existingUser.deviceId === deviceId) ||
      (existingUser && existingUser.username === normalizedPhone);

    if (shouldAutoLogin) {
      try {
        const user = await ensureUserExists(
          normalizedPhone,
          country,
          deviceId,
          fcmToken,
          User,
        );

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
      } catch (err) {
        return res.status(400).json({
          success: false,
          message: err.message || 'Auto-login failed',
        });
      }
    }

    // --- Standard OTP Flow ---

    // 🆕 VALIDATION CHECK BEFORE SENDING OTP OR AUTO-CREATING
    if (!existingUser) {
      let msisdn = normalizedPhone;
      if (msisdn.startsWith('0')) msisdn = '+256' + msisdn.slice(1);
      else if (msisdn.startsWith('256')) msisdn = '+' + msisdn;

      try {
        const validationRes = await validatePhone(msisdn);

        if (!validationRes.success || !validationRes.customer_name) {
          return res.status(400).json({
            success: false,
            message: 'Identity verification failed. Please check the number.',
          });
        }

        const realName = validationRes.customer_name;
        const duplicateNameUser = await User.findOne({ names: realName });
        if (duplicateNameUser) {
          return res.status(400).json({
            success: false,
            message: `The name "${realName}" is already linked to another account.`,
          });
        }
      } catch (valErr) {
        console.error('Pre-OTP Validation Error:', valErr);
        // If validation fails, we cannot proceed with creation (via SMS or Fallback)
        return res.status(500).json({
          success: false,
          message: 'Unable to verify identity at this time.',
        });
      }
    }

    const code = generateOTP();
    const smsPhone = convertToInternationalFormat(normalizedPhone);
    const message = `Your Matatu verification code is: ${code}`;
    console.log(code);

    try {
      // Attempt to send real SMS
      await sendMessage({ to: smsPhone, message });

      // Save OTP if successful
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
      console.error('📱 SMS send failed, switching to AUTO-VERIFY:', sendError.message);

      // --- 🚨 SMS FAILURE FALLBACK: AUTO-VERIFY & CREATE USER ---
      try {
        // 1. Create or Get User (bypassing OTP)
        const user = await ensureUserExists(
          normalizedPhone,
          country,
          deviceId,
          fcmToken,
          User,
        );

        // 2. Check Bonus
        const bonusResult = await checkAndClaimBonus(user);

        // 3. Prepare User Data
        const userData = await getUserData(user, country, deviceId, fcmToken, {
          User,
          Tournament,
          Prize,
          AppVersion,
        });

        // 4. Return success (as if they logged in)
        return res.status(200).json({
          success: true,
          message: 'SMS Service unavailable. Account auto-verified.',
          user: userData,
          autoLogin: true, // IMPORTANT: Tells frontend to go straight to home
          bonusClaimed: bonusResult.bonusClaimed,
          bonusAmount: bonusResult.bonusAmount || 0,
          bonusExpired: bonusResult.bonusExpired || false,
        });

      } catch (fallbackError) {
        console.error('Auto-verify fallback failed:', fallbackError);
        return res.status(500).json({
          success: false,
          message: fallbackError.message || 'Verification failed. Please try again.',
        });
      }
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

    try {
      const user = await ensureUserExists(
        normalizedPhone,
        country,
        deviceId,
        fcmToken,
        User,
      );

      const bonusResult = await checkAndClaimBonus(user);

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
    } catch (creationError: any) {
      console.error('Account creation failed:', creationError.message);
      return res.status(400).json({
        success: false,
        message: creationError.message || 'Account creation failed.',
      });
    }
  } catch (error) {
    console.error('OTP Verify Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Verification failed. Please try again.',
    });
  }
});

export default router;