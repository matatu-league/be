// routes/otp.routes.js
import express from 'express';
import Otp from '../models/Otp';
import {
  sendWhatsAppOTP,
  sendSMSOTP,
  isWhatsAppUser,
  sendOTPSmart,
} from '../services/whatsapp';
import { handleNearbyPlayers } from '../websocket/handlers/handleNearbyPlayers';
// import { handleNearbyPlayers } from '../services/nearbyPlayers';

const router = express.Router();

// Generate 4-digit code helper
const generateOTP = () => Math.floor(1000 + Math.random() * 9000).toString();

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

// Helper function to convert 07xx to 256xxx for WhatsApp
const convertToWhatsAppFormat = (phoneNumber) => {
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
    const { phoneNumber, channel } = req.body; // channel is optional now

    if (!phoneNumber) {
      return res
        .status(400)
        .json({ success: false, message: 'Phone number is required' });
    }

    // Normalize phone number to 07XXXXXXXX format for database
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

    let usedChannel = channel;
    let channelUsed = null;

    // Convert to 256xxx format for WhatsApp sending
    const whatsappPhone = convertToWhatsAppFormat(normalizedPhone);

    // 2. Determine sending strategy
    try {
      if (!channel || channel === 'auto') {
        // AUTO MODE: Check WhatsApp availability and send accordingly
        console.log('Auto-detecting best channel for', normalizedPhone);
        const result = await sendOTPSmart(whatsappPhone, code);
        channelUsed = result.channel;
      }
      // else if (channel === 'whatsapp') {
      //   // WHATSAPP MODE: Try WhatsApp, fallback to SMS if user not on WhatsApp
      //   console.log('Attempting WhatsApp first for', normalizedPhone);
      //   const onWhatsApp = await isWhatsAppUser(whatsappPhone);

      //   if (onWhatsApp) {
      //     await sendWhatsAppOTP(whatsappPhone, code);
      //     channelUsed = 'whatsapp';
      //   } else {
      //     console.log('User not on WhatsApp, falling back to SMS');
      //     await sendSMSOTP(whatsappPhone, code);
      //     channelUsed = 'sms';
      //   }
      // }
      else if (channel === 'sms' || channel === 'whatsapp') {
        // SMS MODE: Send via SMS directly
        console.log('Sending via SMS to', normalizedPhone);
        await sendSMSOTP(whatsappPhone, code);
        channelUsed = 'sms';
      } else {
        return res.status(400).json({
          success: false,
          message: 'Invalid channel. Must be "whatsapp", "sms", or "auto"',
        });
      }

      // 3. Save to Mongo after successful send (store in 07xx format)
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
        phoneNumber: normalizedPhone, // Return normalized number (07xx format) to client
      });
    } catch (sendError) {
      console.error(`Failed to send OTP:`, sendError);

      // Last resort fallback
      try {
        const fallbackChannel = channelUsed === 'whatsapp' ? 'sms' : 'whatsapp';
        console.log(`Attempting fallback to ${fallbackChannel}...`);

        if (fallbackChannel === 'sms') {
          await sendSMSOTP(whatsappPhone, code);
        } else {
          await sendWhatsAppOTP(whatsappPhone, code);
        }

        // Save to database (store in 07xx format)
        await Otp.findOneAndUpdate(
          { phoneNumber: normalizedPhone },
          {
            otp: code,
            channel: fallbackChannel,
            createdAt: new Date(),
          },
          { upsert: true, new: true },
        );

        return res.status(200).json({
          success: true,
          message: `OTP sent successfully via ${fallbackChannel} (fallback)`,
          channel: fallbackChannel,
          phoneNumber: normalizedPhone,
        });
      } catch (fallbackError) {
        console.error('All sending methods failed:', fallbackError);
        throw new Error('Failed to send OTP via all available channels');
      }
    }
  } catch (error) {
    console.error('OTP Send Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error sending OTP. Please try again.',
    });
  }
});

// POST /otp/verify
router.post('/verify', async (req, res) => {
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

    // // 4. Verify code
    if (record.otp !== code) {
      return res.status(400).json({
        success: false,
        message: 'Invalid verification code',
      });
    }

    // 5. Success - Delete the OTP so it can't be reused
    await Otp.deleteOne({ _id: record._id });

    console.log(`Phone number ${normalizedPhone} verified successfully`);

    // 6. Get nearby players and user data
    try {
      const userData = await handleNearbyPlayers(
        normalizedPhone, // Use phone number as _id
        country || 'US',
        deviceId || null,
        fcmToken || null,
      );

      return res.status(200).json({
        success: true,
        message: 'Verification successful',
        user: userData,
      });
    } catch (nearbyError) {
      console.error('Error fetching nearby players:', nearbyError);

      // Return basic verification success even if nearby players fails
      return res.status(200).json({
        success: true,
        message: 'Verification successful',
        user: {
          phoneNumber: normalizedPhone,
          verified: true,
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
