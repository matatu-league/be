"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateNewStake = exports.startTimeout = exports.handleDisconnect = exports.sendToClient = exports.registerClient = exports.broadcastToGame = exports.generateId = exports.notifyExpiry = void 0;
const broadcastOnlineUsers_1 = require("./handlers/broadcastOnlineUsers");
const state_1 = require("./state");
const endGame_1 = require("./handlers/endGame");
const Prize_1 = __importDefault(require("../models/Prize"));
const notifyExpiry = ({ requestId, pendingRequests, clients, }) => {
    const request = pendingRequests.get(requestId);
    if (!request)
        return;
    const sender = clients.get(request.from);
    if (sender) {
        sender.ws.send(JSON.stringify({
            type: 'GAME_REQUEST_EXPIRED',
            requestId,
        }));
    }
};
exports.notifyExpiry = notifyExpiry;
const generateId = () => {
    return Math.random().toString(16).slice(2) + Date.now().toString(16);
};
exports.generateId = generateId;
const broadcastToGame = ({ gameId, message, }) => {
    const gameState = state_1.gameStates.get(gameId);
    if (!gameState)
        return;
    for (const uid of Object.keys(gameState.players)) {
        const client = state_1.clients.get(uid);
        if (client) {
            client.ws.send(JSON.stringify(message));
        }
    }
};
exports.broadcastToGame = broadcastToGame;
const registerClient = (playerData) => {
    state_1.clients.set(playerData.ws.uid, playerData);
    playerData.ws.uid = playerData.ws.uid;
};
exports.registerClient = registerClient;
const sendToClient = ({ ws, message }) => {
    ws.send(JSON.stringify(message));
};
exports.sendToClient = sendToClient;
const handleDisconnect = async ({ ws, }) => {
    if (ws?.uid) {
        state_1.clients.delete(ws.uid);
        console.log(`Player ${ws.uid} disconnected`);
        await (0, broadcastOnlineUsers_1.broadcastOnlineUsers)();
    }
};
exports.handleDisconnect = handleDisconnect;
const startTimeout = (gameId) => {
    const gameState = state_1.gameStates.get(gameId);
    if (!gameState)
        return;
    // Always clear existing move timeout
    if (gameState.moveTimeout) {
        clearTimeout(gameState.moveTimeout);
    }
    gameState.moveTimeout = setTimeout(() => {
        const inactivePlayer = gameState.currentTurn;
        const opponent = Object.keys(gameState.players).find((playerId) => playerId !== inactivePlayer);
        console.log(`Player ${inactivePlayer} timed out`);
        (0, endGame_1.endGame)({
            gameId,
            winner: opponent,
            loser: inactivePlayer,
            reason: 'TIMEOUT',
        });
    }, state_1.PLAY_TIMEOUT_DURATION);
    // Also clear waitTimeout if it exists (you might want to extract this separately)
    if (gameState.waitTimeout) {
        clearTimeout(gameState.waitTimeout);
        gameState.waitTimeout = null;
    }
    state_1.gameStates.set(gameId, gameState); // Update state
};
exports.startTimeout = startTimeout;
const validateNewStake = async (balance) => {
    const prizeConfig = await Prize_1.default.findOne(); // adjust query if needed
    if (!prizeConfig)
        return null;
    const levels = prizeConfig.levels;
    // Sort from highest to lowest stake level
    const sortedLevels = [...levels].sort((a, b) => b.amount + b.charge - (a.amount + a.charge));
    return (sortedLevels.find((level) => balance >= level.amount + level.charge) || null);
};
exports.validateNewStake = validateNewStake;
