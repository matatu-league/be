"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// models/User.ts
const mongoose_1 = __importDefault(require("mongoose"));
const userSchema = new mongoose_1.default.Schema({
    uid: { type: String, required: true, unique: true },
    accountId: { type: Number, required: true, unique: true },
    username: { type: String, default: '' },
    email: { type: String, default: '' },
    photoURL: { type: String, default: null },
    balance: { type: Number, default: 0 },
    position: { type: Number, default: 0 },
    points: { type: Number, default: 0 },
    gamesPlayed: { type: Number, default: 0 },
    gamesWon: { type: Number, default: 0 },
    winRate: { type: Number, default: 0 },
    lastPlayed: { type: Date, default: null },
    avatar: { type: Number },
    phoneNumber: { type: String },
    fcmToken: { type: String, default: '' },
    bonusCoins: { type: Number, default: 0 },
    lastBonusTime: { type: Date, default: Date.now },
    rank: { type: Object },
});
exports.default = mongoose_1.default.model('User', userSchema);
