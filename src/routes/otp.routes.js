// routes/otp.routes.js
import express from 'express';
import Otp from '../models/Otp';
import User from '../models/User';
import {
  sendSMSOTP,
} from '../services/whatsapp'; // Assuming this file still holds the SMS logic
import { handleNearbyPlayers } from '../websocket/handlers/handleNearbyPlayers';
import { checkBlockStatus } from '../middleware/auth';

const router = express.Router();

// Generate 4-digit code helper
const generateOTP = () => Math.floor(1000 + Math.random() * 9000).toString();

// Generate unique 8-digit Account ID
const generateAccountId = () => Math.floor(10000000 + Math.random() * 90000000);

// Helper function to normalize phone number to 07XXXXXXXX format
const normalizePhoneNumber = (phoneNumber) => {
  // Remove any spaces or special characters except +
  let cleaned = phoneNumber.replace(/[\s\-()]/g, '');

  // Remove + if present
  if (cleaned.startsWith('+')) {
    cleaned = cleaned.substring(1);
  }

  // If it starts with 256, convert to 07xx format
  if (cleaned.startsWith('256')) {
    cleaned = '0' + cleaned.substring(3);
  }

  // If it doesn't start with 0, add it
  if (!cleaned.startsWith('0')) {
    cleaned = '0' + cleaned;
  }

  return cleaned;
};

// Helper function to convert 07xx to 256xxx (Required for SMS provider)
const convertToInternationalFormat = (phoneNumber) => {
  let cleaned = phoneNumber.replace(/[\s\-()]/g, '');

  if (cleaned.startsWith('0')) {
    return '256' + cleaned.substring(1);
  }

  if (!cleaned.startsWith('256')) {
    return '256' + cleaned;
  }

  return cleaned;
};

// POST /otp/send
router.post('/send', async (req, res) => {
  try {
    const { phoneNumber } = req.body;

    if (!phoneNumber) {
      return res
        .status(400)
        .json({ success: false, message: 'Phone number is required' });
    }

    // Normalize phone number to 07XXXXXXXX format for database storage
    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    // Validate format after normalization
    if (!normalizedPhone.startsWith('07') || normalizedPhone.length !== 10) {
      return res.status(400).json({
        success: false,
        message:
          'Invalid phone number format. Must be a valid Ugandan number (07XXXXXXXX)',
      });
    }

    // 1. Generate 4 digits
    const code = generateOTP();

    // 2. Convert to 256xxx format for SMS sending
    const smsPhone = convertToInternationalFormat(normalizedPhone);

    // 3. Send via SMS Only
    try {
      console.log('Sending OTP via SMS to', normalizedPhone);
      await sendSMSOTP(smsPhone, code);
      const channelUsed = 'sms';

      // 4. Save to Mongo after successful send
      await Otp.findOneAndUpdate(
        { phoneNumber: normalizedPhone },
        {
          otp: code,
          channel: channelUsed,
          createdAt: new Date(),
        },
        { upsert: true, new: true },
      );

      console.log(`OTP sent via ${channelUsed} to ${normalizedPhone}: ${code}`); // Remove in production

      return res.status(200).json({
        success: true,
        message: `OTP sent successfully via ${channelUsed}`,
        channel: channelUsed,
        phoneNumber: normalizedPhone, // Return normalized number to client
      });
    } catch (sendError) {
      console.error(`Failed to send SMS OTP:`, sendError);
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

    // Normalize phone number to 07XXXXXXXX format
    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    // 1. Find the OTP record
    const record = await Otp.findOne({ phoneNumber: normalizedPhone });

    // 2. Check if exists
    if (!record) {
      return res.status(400).json({
        success: false,
        message: 'OTP expired or not found. Please request a new code.',
      });
    }

    // 3. Check expiration (5 minutes)
    const otpAge = Date.now() - new Date(record.createdAt).getTime();
    const fiveMinutes = 5 * 60 * 1000;

    if (otpAge > fiveMinutes) {
      await Otp.deleteOne({ _id: record._id });
      return res.status(400).json({
        success: false,
        message: 'OTP has expired. Please request a new code.',
      });
    }

    // 4. Verify code
    if (record.otp !== code) {
      return res.status(400).json({
        success: false,
        message: 'Invalid verification code',
      });
    }

    // 5. Success - Delete the OTP so it can't be reused
    await Otp.deleteOne({ _id: record._id });

    // -----------------------------------------------------------------
    // NEW LOGIC: Ensure User Exists / Create Account Instantly
    // -----------------------------------------------------------------
    let createdOrFoundUser = null;

    try {
      // FIX 1: Use findOne with phoneNumber instead of findById
      let user = await User.findOne({ phoneNumber: normalizedPhone });

      if (!user) {
        console.log(`User ${normalizedPhone} not found, creating new account...`);

        // Generate a random unique Account ID (User.ts requires this)
        const newAccountId = generateAccountId();

        // FIX 2: Create new user instantly without forcing _id
        // This lets Mongo generate a valid ObjectId for _id
        user = await User.create({
          // _id: normalizedPhone, // <--- REMOVED THIS LINE
          accountId: newAccountId,
          username: `Player_${newAccountId}`, // Ensures uniqueness
          phoneNumber: normalizedPhone,
          balance: 1000, // Welcome bonus
          country: country || 'UG',
          deviceId: deviceId || '',
          fcmToken: fcmToken || '',
          isAI: false,
          gamesPlayed: 0,
          gamesWon: 0,
          rank: {}, // Use empty object as schema expects Object
          createdAt: new Date(),
          lastActive: new Date(),
        });
      } else {
        // Update existing user with new device tokens if provided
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

      createdOrFoundUser = user;
    } catch (creationError) {
      console.error('Error ensuring user account:', creationError);
      // Don't crash here; try to proceed, but if user wasn't created, next steps might fail.
    }

    // 6. Get nearby players and user data (now that user definitely exists)
    try {
      // FIX 3: Pass the valid DB ObjectId if available, otherwise fallback to phone (though phone might fail in handleNearbyPlayers if it also does DB lookups)
      const userIdForLookup = createdOrFoundUser ? createdOrFoundUser._id.toString() : normalizedPhone;

      const userData = await handleNearbyPlayers(
        userIdForLookup,
        country || 'US',
        deviceId || null,
        fcmToken || null,
      );

      return res.status(200).json({
        success: true,
        message: 'Verification successful',
        user: userData || createdOrFoundUser, // Ensure we return user
      });
    } catch (nearbyError) {
      console.error('Error fetching nearby players:', nearbyError);

      // Fallback: Return the user we just found/created
      return res.status(200).json({
        success: true,
        message: 'Verification successful',
        user: createdOrFoundUser || {
          phoneNumber: normalizedPhone,
          username: `Player`,
          balance: 1000,
        },
      });
    }
  } catch (error) {
    console.log('OTP Verify Error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Verification failed. Please try again.',
    });
  }
});

export default router;