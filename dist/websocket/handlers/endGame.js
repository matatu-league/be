"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.endGame = void 0;
const User_1 = __importDefault(require("../../models/User"));
const messageTypes_1 = require("../../types/messageTypes");
const state_1 = require("../state");
const handleNearbyPlayers_1 = require("./handleNearbyPlayers");
const wsUtil_1 = require("../wsUtil");
// Implementation
const endGame = async ({ gameId, winner, loser, reason, additionalData = {}, }) => {
    const gameState = state_1.gameStates.get(gameId);
    console.log('GAME_OVER 0000');
    if (!gameState)
        return;
    state_1.playerGameMap.delete(winner);
    state_1.playerGameMap.delete(loser);
    // Clear timeout if exists
    if (gameState.moveTimeout) {
        clearTimeout(gameState.moveTimeout);
        gameState.moveTimeout = null;
    }
    // Clear timeout if exists
    if (gameState.waitTimeout) {
        clearTimeout(gameState.waitTimeout);
        gameState.waitTimeout = null;
    }
    const { charge = 0, amount = 0, points = 0 } = gameState.stake || {};
    (0, handleNearbyPlayers_1.handleNearbyPlayers)(winner);
    (0, handleNearbyPlayers_1.handleNearbyPlayers)(loser);
    let loserStake = null;
    // Update balances
    try {
        const [winnerUser, loserUser] = await Promise.all([
            User_1.default.findOne({ uid: winner }),
            User_1.default.findOne({ uid: loser }),
        ]);
        if (winnerUser) {
            winnerUser.balance += amount - charge;
            winnerUser.points += points;
            winnerUser.gamesPlayed += 1;
            winnerUser.gamesWon += 1;
            winnerUser.winRate = Math.round((winnerUser.gamesWon / winnerUser.gamesPlayed) * 100);
            winnerUser.lastPlayed = new Date();
            await winnerUser.save();
        }
        if (loserUser) {
            loserUser.balance -= amount + charge;
            loserUser.points += points;
            loserUser.gamesPlayed += 1;
            loserUser.winRate = Math.round((loserUser.gamesWon / loserUser.gamesPlayed) * 100);
            loserStake = await (0, wsUtil_1.validateNewStake)(loserUser.balance);
            loserUser.lastPlayed = new Date();
            await loserUser.save();
        }
    }
    catch (err) {
        console.error('Failed to update balances:', err);
    }
    // Notify players
    const gameOverData = {
        winner,
        loser,
        reason,
        stake: gameState.stake,
        loserStake,
        ...additionalData,
    };
    const allPlayers = Object.keys(gameState.players);
    allPlayers.forEach((playerId) => {
        let client = state_1.clients.get(playerId);
        if (client) {
            // client.balance = user.balance;
            client.stake = gameState.stake;
            // console.log('client=====',gameState.stake, client)
            client.ws.send(JSON.stringify({
                type: messageTypes_1.WebSocketMessageType.GAME_OVER,
                data: gameOverData,
            }));
        }
    });
    // await broadcastOnlineUsers();
    // Clean up game state
    setTimeout(() => {
        state_1.gameStates.delete(gameId);
    }, 5000);
};
exports.endGame = endGame;
