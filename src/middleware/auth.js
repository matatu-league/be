import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
// import User from '../models/User.js';
import admin from '../firebase/config';
import User from '../models/User';

const client = new OAuth2Client(process.env.CLIENT_ID);

const normalizePhoneNumber = (phone) => {
  if (!phone) return '';
  let p = phone.toString().replace(/\s+/g, ''); // Remove spaces
  // Adjust this logic to match EXACTLY how you save to DB (e.g. 07... or +256...)
  if (p.startsWith('+256')) p = '0' + p.slice(4);
  else if (p.startsWith('256')) p = '0' + p.slice(3);
  return p;
};

export const checkBlockStatus = async (req, res, next) => {
  try {
    // 1. Gather identifiers
    const rawPhoneNumber = req.body.phoneNumber;
    const deviceId = req.headers['x-device-id'] || req.body.deviceId;
    const email = req.body.email;
    const currentUserId = req.user ? req.user._id : null;

    const matchConditions = [];

    // 2. Strict Checks - Only add to query if value exists and is not empty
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
      matchConditions.push({ phoneNumber: rawPhoneNumber }); // Check raw
      if (normalized !== rawPhoneNumber) {
        matchConditions.push({ phoneNumber: normalized }); // Check normalized
      }
    }

    // 3. If no identifiers found, proceed (or block if you want strict security)
    if (matchConditions.length === 0) {
      return next(); 
    }

    // 4. The "Poisoned Source" Query
    // Find ANY user who is blocked AND shares ANY of these identifiers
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
    // Fail Open: Let them pass if DB is down (better user experience)
    // Fail Closed: return res.status(500) (better security)
    next(); 
  }
};

export const verifyToken = async (req, res, next) => {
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

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    req.user = user;
    return next();
  } catch (firebaseError) {
    console.log('Firebase token verification failed, trying Bearer JWT...');
  }

  try {
    // 🧩 Try verifying normal Bearer JWT (from your backend)
    const decodedJWT = jwt.verify(token, process.env.JWT_SECRET);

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
  const authHeader = req.headers['authorization'];

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization token is required' });
  }

  const token = authHeader.split(' ')[1];

  if (!token) {
    throw new Error('Token is required');
  }

  try {
    // Decode without verification - just extract the payload
    const decoded = jwt.decode(token);

    if (!decoded || typeof decoded === 'string') {
      throw new Error('Invalid token format');
    }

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
