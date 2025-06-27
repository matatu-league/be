"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REQUEST_TIMEOUT_DURATION = exports.PLAY_TIMEOUT_DURATION = exports.bestOf = exports.playerGameMap = exports.gameStates = exports.pendingRequests = exports.clients = void 0;
// Initialize typed maps
exports.clients = new Map(); // uid -> PlayerData
exports.pendingRequests = new Map(); // requestId -> GameRequest
exports.gameStates = new Map(); // gameId -> GameState
exports.playerGameMap = new Map(); // uid -> gameId
exports.bestOf = 11;
exports.PLAY_TIMEOUT_DURATION = 30000; // 30 seconds
exports.REQUEST_TIMEOUT_DURATION = 10000; // 10 seconds
