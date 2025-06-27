"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.broadcastOnlineUsers = void 0;
const messageTypes_1 = require("../../types/messageTypes");
const state_1 = require("../state");
// Implementation
const broadcastOnlineUsers = async () => {
    const onlineUsers = Array.from(state_1.clients.entries())
        .filter(([uid]) => uid) // Only include entries with valid UIDs
        .map(([uid, { username, avatar, balance, stake }]) => ({
        uid,
        username,
        avatar,
        balance,
        stake,
    }));
    console.log('====================================');
    console.log(onlineUsers);
    console.log('====================================');
    const message = JSON.stringify({
        type: messageTypes_1.WebSocketMessageType.ONLINE_USERS,
        data: onlineUsers,
    });
    // Send to all connected clients
    for (const [, { ws }] of state_1.clients) {
        if (ws.readyState === ws.OPEN) {
            ws.send(message);
        }
    }
};
exports.broadcastOnlineUsers = broadcastOnlineUsers;
