"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startBonusCron = void 0;
// Update your bonusCron.js to accept activeConnections
const node_cron_1 = __importDefault(require("node-cron"));
const bonusService_1 = require("../services/bonusService");
const express_1 = __importDefault(require("express"));
const startBonusCron = (activeConnections) => {
    // Create a mock request object to pass to processBonusUpdates
    const mockRequest = express_1.default.request;
    mockRequest.sendToUser = (userId, message) => {
        const ws = activeConnections.get(userId);
        if (ws && ws?.readyState === ws.OPEN) {
            ws.send(JSON.stringify(message));
        }
    };
    // Run every 5 minutes
    node_cron_1.default.schedule('*/1 * * * *', async () => {
        console.log('Checking for bonus updates...');
        await (0, bonusService_1.processBonusUpdates)(mockRequest);
    });
};
exports.startBonusCron = startBonusCron;
