"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleNearbyPlayers = void 0;
const User_1 = __importDefault(require("../../models/User"));
// Implementation
const handleNearbyPlayers = async (uid) => {
    const user = await User_1.default.findOne({ uid }).exec();
    if (!user) {
        return { type: 'ERROR', message: 'User not found' };
    }
    // Get top players sorted by points
    const users = await User_1.default.find()
        .sort({ points: -1 })
        .select('id username points') // Only fetch required fields
        .lean()
        .exec();
    const currentIndex = users.findIndex((u) => u._id.toString() === user._id.toString());
    if (currentIndex === -1) {
        return { type: 'ERROR', message: 'User not found in leaderboard' };
    }
    const rank = {
        position: currentIndex + 1,
    };
    // Build nearby list
    const nearby = [];
    if (currentIndex > 0) {
        nearby.push({
            userId: users[currentIndex - 1]._id.toString(),
            username: users[currentIndex - 1].username,
            points: users[currentIndex - 1].points,
            position: currentIndex, // 1-based index
        });
    }
    nearby.push({
        userId: user._id.toString(),
        username: user.username,
        points: user.points,
        position: currentIndex + 1,
    });
    if (currentIndex < users.length - 1) {
        nearby.push({
            userId: users[currentIndex + 1]._id.toString(),
            username: users[currentIndex + 1].username,
            points: users[currentIndex + 1].points,
            position: currentIndex + 2,
        });
    }
    await User_1.default.updateOne({ uid }, {
        $set: {
            rank: nearby,
            position: rank.position,
        },
    }).exec();
    return nearby;
};
exports.handleNearbyPlayers = handleNearbyPlayers;
