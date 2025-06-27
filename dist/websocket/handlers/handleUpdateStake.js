"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleUpdateStake = void 0;
const state_1 = require("../state");
const broadcastOnlineUsers_1 = require("./broadcastOnlineUsers");
const handleUpdateStake = async ({ ws, data }) => {
    const { uid, stake } = data;
    const client = state_1.clients.get(uid);
    if (client) {
        client.stake = stake;
        console.log(`Updated stake for user ${uid} to ${stake}`);
        await (0, broadcastOnlineUsers_1.broadcastOnlineUsers)();
    }
    else {
        console.warn(`User ${uid} not found when trying to update stake.`);
        ws.send(JSON.stringify({
            type: 'ERROR',
            message: 'User not connected',
        }));
    }
};
exports.handleUpdateStake = handleUpdateStake;
//# sourceMappingURL=handleUpdateStake.js.map