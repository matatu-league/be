import {
  ClientsMap,
  GameStatesMap,
  PlayerGameMap,
  PendingRequestsMap,
  GameState,
} from './types';

// Initialize typed maps
export const clients: ClientsMap = new Map(); // _id -> PlayerData
export const pendingRequests: PendingRequestsMap = new Map(); // requestId -> GameRequest
export const gameStates: GameStatesMap = new Map(); // gameId -> GameState
export const playerGameMap: PlayerGameMap = new Map(); // _id -> gameId
export const disconnectedUsers = new Map(); // _id -> gameId
export const missedGameResults = new Map<string, GameState>();

export const bestOf: number = 11;

export const PLAY_TIMEOUT_DURATION = 35000; // 30 seconds
export const REQUEST_TIMEOUT_DURATION = 10000; // 10 seconds
