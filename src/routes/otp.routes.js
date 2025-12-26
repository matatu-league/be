import express from 'express';
import Otp from '../models/Otp';
import User from '../models/User';
import { sendSMSOTP } from '../services/whatsapp';
import { handleNearbyPlayers } from '../websocket/handlers/handleNearbyPlayers';
import { checkBlockStatus } from '../middleware/auth';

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

const ensureUserExists = async (normalizedPhone, country, deviceId, fcmToken) => {
  let user = await User.findOne({ phoneNumber: normalizedPhone });

  if (!user) {
    const newAccountId = generateAccountId();
    user = await User.create({
      accountId: newAccountId,
      username: `Player_${newAccountId}`,
      phoneNumber: normalizedPhone,
      balance: 1000,
      country: country || 'US',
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
    if (fcmToken && user.fcmToken !== fcmToken) {
      user.fcmToken = fcmToken;
      updated = true;
    }
    if (updated) await user.save();
  }

  return user;
};

const getUserData = async (user, country, deviceId, fcmToken) => {
  try {
    const userData = await handleNearbyPlayers(
      user._id.toString(),
      country || 'US',
      deviceId || null,
      fcmToken || null,
    );
    return userData || user;
  } catch (error) {
    console.error('Error fetching nearby players:', error);
    return user;
  }
};

// POST /otp/send
router.post('/send', async (req, res) => {
  try {
    const { phoneNumber, deviceId, country, fcmToken } = req.body;

    if (!phoneNumber) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    if (!normalizedPhone.startsWith('07') || normalizedPhone.length !== 10) {
      return res.status(400).json({
        success: false,
        message: 'Invalid phone number format. Must be a valid Ugandan number (07XXXXXXXX)',
      });
    }

    const existingUser = await User.findOne({ phoneNumber: normalizedPhone });
    const isDemoAccount = normalizedPhone === DEMO_PHONE;

    // AUTO-LOGIN LOGIC
    // 1. Demo Account: Always auto-login
    // 2. Device ID Match: If user exists and deviceId matches, auto-login
    // 3. Username Match: Legacy check if username is phone number
    const shouldAutoLogin = 
      isDemoAccount || 
      (existingUser && deviceId && existingUser.deviceId === deviceId) ||
      (existingUser && existingUser.username === normalizedPhone);

    if (shouldAutoLogin) {
      console.log(`Auto-login triggered for ${normalizedPhone}. Reason: ${isDemoAccount ? 'Demo Account' : 'Device/User Match'}`);
      
      // Ensure user exists (creates account for Demo if missing, updates tokens for others)
      const user = await ensureUserExists(normalizedPhone, country, deviceId, fcmToken);
      const userData = await getUserData(user, country, deviceId, fcmToken);
      
      return res.status(200).json({
        success: true,
        message: 'Auto-login successful',
        user: userData,
        autoLogin: true,
      });
    }

    // --- Standard OTP Flow ---

    const code = generateOTP();
    const smsPhone = convertToInternationalFormat(normalizedPhone);

    // Try to send SMS
    try {
      console.log('Sending OTP via SMS to', normalizedPhone);
      await sendSMSOTP(smsPhone, code);

      await Otp.findOneAndUpdate(
        { phoneNumber: normalizedPhone },
        {
          otp: code,
          channel: 'sms',
          createdAt: new Date(),
        },
        { upsert: true, new: true },
      );

      console.log(`OTP sent via SMS to ${normalizedPhone}: ${code}`);

      return res.status(200).json({
        success: true,
        message: 'OTP sent successfully via SMS',
        channel: 'sms',
        phoneNumber: normalizedPhone,
      });
    } catch (sendError) {
      console.error('Failed to send SMS OTP:', sendError);

      // Auto-login fallback when SMS fails (only for non-demo accounts, though demo is handled above now)
      if (!isDemoAccount) {
        console.log('Auto-login: SMS send failed, logging in user');
        const user = await ensureUserExists(normalizedPhone, country, deviceId, fcmToken);
        const userData = await getUserData(user, country, deviceId, fcmToken);

        return res.status(200).json({
          success: true,
          message: 'Auto-login successful (SMS unavailable)',
          user: userData,
          autoLogin: true,
        });
      }

      return res.status(500).json({
        success: false,
        message: 'Failed to send OTP message. Please try again later.',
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

    // Ensure user exists
    const user = await ensureUserExists(normalizedPhone, country, deviceId, fcmToken);
    const userData = await getUserData(user, country, deviceId, fcmToken);

    return res.status(200).json({
      success: true,
      message: 'Verification successful',
      user: userData,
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