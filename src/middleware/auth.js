import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
// import User from '../models/User.js';
import admin from '../firebase/config';
import User from '../models/User';

const client = new OAuth2Client(process.env.CLIENT_ID);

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

    const user = await User.findOne({ uid: decoded.user_id });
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
