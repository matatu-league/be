"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// models/BattleSession.ts
const mongoose_1 = __importDefault(require("mongoose"));
const BattleSessionSchema = new mongoose_1.default.Schema({
    requestId: { type: String, required: true, unique: true },
    players: { type: [String], required: true }, // [uid1, uid2]
    gameIds: { type: [String], default: [] },
    currentRound: { type: Number, default: 1 },
    bestOf: { type: Number, required: true, default: 11 },
    wins: { type: Map, of: Number, default: {} },
    stake: { type: Number, required: true },
    status: {
        type: String,
        enum: ['PENDING', 'ONGOING', 'COMPLETED'],
        default: 'PENDING',
    },
    winner: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
});
const BattleSession = mongoose_1.default.model('BattleSession', BattleSessionSchema);
exports.default = BattleSession;
