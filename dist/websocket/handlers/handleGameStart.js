"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleGameStart = void 0;
const messageTypes_1 = require("../../types/messageTypes");
const state_1 = require("../state");
const wsUtil_1 = require("../wsUtil");
const handleGameStart = async ({ ws, data, }) => {
    const { gameId } = data;
    const gameState = state_1.gameStates.get(gameId);
    if (!gameState) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
        return;
    }
    gameState.status = 'PLAYING';
    state_1.gameStates.set(gameId, gameState);
    (0, wsUtil_1.broadcastToGame)({
        gameId,
        message: {
            type: messageTypes_1.WebSocketMessageType.START,
            gameState,
        },
    });
};
exports.handleGameStart = handleGameStart;
//# sourceMappingURL=handleGameStart.js.map