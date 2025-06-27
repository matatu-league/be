"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.broadcastOnlineUsers = void 0;
const messageTypes_1 = require("../../types/messageTypes");
const state_1 = require("../state");
const broadcastOnlineUsers = async () => {
    const onlineUsers = Array.from(state_1.clients.entries())
        .filter(([uid]) => uid)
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
    for (const [, { ws }] of state_1.clients) {
        if (ws.readyState === ws.OPEN) {
            ws.send(message);
        }
    }
};
exports.broadcastOnlineUsers = broadcastOnlineUsers;
//# sourceMappingURL=broadcastOnlineUsers.js.map