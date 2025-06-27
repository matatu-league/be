"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifyToken = void 0;
const google_auth_library_1 = require("google-auth-library");
const User_1 = __importDefault(require("../models/User"));
const config_1 = __importDefault(require("../firebase/config"));
const client = new google_auth_library_1.OAuth2Client(process.env.CLIENT_ID);
const verifyToken = async (req, res, next) => {
    const idToken = req.headers['authorization']?.split(' ')[1];
    if (!idToken) {
        return res.status(401).json({ error: 'Authorization token is required' });
    }
    try {
        // 🛡️ Verify token with Firebase Admin SDK
        const decodedToken = await config_1.default.auth().verifyIdToken(idToken);
        const email = decodedToken.email;
        if (!email) {
            return res
                .status(401)
                .json({ error: 'Invalid token payload (missing email)' });
        }
        // Fetch user from MongoDB
        const user = await User_1.default.findOne({ email });
        if (!user) {
            return res.status(404).json({ error: 'User not found' });
        }
        req.user = user;
        next();
    }
    catch (error) {
        console.error('Error verifying token:', error.message);
        return res.status(401).json({ error: 'Invalid token or token expired' });
    }
};
exports.verifyToken = verifyToken;
