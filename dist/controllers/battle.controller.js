"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resumeActiveBattles = exports.updateBattleStatusByRequestId = exports.deleteBattleByRequestId = exports.recordBattleRound = void 0;
// battleController.ts
// import { v4 as uuidv4 } from 'uuid';
const BattleSession_1 = __importDefault(require("../models/BattleSession"));
const messageTypes_1 = require("../types/messageTypes");
// import { battleSessions } from '../state';
// import { clients } from '../state';
// import { WebSocketMessageType } from '../../types/messageTypes';
const state_1 = require("../websocket/state");
const recordBattleRound = async ({ battleId, winner, gameId, }) => {
    const battle = await BattleSession_1.default.findOne({ battleId });
    if (!battle || battle.status === 'COMPLETED')
        return;
    battle.wins.set(winner, (battle.wins.get(winner) || 0) + 1);
    battle.currentRound += 1;
    battle.gameIds.push(gameId);
    const requiredWins = Math.ceil(battle.bestOf / 2);
    const winnerScore = battle.wins.get(winner);
    if (winnerScore >= requiredWins) {
        battle.status = 'COMPLETED';
        battle.winner = winner;
        notifyPlayers(battle.players, {
            type: messageTypes_1.WebSocketMessageType.BATTLE_COMPLETE,
            data: {
                battleId,
                winner,
                rounds: battle.bestOf,
                wins: Object.fromEntries(battle.wins),
            },
        });
        // battleSessions.delete(battleId);
    }
    else {
        notifyPlayers(battle.players, {
            type: messageTypes_1.WebSocketMessageType.NEXT_BATTLE_ROUND,
            data: {
                battleId,
                currentRound: battle.currentRound,
                wins: Object.fromEntries(battle.wins),
            },
        });
        // battleSessions.set(battleId, battle);
    }
    await battle.save();
};
exports.recordBattleRound = recordBattleRound;
const deleteBattleByRequestId = async (requestId) => {
    try {
        const battle = await BattleSession_1.default.findOneAndDelete({ requestId });
        if (battle) {
            console.log(`🗑️ Battle with requestId ${requestId} deleted`);
        }
        else {
            console.log(`⚠️ No battle found with requestId ${requestId}`);
        }
    }
    catch (error) {
        console.error('❌ Failed to delete battle:', error.message);
        throw error;
    }
};
exports.deleteBattleByRequestId = deleteBattleByRequestId;
const updateBattleStatusByRequestId = async (requestId, newStatus) => {
    try {
        const battle = await BattleSession_1.default.findOneAndUpdate({ requestId }, { status: newStatus }, { new: true });
        if (!battle) {
            console.warn(`⚠️ No battle found for requestId ${requestId}`);
            return false;
        }
        // Update in-memory store if applicable
        console.log(`✅ Battle status updated to '${newStatus}' for requestId ${requestId}`);
        return true;
    }
    catch (error) {
        console.error('❌ Failed to update battle status:', error.message);
        return false;
    }
};
exports.updateBattleStatusByRequestId = updateBattleStatusByRequestId;
const resumeActiveBattles = async () => {
    const activeBattles = await BattleSession_1.default.find({ status: 'ONGOING' });
    activeBattles.forEach((battle) => {
        // battleSessions.set(battle.battleId, battle);
    });
};
exports.resumeActiveBattles = resumeActiveBattles;
function notifyPlayers(uids, message) {
    uids.forEach((uid) => {
        const client = state_1.clients.get(uid);
        if (client?.ws) {
            client.ws.send(JSON.stringify(message));
        }
    });
}
