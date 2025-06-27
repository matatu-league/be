"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleIdentify = void 0;
const messageTypes_1 = require("../../types/messageTypes");
const broadcastOnlineUsers_1 = require("./broadcastOnlineUsers");
const state_1 = require("../state");
const wsUtil_1 = require("../wsUtil");
const handleIdentify = async ({ ws, data, }) => {
    const { uid, username, balance, stake, avatar } = data;
    console.log('====stake====', stake);
    const playerData = { ws, username, balance, stake, avatar, uid };
    const gameId = state_1.playerGameMap.get(uid);
    if (state_1.playerGameMap.has(uid) && gameId) {
        const oldGameState = state_1.gameStates.get(gameId);
        const { ...gameState } = oldGameState;
        if (gameState) {
            const now = Date.now();
            const isExpired = gameState.turnExpiresAt && now > gameState.turnExpiresAt;
            const isInvalidReadyState = gameState.ready && gameState.ready.size !== 2;
            if (isExpired) {
                console.log(`Cleaning up ${isExpired ? 'expired' : 'invalid'} game ${gameId}`);
                ws.uid = uid;
                state_1.clients.set(uid, {
                    ws,
                    username,
                    balance,
                    avatar,
                    uid,
                    stake: undefined
                });
                ws.send(JSON.stringify({
                    type: messageTypes_1.WebSocketMessageType.IDENTIFY,
                }));
                state_1.gameStates.delete(gameId);
                await (0, broadcastOnlineUsers_1.broadcastOnlineUsers)();
                return;
            }
            else {
                const { moveTimeout, waitTimeout, ...newGameState } = gameState;
                (0, wsUtil_1.sendToClient)({
                    ws,
                    message: {
                        type: messageTypes_1.WebSocketMessageType.IDENTIFY,
                        data: { gameState: newGameState },
                    },
                });
                playerData.ws.uid = uid;
                (0, wsUtil_1.registerClient)(playerData);
                console.log(`Player ${uid} reconnected to valid game ${gameId}`);
                return;
            }
        }
        state_1.playerGameMap.delete(uid);
    }
    ws.uid = uid;
    state_1.clients.set(uid, {
        ws,
        username,
        balance,
        stake,
        avatar,
        uid,
    });
    ws.send(JSON.stringify({
        type: messageTypes_1.WebSocketMessageType.IDENTIFY,
    }));
    console.log(`Player ${uid} identified with no active games`);
    await (0, broadcastOnlineUsers_1.broadcastOnlineUsers)();
};
exports.handleIdentify = handleIdentify;
//# sourceMappingURL=handleIdentify.js.map