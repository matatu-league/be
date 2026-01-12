// @ts-nocheck
import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import admin from '../firebase/config';
// ❌ REMOVE GLOBAL IMPORT: import User from '../models/User';

const client = new OAuth2Client(process.env.CLIENT_ID);

const normalizePhoneNumber = (phone) => {
  if (!phone) return '';
  let p = phone.toString().replace(/\s+/g, ''); // Remove spaces
  if (p.startsWith('+256')) p = '0' + p.slice(4);
  else if (p.startsWith('256')) p = '0' + p.slice(3);
  return p;
};

export const checkBlockStatus = async (req, res, next) => {
  // ✅ FIX: Use req.db to get the User model
  if (!req.db) return next();
  const { User } = req.db;

  try {
    // 1. Gather identifiers
    const rawPhoneNumber = req.body.phoneNumber;
    const deviceId = req.headers['x-device-id'] || req.body.deviceId;
    const email = req.body.email;
    const currentUserId = req.user ? req.user._id : null;

    const matchConditions = [];

    // 2. Strict Checks
    if (currentUserId) {
      matchConditions.push({ _id: currentUserId });
    }

    if (deviceId && deviceId.trim() !== '') {
      matchConditions.push({ deviceId: deviceId });
    }

    if (email && email.trim() !== '') {
      matchConditions.push({ email: email });
    }

    if (rawPhoneNumber) {
      const normalized = normalizePhoneNumber(rawPhoneNumber);
      matchConditions.push({ phoneNumber: rawPhoneNumber });
      if (normalized !== rawPhoneNumber) {
        matchConditions.push({ phoneNumber: normalized });
      }
    }

    // 3. If no identifiers found, proceed
    if (matchConditions.length === 0) {
      return next(); 
    }

    // 4. The "Poisoned Source" Query
    // ✅ Uses the injected User model
    const blockedUser = await User.findOne({
      isBlocked: true,
      $or: matchConditions,
    }).select('blockReason');

    if (blockedUser) {
      console.log(`⛔ Blocked Access Detected. Device: ${deviceId}, Phone: ${rawPhoneNumber}`);
      return res.status(403).json({
        success: false,
        message: 'Access Denied: This account or device has been suspended.',
        error: 'ACCOUNT_BLOCKED',
        reason: blockedUser.blockReason || 'Violation of Terms of Service',
      });
    }

    next();
  } catch (error) {
    console.error('❌ Block Middleware Error:', error);
    next(); 
  }
};

export const verifyToken = async (req, res, next) => {
  // ✅ FIX: Use req.db
  if (!req.db) {
    return res.status(500).json({ error: "Database context missing" });
  }
  const { User } = req.db;

  const authHeader = req.headers['authorization'];

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization token is required' });
  }

  const token = authHeader.split(' ')[1];

  try {
    // 🛡️ Try verifying Firebase ID token
    const decodedFirebase = await admin.auth().verifyIdToken(token);
    const email = decodedFirebase.email;

    if (!email) {
      return res
        .status(401)
        .json({ error: 'Invalid Firebase token payload (missing email)' });
    }

    // ✅ Uses injected User model
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    req.user = user;
    return next();
  } catch (firebaseError) {
    // console.log('Firebase token verification failed, trying Bearer JWT...');
  }

  try {
    // 🧩 Try verifying normal Bearer JWT
    const decodedJWT = jwt.verify(token, process.env.JWT_SECRET);

    // ✅ Uses injected User model
    const user = await User.findById(decodedJWT.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    req.user = user;
    return next();
  } catch (jwtError) {
    console.error('Error verifying token:', jwtError.message);
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

export const decodeToken = async (req, res, next) => {
  // ✅ FIX: Use req.db
  if (!req.db) return next();
  const { User } = req.db;

  const authHeader = req.headers['authorization'];

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization token is required' });
  }

  const token = authHeader.split(' ')[1];

  if (!token) {
    throw new Error('Token is required');
  }

  try {
    // Decode without verification
    const decoded = jwt.decode(token);

    if (!decoded || typeof decoded === 'string') {
      throw new Error('Invalid token format');
    }

    // ✅ Uses injected User model
    const user = await User.findOne({ _id: decoded.user_id });
    if (!user) return res.status(404).json({ error: 'User not found' });

    req.user = user;
    return next();
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Unknown error';
    console.error('Error decoding token:', errorMessage);
    throw new Error('Failed to decode token');
  }
};
