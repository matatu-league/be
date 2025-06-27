"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleGameRequestAccepted = void 0;
const battle_controller_1 = require("../../controllers/battle.controller");
const messageTypes_1 = require("../../types/messageTypes");
const cardUtils_1 = require("../../utils/cardUtils");
const state_1 = require("../state");
const wsUtil_1 = require("../wsUtil");
// Implementation
const handleGameRequestAccepted = async ({ ws, data, }) => {
    const { requestId } = data;
    const request = state_1.pendingRequests.get(requestId);
    if (!request) {
        ws.send(JSON.stringify({
            type: 'ERROR',
            message: 'Request expired or invalid',
        }));
        return;
    }
    if (request.timeout) {
        clearTimeout(request.timeout);
    }
    state_1.pendingRequests.delete(requestId);
    const { user, opponent, isBattle } = request;
    // Double check players aren't in other games (race condition)
    if (state_1.playerGameMap.has(user.uid) || state_1.playerGameMap.has(opponent.uid)) {
        ws.send(JSON.stringify({
            type: 'ERROR',
            message: 'One or both players are already in a game',
        }));
        return;
    }
    if (!isBattle) {
        if (opponent.balance < opponent.stake.amount + opponent.stake.charge) {
            ws.send(JSON.stringify({
                type: 'ERROR',
                message: 'opponent low balance',
            }));
            return;
        }
    }
    //
    // else {
    //   if (opponent.balance < opponent.stake.amount + opponent.stake.charge) {
    //     ws.send(
    //       JSON.stringify({
    //         type: 'ERROR',
    //         message: 'opponent low balance',
    //       }),
    //     );
    //     return;
    //   }
    // }
    const fromPlayer = state_1.clients.get(user.uid);
    const toPlayer = state_1.clients.get(opponent.uid);
    if (!fromPlayer || !toPlayer) {
        ws.send(JSON.stringify({
            type: 'ERROR',
            message: 'One or both players disconnected',
        }));
        return;
    }
    const { deck, playerHands, cuttingCard } = (0, cardUtils_1.initializeDeck)([
        user.uid,
        opponent.uid,
    ]);
    const gameId = (0, wsUtil_1.generateId)();
    const gameState = {
        gameId,
        players: playerHands,
        status: 'ACTIVE',
        userId: user.uid,
        currentTurn: user.uid,
        cuttingCard,
        deck,
        ready: new Set(),
        playedCards: [],
        currentCard: null,
        chosenSuit: null,
        createdAt: new Date(),
        stake: opponent.stake,
        isBattle,
        meta: {
            [user.uid]: {
                username: user.username,
                avatar: user.avatar,
                balance: user.balance,
            },
            [opponent.uid]: {
                username: opponent.username,
                avatar: opponent.avatar,
                balance: opponent.balance,
            },
        },
    };
    console.log(JSON.stringify(gameState));
    // Update player-game mappings
    state_1.playerGameMap.set(user.uid, gameId);
    state_1.playerGameMap.set(opponent.uid, gameId);
    state_1.gameStates.set(gameId, gameState);
    const response = {
        type: messageTypes_1.WebSocketMessageType.GAME_REQUEST_ACCEPTED,
        data: {
            gameState,
        },
    };
    fromPlayer.ws.send(JSON.stringify(response));
    toPlayer.ws.send(JSON.stringify(response));
    await (0, battle_controller_1.updateBattleStatusByRequestId)(requestId, 'ONGOING');
};
exports.handleGameRequestAccepted = handleGameRequestAccepted;
