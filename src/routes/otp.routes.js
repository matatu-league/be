// routes/otp.routes.js
import express from 'express';
import Otp from '../models/Otp';
import { sendWhatsAppOTP, sendSMSOTP, isWhatsAppUser, sendOTPSmart } from '../services/whatsapp';

const router = express.Router();

// Generate 4-digit code helper
const generateOTP = () => Math.floor(1000 + Math.random() * 9000).toString();

// Helper function to normalize phone number to 256XXXXXXXXX format
const normalizePhoneNumber = (phoneNumber) => {
  // Remove any spaces or special characters except +
  let cleaned = phoneNumber.replace(/[\s\-()]/g, '');
  
  // Remove + if present
  if (cleaned.startsWith('+')) {
    cleaned = cleaned.substring(1);
  }
  
  // If it starts with 0, replace with 256
  if (cleaned.startsWith('0')) {
    cleaned = '256' + cleaned.substring(1);
  }
  
  // If it doesn't start with 256, add it
  if (!cleaned.startsWith('256')) {
    cleaned = '256' + cleaned;
  }
  
  return cleaned;
};

// POST /otp/send
router.post('/send', async (req, res) => {
  try {
    const { phoneNumber, channel } = req.body; // channel is optional now
    
    if (!phoneNumber) {
      return res.status(400).json({ success: false, message: "Phone number is required" });
    }

    // Normalize phone number to 256XXXXXXXXX format
    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    // Validate format after normalization
    if (!normalizedPhone.startsWith('256') || normalizedPhone.length < 12) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid phone number format. Must be a valid Ugandan number' 
      });
    }

    // 1. Generate 4 digits
    const code = generateOTP();

    let usedChannel = channel;
    let channelUsed = null;

    // 2. Determine sending strategy
    try {
      if (!channel || channel === 'auto') {
        // AUTO MODE: Check WhatsApp availability and send accordingly
        console.log('Auto-detecting best channel for', normalizedPhone);
        const result = await sendOTPSmart(normalizedPhone, code);
        channelUsed = result.channel;
        
      } else if (channel === 'whatsapp') {
        // WHATSAPP MODE: Try WhatsApp, fallback to SMS if user not on WhatsApp
        console.log('Attempting WhatsApp first for', normalizedPhone);
        const onWhatsApp = await isWhatsAppUser(normalizedPhone);
        
        if (onWhatsApp) {
          await sendWhatsAppOTP(normalizedPhone, code);
          channelUsed = 'whatsapp';
        } else {
          console.log('User not on WhatsApp, falling back to SMS');
          await sendSMSOTP(normalizedPhone, code);
          channelUsed = 'sms';
        }
        
      } else if (channel === 'sms') {
        // SMS MODE: Send via SMS directly
        console.log('Sending via SMS to', normalizedPhone);
        await sendSMSOTP(normalizedPhone, code);
        channelUsed = 'sms';
        
      } else {
        return res.status(400).json({ 
          success: false, 
          message: 'Invalid channel. Must be "whatsapp", "sms", or "auto"' 
        });
      }

      // 3. Save to Mongo after successful send
      await Otp.findOneAndUpdate(
        { phoneNumber: normalizedPhone },
        { 
          otp: code, 
          channel: channelUsed,
          createdAt: new Date() 
        },
        { upsert: true, new: true }
      );

      console.log(`OTP sent via ${channelUsed} to ${normalizedPhone}: ${code}`); // Remove in production
      
      return res.status(200).json({ 
        success: true, 
        message: `OTP sent successfully via ${channelUsed}`,
        channel: channelUsed,
        phoneNumber: normalizedPhone // Return normalized number to client
      });
      
    } catch (sendError) {
      console.error(`Failed to send OTP:`, sendError);
      
      // Last resort fallback
      try {
        const fallbackChannel = channelUsed === 'whatsapp' ? 'sms' : 'whatsapp';
        console.log(`Attempting fallback to ${fallbackChannel}...`);
        
        if (fallbackChannel === 'sms') {
          await sendSMSOTP(normalizedPhone, code);
        } else {
          await sendWhatsAppOTP(normalizedPhone, code);
        }
        
        // Save to database
        await Otp.findOneAndUpdate(
          { phoneNumber: normalizedPhone },
          { 
            otp: code, 
            channel: fallbackChannel,
            createdAt: new Date() 
          },
          { upsert: true, new: true }
        );
        
        return res.status(200).json({ 
          success: true, 
          message: `OTP sent successfully via ${fallbackChannel} (fallback)`,
          channel: fallbackChannel,
          phoneNumber: normalizedPhone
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
      message: "Error sending OTP. Please try again." 
    });
  }
});

// POST /otp/verify
router.post('/verify', async (req, res) => {
  try {
    const { phoneNumber, code } = req.body;

    if (!phoneNumber || !code) {
      return res.status(400).json({ 
        success: false, 
        message: "Phone number and code are required" 
      });
    }

    // Normalize phone number to 256XXXXXXXXX format
    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    // 1. Find the OTP record
    const record = await Otp.findOne({ phoneNumber: normalizedPhone });

    // 2. Check if exists
    if (!record) {
      return res.status(400).json({ 
        success: false, 
        message: "OTP expired or not found. Please request a new code." 
      });
    }

    // 3. Check expiration (5 minutes)
    const otpAge = Date.now() - new Date(record.createdAt).getTime();
    const fiveMinutes = 5 * 60 * 1000;
    
    if (otpAge > fiveMinutes) {
      await Otp.deleteOne({ _id: record._id });
      return res.status(400).json({ 
        success: false, 
        message: "OTP has expired. Please request a new code." 
      });
    }

    // 4. Verify code
    if (record.otp !== code) {
      return res.status(400).json({ 
        success: false, 
        message: "Invalid verification code" 
      });
    }

    // 5. Success - Delete the OTP so it can't be reused
    await Otp.deleteOne({ _id: record._id });

    console.log(`Phone number ${normalizedPhone} verified successfully`);

    return res.status(200).json({ 
      success: true, 
      message: "Verification successful",
      user: {
        phoneNumber: normalizedPhone,
        verified: true
      }
    });

  } catch (error) {
    console.error('OTP Verify Error:', error);
    return res.status(500).json({ 
      success: false, 
      message: "Verification failed. Please try again." 
    });
  }
});

export default router;