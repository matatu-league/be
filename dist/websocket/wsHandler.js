"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleWebSocketConnection = void 0;
// WebSocketHandler
const messageTypes_1 = require("../types/messageTypes");
const handleGameRequest_1 = require("./handlers/handleGameRequest");
const handleGameRequestAccepted_1 = require("./handlers/handleGameRequestAccepted");
const handleGameRequestDeclined_1 = require("./handlers/handleGameRequestDeclined");
const handleGameStart_1 = require("./handlers/handleGameStart");
const handleIdentify_1 = require("./handlers/handleIdentify");
const handleMove_1 = require("./handlers/handleMove");
const handleOnlineUsersRequest_1 = require("./handlers/handleOnlineUsersRequest");
const handlePlayerReady_1 = require("./handlers/handlePlayerReady");
const handleUpdateStake_1 = require("./handlers/handleUpdateStake");
const wsUtil_1 = require("./wsUtil");
const handleWebSocketConnection = (ws) => {
    console.log('New client connected');
    ws.on('message', async (message) => {
        try {
            const payload = JSON.parse(message);
            const data = payload.data;
            switch (payload.type) {
                case messageTypes_1.WebSocketMessageType.IDENTIFY:
                    await (0, handleIdentify_1.handleIdentify)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.UPDATE_STAKE:
                    await (0, handleUpdateStake_1.handleUpdateStake)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.START:
                    await (0, handleGameStart_1.handleGameStart)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.MOVE:
                    await (0, handleMove_1.handleMove)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.PING:
                    ws.send(JSON.stringify({ type: 'PONG' }));
                    break;
                case messageTypes_1.WebSocketMessageType.GAME_REQUEST:
                    await (0, handleGameRequest_1.handleGameRequest)({ ws, data });
                    // await handleNearbyPlayers(ws, data);
                    break;
                case messageTypes_1.WebSocketMessageType.PLAYER_READY:
                    await (0, handlePlayerReady_1.handlePlayerReady)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.GAME_REQUEST_ACCEPTED:
                    await (0, handleGameRequestAccepted_1.handleGameRequestAccepted)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.GAME_REQUEST_DECLINED:
                    await (0, handleGameRequestDeclined_1.handleGameRequestDeclined)({ ws, data });
                    break;
                case messageTypes_1.WebSocketMessageType.ONLINE_USERS:
                    await (0, handleOnlineUsersRequest_1.handleOnlineUsersRequest)(ws);
                    break;
                default:
                    console.warn(`Unknown message type: ${data.type}`);
                    ws.send(JSON.stringify({ type: 'ERROR', message: 'Unknown message type' }));
            }
        }
        catch (error) {
            console.error('Error handling message:', error);
            ws.send(JSON.stringify({ type: 'ERROR', message: error.message }));
        }
    });
    ws.on('close', () => {
        (0, wsUtil_1.handleDisconnect)(ws);
    });
};
exports.handleWebSocketConnection = handleWebSocketConnection;
