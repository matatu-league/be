"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleOnlineUsersRequest = void 0;
const state_1 = require("../state");
const handleOnlineUsersRequest = async (ws) => {
    const onlineUsers = Array.from(state_1.clients.entries())
        .filter(([uid]) => !!uid)
        .map(([uid, { username, balance, avatar, stake }]) => ({
        uid,
        username,
        balance,
        avatar,
        stake,
    }));
    const message = {
        type: 'ONLINE_USERS',
        users: onlineUsers,
    };
    ws.send(JSON.stringify(message));
};
exports.handleOnlineUsersRequest = handleOnlineUsersRequest;
//# sourceMappingURL=handleOnlineUsersRequest.js.map