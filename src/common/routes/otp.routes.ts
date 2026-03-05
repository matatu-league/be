// @ts-nocheck
import express from 'express';
import { Model } from 'mongoose';
import { handleNearbyPlayers } from '../../matatu/websocket/handlers/handleNearbyPlayers';
import { checkBlockStatus } from '../middleware/auth';
import { sendUgSmsMessage } from '@common/services/sms'; 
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

  if (new Date(user.activeBonus.expiresAt) < new Date()) {
    user.activeBonus.status = 'expired';
    await user.save();
    return { bonusClaimed: false, bonusExpired: true };
  }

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

// Updated: Accepts UserModel and BlockedNameModel
const ensureUserExists = async (
  normalizedPhone,
  deviceId,
  UserModel,
  BlockedNameModel,
) => {
  let user = await UserModel.findOne({ phoneNumber: normalizedPhone });

  // If user does NOT exist, perform validation and creation logic
  if (!user) {
    let msisdn = normalizedPhone;
    if (msisdn.startsWith('0')) msisdn = '+256' + msisdn.slice(1);
    else if (msisdn.startsWith('256')) msisdn = '+' + msisdn;

    const validationRes = await validatePhone(msisdn);

    if (!validationRes.success || !validationRes.customer_name) {
      throw new Error('Validation Failed: Could not verify identity.');
    }

    const realName = validationRes.customer_name.trim();

    // 🛑 BLOCKED NAME CHECK 🛑
    const nameRegex = new RegExp(`^${realName}$`, 'i');

    const blockedUserWithName = await UserModel.findOne({ names: nameRegex, isBlocked: true });
    if (blockedUserWithName) {
      throw new Error('Access Denied: This identity has been suspended.');
    }

    if (BlockedNameModel) {
      const manualBlock = await BlockedNameModel.findOne({ name: nameRegex });
      if (manualBlock) {
         throw new Error('Access Denied: This identity is explicitly blacklisted.');
      }
    }

    const existingNameUser = await UserModel.findOne({ names: nameRegex });
    if (existingNameUser) {
      throw new Error(`The name "${realName}" is already linked to another account.`);
    }

    const rawFirstName = realName.split(' ')[0];
    let baseUsername = rawFirstName.toLowerCase();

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
      deviceId: deviceId || '',
      isAI: false,
      gamesPlayed: 0,
      gamesWon: 0,
      rank: {},
      createdAt: new Date(),
      lastActive: new Date(),
    });
  } else {
    // Existing user logic
    const isTempId = user.deviceId && user.deviceId.toString().startsWith('godot_');
    const isMissingId = !user.deviceId;

    // 🔒 SINGLE DEVICE PRINCIPLE 🔒
    // if (!isMissingId && !isTempId && deviceId && user.deviceId !== deviceId) {
    //    throw new Error('Unauthorized: This account is bound to a different device.');
    // }

    let updated = false;
    if ((isMissingId || isTempId) && deviceId) {
      user.deviceId = deviceId; 
      updated = true;
    }

    if (user.lastActive) {
        user.lastActive = new Date();
        updated = true;
    }
    
    if (updated) await user.save();
  }

  return user;
};

const getUserData = async (user, deviceId, models) => {
  try {
    const userData = await handleNearbyPlayers(user._id.toString(), deviceId || null, models);
    return userData || user;
  } catch (error) {
    console.error('Error fetching nearby players:', error);
    return user;
  }
};

