"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handlePlayerReady = void 0;
const messageTypes_1 = require("../../types/messageTypes");
const state_1 = require("../state");
const endGame_1 = require("./endGame");
const wsUtil_1 = require("../wsUtil");
const handlePlayerReady = async ({ ws, data, }) => {
    const { gameId, uid } = data;
    const turnExpiresAt = Date.now() + state_1.PLAY_TIMEOUT_DURATION;
    const gameState = state_1.gameStates.get(gameId);
    if (!gameState || !gameState.players[uid]) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid game or player' }));
        return;
    }
    gameState.ready.add(uid);
    const allReady = gameState.ready.size === 2;
    if (allReady && gameState.status !== 'STARTED') {
        gameState.status = 'STARTED';
        gameState.turnExpiresAt = turnExpiresAt;
        if (gameState.waitTimeout) {
            clearTimeout(gameState.waitTimeout);
            gameState.waitTimeout = null;
        }
        if (!gameState.moveTimeout) {
            gameState.moveTimeout = setTimeout(() => {
                const currentTurnPlayer = gameState.currentTurn;
                const otherPlayer = Object.keys(gameState.players).find((id) => id !== currentTurnPlayer);
                console.log(`Player ${currentTurnPlayer} timed out`);
                (0, endGame_1.endGame)({
                    gameId,
                    winner: otherPlayer,
                    loser: currentTurnPlayer,
                    reason: 'TIMEOUT',
                });
            }, state_1.PLAY_TIMEOUT_DURATION);
        }
        const { moveTimeout, waitTimeout, ...newGameState } = gameState;
        (0, wsUtil_1.broadcastToGame)({
            gameId,
            message: {
                type: messageTypes_1.WebSocketMessageType.START,
                data: {
                    gameId,
                    currentTurn: gameState.currentTurn,
                    turnExpiresAt,
                    gameState: newGameState,
                },
            },
        });
        return;
    }
    if (gameState.ready.size === 1 && !gameState.waitTimeout) {
        gameState.waitTimeout = setTimeout(() => {
            console.log(`Second player did not join in time for game ${gameId}`);
            (0, endGame_1.endGame)({ gameId, winner: uid, reason: 'OPPONENT_NO_SHOW' });
        }, state_1.PLAY_TIMEOUT_DURATION);
    }
};
exports.handlePlayerReady = handlePlayerReady;
//# sourceMappingURL=handlePlayerReady.js.map