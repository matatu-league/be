"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetWeeklyRankings = exports.updateRankings = exports.getWeekStart = void 0;
const luxon_1 = require("luxon");
const User_1 = __importDefault(require("../../models/User"));
const WeeklyRanking_1 = __importDefault(require("../../models/WeeklyRanking"));
// Helper function to get the start of the current week
const getWeekStart = (date = luxon_1.DateTime.now().setZone('Africa/Nairobi')) => {
    let dt;
    if (date instanceof Date) {
        dt = luxon_1.DateTime.fromJSDate(date).setZone('Africa/Nairobi');
    }
    else if (typeof date === 'string') {
        dt = luxon_1.DateTime.fromISO(date).setZone('Africa/Nairobi');
    }
    else {
        dt = date;
    }
    const startOfWeek = dt.startOf('week'); // Sunday 00:00
    const sundayNight = startOfWeek.set({
        hour: 23,
        minute: 59,
        second: 59,
        millisecond: 999,
    });
    return sundayNight.toJSDate(); // Convert to JavaScript Date before returning
};
exports.getWeekStart = getWeekStart;
// Helper function to update rankings
const updateRankings = async () => {
    const weekStart = (0, exports.getWeekStart)();
    // Get all users sorted by points
    const users = await User_1.default.find().sort({ points: -1 }).exec();
    // Bulk update weekly rankings
    const bulkOps = users.map((user, index) => ({
        updateOne: {
            filter: { weekStart, userId: user._id },
            update: {
                $set: {
                    weekStart,
                    userId: user._id,
                    username: user.username,
                    position: index + 1,
                },
            },
            upsert: true,
        },
    }));
    if (bulkOps.length > 0) {
        await WeeklyRanking_1.default.bulkWrite(bulkOps);
    }
    // Return rankings for potential broadcast
    return users.map((user, index) => ({
        userId: user._id.toString(),
        username: user.username,
        points: user.points,
        position: index + 1,
    }));
};
exports.updateRankings = updateRankings;
// Helper function to reset weekly rankings
const resetWeeklyRankings = async () => {
    const weekStart = (0, exports.getWeekStart)();
    const previousWeekStart = new Date(weekStart.getTime() - 7 * 24 * 60 * 60 * 1000);
    // Archive current rankings
    const rankings = await WeeklyRanking_1.default.find({
        weekStart: previousWeekStart,
    }).exec();
    await Promise.all(rankings.map(async (ranking) => {
        ranking.history.push({
            weekStart: previousWeekStart,
            points: ranking.points,
            position: ranking.position,
        });
        ranking.points = 0;
        ranking.position = 0;
        await ranking.save();
    }));
    // Reset rankings for all active users
    const users = await User_1.default.find().exec();
    await Promise.all(users.map((user) => WeeklyRanking_1.default.findOneAndUpdate({ weekStart, userId: user._id }, {
        weekStart,
        userId: user._id,
        username: user.username,
        points: 0,
        position: 0,
    }, { upsert: true })));
    await (0, exports.updateRankings)();
};
exports.resetWeeklyRankings = resetWeeklyRankings;