// POST /otp/send
router.post('/send', async (req, res) => {
  if (!req.db)
    return res.status(500).json({ success: false, message: 'DB Context Missing' });
  const { User, Tournament, Prize, AppVersion, Theme, BlockedName } = req.db;

  try {
    const { phoneNumber, deviceId, isUpdate } = req.body;

    if (!phoneNumber) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    if (!/^(02|03|07)\d{8}$/.test(normalizedPhone)) {
      return res.status(400).json({ success: false, message: 'Invalid phone number format.' });
    }

    // --------------------------------------------------------
    // 🆕 UPDATE MODE FLOW
    // --------------------------------------------------------
    if (isUpdate) {
        const existingUser = await User.findOne({ phoneNumber: normalizedPhone });

        if (existingUser) {
            return res.status(400).json({
                success: false,
                message: 'Number change failed. Contact admin if this number is yours and no other number is associated.'
            });
        }

        let msisdn = normalizedPhone;
        if (msisdn.startsWith('0')) msisdn = '+256' + msisdn.slice(1);
        else if (msisdn.startsWith('256')) msisdn = '+' + msisdn;

        try {
            const validationRes = await validatePhone(msisdn);

            if (!validationRes.success || !validationRes.customer_name) {
                return res.status(400).json({ success: false, message: 'Identity verification failed.' });
            }

            const newRealName = validationRes.customer_name.trim();

            if (deviceId) {
                const requestingUser = await User.findOne({ deviceId });
                
                if (requestingUser && requestingUser.names) {
                    if (requestingUser.names.toLowerCase() === newRealName.toLowerCase()) {
                        
                        requestingUser.phoneNumber = normalizedPhone;
                        await requestingUser.save();

                        const userData = await getUserData(requestingUser, deviceId, { User, Tournament, Prize, Theme, AppVersion });
                        
                        return res.status(200).json({
                            success: true,
                            message: 'Identity matched. Phone number updated automatically.',
                            autoLogin: true, 
                            user: userData
                        });
                    }
                }
            }

            return res.status(200).json({
                success: true,
                valid: true,
                requiresConfirmation: true,
                customer_name: newRealName
            });
        } catch (valErr) {
            return res.status(500).json({ success: false, message: 'Verification service unavailable.' });
        }
    }

    // --------------------------------------------------------
    // STANDARD LOGIN / REGISTRATION FLOW 
    // --------------------------------------------------------
    if (deviceId) {
      const existingDeviceUser = await User.findOne({ deviceId });

      if (existingDeviceUser && existingDeviceUser.phoneNumber !== normalizedPhone) {
        const boundUserData = await getUserData(existingDeviceUser, deviceId, { User, Tournament, Prize, AppVersion, Theme });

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
    
    // if (existingUser && deviceId && existingUser.deviceId) {
    //     const isStoredTemp = existingUser.deviceId.startsWith('godot_');
    //     if (!isStoredTemp && existingUser.deviceId !== deviceId) {
    //          return res.status(401).json({
    //             success: false,
    //             message: 'Unauthorized: This account is bound to a different device.',
    //             error: 'DEVICE_MISMATCH'
    //         });
    //     }
    // }

    const isDemoAccount = normalizedPhone === DEMO_PHONE;

    // ✅ EXISTING ACCOUNTS / DEMO: Immediate Auto-Login
    if (existingUser || isDemoAccount) {
      try {
        const user = await ensureUserExists(normalizedPhone, deviceId, User, BlockedName);
        const bonusResult = await checkAndClaimBonus(user);
        const userData = await getUserData(user, deviceId, { User, Tournament, Prize, Theme, AppVersion });

        return res.status(200).json({
          success: true,
          message: 'Account verified successfully',
          user: userData,
          autoLogin: true,
          bonusClaimed: bonusResult.bonusClaimed,
          bonusAmount: bonusResult.bonusAmount || 0,
          bonusExpired: bonusResult.bonusExpired || false,
        });
      } catch (err) {
        return res.status(401).json({ success: false, message: err.message || 'Verification failed.' });
      }
    }

    // ✅ BRAND NEW REGISTRATIONS: Require Name Confirmation First!
    let msisdn = normalizedPhone;
    if (msisdn.startsWith('0')) msisdn = '+256' + msisdn.slice(1);
    else if (msisdn.startsWith('256')) msisdn = '+' + msisdn;

    try {
        const validationRes = await validatePhone(msisdn);

        if (!validationRes.success || !validationRes.customer_name) {
            return res.status(400).json({ success: false, message: 'Identity verification failed. Please check the number.' });
        }

        const newRealName = validationRes.customer_name.trim();

        // 🛑 PRE-CHECK BLOCKED/BLACKLISTED
        const nameRegex = new RegExp(`^${newRealName}$`, 'i');
        const blockedUser = await User.findOne({ names: nameRegex, isBlocked: true });
        
        if (blockedUser) {
             return res.status(403).json({ success: false, message: 'Access Denied: This identity has been suspended.' });
        }

        if (BlockedName) {
            const manualBlock = await BlockedName.findOne({ name: nameRegex });
            if (manualBlock) {
                 return res.status(403).json({ success: false, message: 'Access Denied: This identity is blacklisted.' });
            }
        }

        const duplicateNameUser = await User.findOne({ names: nameRegex });
        if (duplicateNameUser) {
            return res.status(400).json({ success: false, message: `The name "${newRealName}" is already linked to another account.` });
        }

        // Return confirmation request instead of creating immediately
        return res.status(200).json({
            success: true,
            valid: true,
            requiresConfirmation: true, // Tells frontend to show modal
            customer_name: newRealName
        });

    } catch (valErr) {
        return res.status(500).json({ success: false, message: 'Unable to verify identity at this time.' });
    }

  } catch (error) {
    console.log('===============', error);
    
    return res.status(500).json({ success: false, message: 'Error processing request. Please try again.' });
  }
});


// --------------------------------------------------------
// 🆕 EXTRA ENDPOINT: POST /otp/confirm
// Handles BOTH phone updates (sends SMS) and New Acc (Auto-Verify)
// --------------------------------------------------------
router.post('/confirm', async (req, res) => {
  if (!req.db) return res.status(500).json({ success: false, message: 'DB Context Missing' });
  const { User, Otp, Tournament, Prize, AppVersion, Theme, BlockedName } = req.db;

  try {
    const { phoneNumber, deviceId, isUpdate } = req.body;
    if (!phoneNumber) return res.status(400).json({ success: false, message: 'Phone number is required' });

    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    if (isUpdate) {
        // --- 1. UPDATE MODE: Send OTP SMS ---
        const code = generateOTP();
        const smsPhone = convertToInternationalFormat(normalizedPhone);
        const message = `Your Matatu verification code is: ${code}`;
        
        console.log("UPDATE OTP:", code);

        try {
          await sendUgSmsMessage({ to: smsPhone, message });

          await Otp.findOneAndUpdate(
            { phoneNumber: normalizedPhone },
            { otp: code, channel: 'sms', createdAt: new Date() },
            { upsert: true, new: true },
          );

          return res.status(200).json({
            success: true,
            message: 'OTP sent successfully via SMS',
            channel: 'sms',
            phoneNumber: normalizedPhone,
          });

        } catch (sendError) {
          console.error('SMS send failed for phone update:', sendError.message);
          return res.status(500).json({
            success: false,
            message: 'Failed to send SMS.',
          });
        }
    } else {
        // --- 2. NEW USER MODE: Skip SMS and Auto-Verify ---
        try {
            const user = await ensureUserExists(normalizedPhone, deviceId, User, BlockedName);
            const bonusResult = await checkAndClaimBonus(user);
            const userData = await getUserData(user, deviceId, { User, Tournament, Prize, Theme, AppVersion });

            return res.status(200).json({
              success: true,
              message: 'Account created and verified successfully.',
              user: userData,
              autoLogin: true, 
              bonusClaimed: bonusResult.bonusClaimed,
              bonusAmount: bonusResult.bonusAmount || 0,
              bonusExpired: bonusResult.bonusExpired || false,
            });
        } catch (fallbackError) {
            return res.status(401).json({ success: false, message: fallbackError.message || 'Verification failed. Please try again.' });
        }
    }
  } catch (error) {
    console.error('Confirm OTP Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error processing request.',
    });
  }
});

// POST /otp/verify
router.post('/verify', checkBlockStatus, async (req, res) => {
  // ... (Identical to your current verify logic)
  if (!req.db)
    return res.status(500).json({ success: false, message: 'DB Context Missing' });
  const { User, Otp, Tournament, Prize, AppVersion, Theme, BlockedName } = req.db;

  try {
    const { phoneNumber, code, deviceId } = req.body;

    if (!phoneNumber || !code) {
      return res.status(400).json({ success: false, message: 'Phone number and code are required' });
    }

    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    const record = await Otp.findOne({ phoneNumber: normalizedPhone });

    if (!record) {
      return res.status(400).json({ success: false, message: 'OTP expired or not found. Please request a new code.' });
    }

    const otpAge = Date.now() - new Date(record.createdAt).getTime();
    const fiveMinutes = 5 * 60 * 1000;

    if (otpAge > fiveMinutes) {
      await Otp.deleteOne({ _id: record._id });
      return res.status(400).json({ success: false, message: 'OTP has expired. Please request a new code.' });
    }

    if (record.otp !== code) {
      return res.status(400).json({ success: false, message: 'Invalid verification code' });
    }

    await Otp.deleteOne({ _id: record._id });

    try {
      let user;

      // --------------------------------------------------------
      // UPDATE FLOW: Intercept the DB write to prevent duplicate accounts
      // If we find an existing user matching this deviceId, update THEIR phone
      // --------------------------------------------------------
      const requestingUser = await User.findOne({ deviceId });

      if (requestingUser && requestingUser.phoneNumber !== normalizedPhone) {
         requestingUser.phoneNumber = normalizedPhone;
         await requestingUser.save();
         user = requestingUser;
      } else {
         user = await ensureUserExists(normalizedPhone, deviceId, User, BlockedName);
      }

      const bonusResult = await checkAndClaimBonus(user);
      const userData = await getUserData(user, deviceId, { User, Tournament, Prize, Theme, AppVersion });

      return res.status(200).json({
        success: true,
        message: 'Verification successful',
        user: userData,
        bonusClaimed: bonusResult.bonusClaimed,
        bonusAmount: bonusResult.bonusAmount || 0,
        bonusExpired: bonusResult.bonusExpired || false,
      });
    } catch (creationError) {
      return res.status(400).json({ success: false, message: creationError.message || 'Account update failed.' });
    }
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Verification failed. Please try again.' });
  }
});

export default router;