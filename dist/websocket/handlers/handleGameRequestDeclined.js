"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleGameRequestDeclined = void 0;
const battle_controller_1 = require("../../controllers/battle.controller");
const messageTypes_1 = require("../../types/messageTypes");
const pushNotifications_1 = require("../../utils/pushNotifications");
const state_1 = require("../state");
const handleGameRequestDeclined = async (payload) => {
    const { requestId } = payload.data;
    const request = state_1.pendingRequests.get(requestId);
    if (!request)
        return;
    if (request.timeout) {
        clearTimeout(request.timeout);
    }
    state_1.pendingRequests.delete(requestId);
    const sender = state_1.clients.get(request.user.uid);
    if (sender) {
        sender.ws.send(JSON.stringify({
            type: messageTypes_1.WebSocketMessageType.GAME_REQUEST_DECLINED,
            to: request.opponent.uid,
            from: request.user.uid,
        }));
    }
    if (request.isBattle) {
        await (0, pushNotifications_1.sendPushNotification)(request.user.uid, 'Ooops Battle Declined!', `${request.opponent.username} has declined your battle request.`, {
            type: 'BATTLE_REQUEST_DECLINED',
            requestId,
            opponentId: request.opponent.uid,
        });
        await (0, battle_controller_1.deleteBattleByRequestId)(requestId);
    }
};
exports.handleGameRequestDeclined = handleGameRequestDeclined;
//# sourceMappingURL=handleGameRequestDeclined.js.map