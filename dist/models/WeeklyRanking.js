"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const weeklyRankingSchema = new mongoose_1.default.Schema({
    weekStart: { type: Date, required: true }, // Start of the week
    userId: { type: mongoose_1.default.Schema.Types.ObjectId, ref: 'User', required: true },
    points: { type: Number, default: 0 },
    position: { type: Number, default: 0 },
    username: { type: String, required: true }, // Denormalized for performance
    history: [
        {
            weekStart: { type: Date, required: true },
            points: { type: Number, default: 0 },
            position: { type: Number, default: 0 },
        },
    ],
});
// Ensure unique user per week
weeklyRankingSchema.index({ weekStart: 1, userId: 1 }, { unique: true });
exports.default = mongoose_1.default.model('WeeklyRanking', weeklyRankingSchema);
