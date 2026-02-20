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

// Updated: Accepts UserModel and BlockedNameModel
const ensureUserExists = async (
  normalizedPhone,
  deviceId,
  UserModel,
  BlockedNameModel, // ✅ Passed model for blacklist checks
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

    const realName = validationRes.customer_name.trim();

    // 🛑 BLOCKED NAME CHECK 🛑
    // Use Case Insensitive Regex for strict full name matching
    const nameRegex = new RegExp(`^${realName}$`, 'i');

    // A. Check if this validated name belongs to ANY user who is blocked
    const blockedUserWithName = await UserModel.findOne({ names: nameRegex, isBlocked: true });
    
    if (blockedUserWithName) {
      throw new Error('Access Denied: This identity has been suspended.');
    }

    // B. Check BlockedName Blacklist (Case Insensitive)
    if (BlockedNameModel) {
      const manualBlock = await BlockedNameModel.findOne({ name: nameRegex });
      
      if (manualBlock) {
         throw new Error('Access Denied: This identity is explicitly blacklisted.');
      }
    }

    // 2. Check if this Real Name already exists in the system (Unique Constraint)
    const existingNameUser = await UserModel.findOne({ names: nameRegex });
    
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

    // Create user - bind deviceId PERMANENTLY here
    user = await UserModel.create({
      accountId: newAccountId,
      uid: Date.now().toString(),
      username: finalUsername,
      names: realName, 
      phoneNumber: normalizedPhone,
      balance: 500,
      deviceId: deviceId || '', // First device binding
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
    // If account has a PERMANENT deviceId (not temp/empty), and incoming deviceId is different, BLOCK IT.
    if (!isMissingId && !isTempId && deviceId && user.deviceId !== deviceId) {
       throw new Error('Unauthorized: This account is bound to a different device.');
    }

    // Only update if deviceId is missing OR if it is a temporary ID
    // This allows migration from godot_XX temp IDs to real IDs
    let updated = false;
    if ((isMissingId || isTempId) && deviceId) {
      user.deviceId = deviceId; // Bind/Rebind to real device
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

// Updated: Accepts models object
const getUserData = async (user, deviceId, models) => {
  try {
    const userData = await handleNearbyPlayers(
      user._id.toString(),
      deviceId || null,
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
  const { User, Otp, Tournament, Prize, AppVersion, Theme, BlockedName } = req.db; // ✅ Added BlockedName

  try {
    const { phoneNumber, deviceId  } = req.body;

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
    // If incoming deviceId is already used by another phone number
    if (deviceId) {
      const existingDeviceUser = await User.findOne({ deviceId });

      if (
        existingDeviceUser &&
        existingDeviceUser.phoneNumber !== normalizedPhone
      ) {
        const boundUserData = await getUserData(
          existingDeviceUser,
          deviceId,
          { User, Tournament, Prize, AppVersion, Theme },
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
    
    // 🔒 REVERSE CHECK: If user exists, does the device match?
    if (existingUser && deviceId && existingUser.deviceId) {
        const isStoredTemp = existingUser.deviceId.startsWith('godot_');
        // Only block if the stored ID is PERMANENT and different
        if (!isStoredTemp && existingUser.deviceId !== deviceId) {
             return res.status(401).json({
                success: false,
                message: 'Unauthorized: This account is bound to a different device.',
                error: 'DEVICE_MISMATCH'
            });
        }
    }

    const isDemoAccount = normalizedPhone === DEMO_PHONE;

    // AUTO-LOGIN LOGIC (Existing User on same device OR upgrading from temp device)
    // We relax the check here slightly to allow the 'ensureUserExists' to handle the upgrade logic
    const isStoredTemp = existingUser && existingUser.deviceId && existingUser.deviceId.startsWith('godot_');
    const isMissingDevice = existingUser && !existingUser.deviceId;
    
    const shouldAutoLogin =
      isDemoAccount ||
      (existingUser && deviceId && existingUser.deviceId === deviceId) ||
      (existingUser && existingUser.username === normalizedPhone) ||
      (existingUser && deviceId && (isStoredTemp || isMissingDevice)); // Allow auto-login attempt if stored is temp/missing

    if (shouldAutoLogin) {
      try {
        const user = await ensureUserExists(
          normalizedPhone,
          deviceId,
          User,
          BlockedName // ✅ Pass BlockedName
        );

        const bonusResult = await checkAndClaimBonus(user);
        const userData = await getUserData(user, deviceId, {
          User,
          Tournament,
          Prize,
          Theme,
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
        return res.status(401).json({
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

        const realName = validationRes.customer_name.trim();
        
        // 🛑 PRE-CHECK BLOCKED/BLACKLISTED 🛑
        const nameRegex = new RegExp(`^${realName}$`, 'i');
        
        // 1. Check User DB
        const blockedUser = await User.findOne({ names: nameRegex, isBlocked: true });
        if (blockedUser) {
             return res.status(403).json({
                success: false,
                message: 'Access Denied: This identity has been suspended.',
             });
        }

        // 2. Check Blacklist DB
        if (BlockedName) {
            const manualBlock = await BlockedName.findOne({ name: nameRegex });
            if (manualBlock) {
                 return res.status(403).json({
                    success: false,
                    message: 'Access Denied: This identity is blacklisted.',
                 });
            }
        }

        // 3. Duplicate Name Check
        const duplicateNameUser = await User.findOne({ names: nameRegex });
        if (duplicateNameUser) {
          return res.status(400).json({
            success: false,
            message: `The name "${realName}" is already linked to another account.`,
          });
        }

      } catch (valErr) {
        console.error('Pre-OTP Validation Error:', valErr);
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
          deviceId,
          User,
          BlockedName // ✅ Pass BlockedName
        );

        // 2. Check Bonus
        const bonusResult = await checkAndClaimBonus(user);

        // 3. Prepare User Data
        const userData = await getUserData(user, deviceId,  {
          User,
          Tournament,
          Prize,
          Theme,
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
        return res.status(401).json({ // 401 for unauthorized/device mismatch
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
  const { User, Otp, Tournament, Prize, AppVersion, Theme, BlockedName } = req.db; // ✅ Added BlockedName

  try {
    const { phoneNumber, code,  deviceId } = req.body;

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
        deviceId,
        User,
        BlockedName // ✅ Pass BlockedName
      );

      const bonusResult = await checkAndClaimBonus(user);

      const userData = await getUserData(user, deviceId, {
        User,
        Tournament,
        Prize,
        Theme,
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
      console.error('Account creation/login failed:', creationError.message);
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