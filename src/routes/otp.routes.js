// routes/otp.routes.js
import express from 'express';
import Otp from '../models/Otp';
import { sendWhatsAppOTP, sendSMSOTP } from '../services/whatsapp';

const router = express.Router();

// Generate 4-digit code helper
const generateOTP = () => Math.floor(1000 + Math.random() * 9000).toString();

// POST /otp/send
router.post('/send', async (req, res) => {
  try {
    const { phoneNumber, channel = 'whatsapp' } = req.body; // Format: "+256770383841"
    
    if (!phoneNumber) {
      return res.status(400).json({ success: false, message: "Phone number is required" });
    }

    // Validate channel
    if (!['whatsapp', 'sms'].includes(channel)) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid channel. Must be "whatsapp" or "sms"' 
      });
    }

    // Validate phone number format (should start with +256)
    if (!phoneNumber.startsWith('+256') && !phoneNumber.startsWith('256')) {
      return res.status(400).json({ 
        success: false, 
        message: 'Invalid phone number format. Must start with +256 or 256' 
      });
    }

    // Normalize phone number to include +
    const normalizedPhone = phoneNumber.startsWith('+') ? phoneNumber : `+${phoneNumber}`;

    // 1. Generate 4 digits
    const code = generateOTP();

    // 2. Save to Mongo (Upsert: update if exists, insert if new)
    await Otp.findOneAndUpdate(
      { phoneNumber: normalizedPhone },
      { 
        otp: code, 
        channel: channel,
        createdAt: new Date() 
      },
      { upsert: true, new: true }
    );

    // 3. Send via selected channel (WhatsApp or SMS)
    try {
      if (channel === 'sms') {
        console.log(`Sending OTP via SMS to ${normalizedPhone}`);
        await sendSMSOTP(normalizedPhone, code);
      } else {
        console.log(`Sending OTP via WhatsApp to ${normalizedPhone}`);
        await sendWhatsAppOTP(normalizedPhone, code);
      }
      
      console.log(`OTP sent via ${channel} to ${normalizedPhone}: ${code}`); // Remove in production
      
      return res.status(200).json({ 
        success: true, 
        message: `OTP sent successfully via ${channel}`,
        channel: channel
      });
      
    } catch (sendError) {
      console.error(`Failed to send OTP via ${channel}:`, sendError);
      
      // If sending fails, try the alternative channel
      const fallbackChannel = channel === 'whatsapp' ? 'sms' : 'whatsapp';
      
      try {
        console.log(`Attempting fallback to ${fallbackChannel}...`);
        
        if (fallbackChannel === 'sms') {
          await sendSMSOTP(normalizedPhone, code);
        } else {
          await sendWhatsAppOTP(normalizedPhone, code);
        }
        
        // Update the channel in database
        await Otp.findOneAndUpdate(
          { phoneNumber: normalizedPhone },
          { channel: fallbackChannel }
        );
        
        return res.status(200).json({ 
          success: true, 
          message: `OTP sent successfully via ${fallbackChannel} (fallback)`,
          channel: fallbackChannel
        });
        
      } catch (fallbackError) {
        console.error(`Fallback to ${fallbackChannel} also failed:`, fallbackError);
        throw new Error('Failed to send OTP via both channels');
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

    // Normalize phone number
    const normalizedPhone = phoneNumber.startsWith('+') ? phoneNumber : `+${phoneNumber}`;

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

    // OPTIONAL: Generate a JWT token here if this is a login action
    // const token = generateAuthToken(phoneNumber);

    console.log(`Phone number ${normalizedPhone} verified successfully`);

    return res.status(200).json({ 
      success: true, 
      message: "Verification successful",
      user: {
        phoneNumber: normalizedPhone,
        verified: true
      }
      // token: token // Add your JWT token here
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