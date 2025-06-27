"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleGameRequest = void 0;
const BattleSession_1 = __importDefault(require("../../models/BattleSession"));
const messageTypes_1 = require("../../types/messageTypes");
const pushNotifications_1 = require("../../utils/pushNotifications");
const state_1 = require("../state");
const wsUtil_1 = require("../wsUtil");
const handleGameRequest = async ({ ws, data }) => {
    const { user, opponent, stake, isBattle } = data;
    // Check if either player is already in a game
    if (state_1.playerGameMap.has(user.uid) || state_1.playerGameMap.has(opponent.uid)) {
        ws.send(JSON.stringify({
            type: 'ERROR',
            message: 'One or both players are already in a game',
        }));
        return;
    }
    const toPlayer = state_1.clients.get(opponent.uid);
    const requestId = (0, wsUtil_1.generateId)();
    if (!isBattle) {
        const expiryTimeout = setTimeout(() => {
            state_1.pendingRequests.delete(requestId);
        }, 10000);
        state_1.pendingRequests.set(requestId, {
            user,
            opponent,
            stake,
            isBattle,
            timestamp: Date.now(),
            timeout: expiryTimeout,
        });
    }
    else {
        state_1.pendingRequests.set(requestId, {
            user,
            opponent,
            stake,
            isBattle,
            timestamp: Date.now(),
        });
        BattleSession_1.default.create({
            requestId,
            players: [user.uid, opponent.uid],
            stake,
            wins: { [user.uid]: 0, [opponent.uid]: 0 },
        });
    }
    if (toPlayer) {
        toPlayer.ws.send(JSON.stringify({
            type: messageTypes_1.WebSocketMessageType.GAME_REQUEST,
            data: {
                requestId,
                user,
                opponent,
                stake,
                expiresAt: Date.now() + 10000,
            },
        }));
    }
    console.log('opponent.uid=========', opponent.uid);
    await (0, pushNotifications_1.sendPushNotification)(opponent.uid, isBattle ? '⚔️ Battle Challenge!' : '🎮 Game Request!', `${user.username} has challenged you to a ${isBattle ? 'battle' : 'game'}! Tap to join.`, {
        requestId,
        type: isBattle ? 'BATTLE_REQUEST' : 'GAME_REQUEST',
        stake: JSON.stringify(stake),
    });
    console.log(`Game request sent (ID: ${requestId})`);
};
exports.handleGameRequest = handleGameRequest;
