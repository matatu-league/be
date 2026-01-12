// firebaseAdmin.js
import admin from 'firebase-admin';
import dotenv from 'dotenv';
const serviceAccount = require('./serviceAccountKey.json');

dotenv.config();

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

export default admin;