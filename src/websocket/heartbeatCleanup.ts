import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap, disconnectedUsers } from './state';
import { ExtendedWebSocket, GameState } from './types';
import { broadcastOnlineUsers } from './handlers/broadcastOnlineUsers';
import { endGame } from './handlers/endGame';
import { sendGameLostTimeoutNotification } from '../firebase/notifications';
import { 
  broadcastToGame, 
  startTimeout
} from './wsUtil';

const PING_INTERVAL = 5000;
const PONG_TIMEOUT = 8000;
const DISCONNECTION_TIMEOUT = 35000;

const failedPingAttempts = new Map<string, number>();
const disconnectionInProgress = new Set<string>();

let pingInterval: NodeJS.Timeout | null = null;

export const startHeartbeatCleanup = (): void => {
  console.log('Starting immediate disconnection heartbeat system...');

  pingInterval = setInterval(() => {
    clients.forEach((playerData, uid) => {
      if (uid.match(/ai_bot/)) return;
      if (disconnectionInProgress.has(uid)) return;

      const ws = playerData.ws as ExtendedWebSocket;
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.pongTimeout) return;

      sendPingWithTimeout(uid, ws);
    });
  }, PING_INTERVAL);
};

const sendPingWithTimeout = (uid: string, ws: ExtendedWebSocket): void => {
  try {
    ws.send(JSON.stringify({ type: 'PING' }));
    
    ws.pongTimeout = setTimeout(() => {
      handlePongTimeout(uid, ws);
    }, PONG_TIMEOUT);
  } catch (error) {
    handlePongTimeout(uid, ws);
  }
};

const handlePongTimeout = (uid: string, ws: ExtendedWebSocket): void => {
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  if (disconnectionInProgress.has(uid)) {
    return;
  }

  failedPingAttempts.set(uid, 1);
  handleUserDisconnection(uid, 'Pong timeout - immediate disconnection');
};

export const handlePongResponse = (uid: string): void => {
  const playerData = clients.get(uid);
  if (!playerData) return;

  const ws = playerData.ws as ExtendedWebSocket;
  
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }

  failedPingAttempts.set(uid, 0);
  ws.isAlive = true;

  const disconnectedInfo = disconnectedUsers.get(uid);
  if (disconnectedInfo) {
    handleUserReconnection(uid, ws);
  }
};

export const stopHeartbeatCleanup = (): void => {
  if (pingInterval) {
    clearInterval(pingInterval);
    pingInterval = null;
  }

  clients.forEach((playerData, uid) => {
    const ws = playerData.ws as ExtendedWebSocket;
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }
  });
  
  console.log('Immediate disconnection heartbeat system stopped');
};

export const handleNewConnection = (uid: string, newWs: ExtendedWebSocket): void => {
  failedPingAttempts.set(uid, 0);
  disconnectionInProgress.delete(uid);
  
  if (newWs.pongTimeout) {
    clearTimeout(newWs.pongTimeout);
    newWs.pongTimeout = undefined;
  }
  
  newWs.isAlive = true;
  console.log(`New connection established for ${uid}`);
};

const closeAndCleanupSocket = (uid: string, ws: ExtendedWebSocket, reason: string): void => {
  console.log(`Closing socket for ${uid}: ${reason}`);
  
  if (ws.pongTimeout) {
    clearTimeout(ws.pongTimeout);
    ws.pongTimeout = undefined;
  }
  
  ws.isAlive = false;
  
  try {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.terminate();
    }
  } catch (error) {
    console.error(`Error terminating socket for ${uid}:`, error);
  }
  
  ws.removeAllListeners();
  clients.delete(uid);
};

export const handleUserDisconnection = (uid: string, reason?: string): void => {
  if (disconnectionInProgress.has(uid)) {
    return;
  }

  const playerData = clients.get(uid);
  if (!playerData || uid.match(/ai_bot/)) return;

  disconnectionInProgress.add(uid);
  
  console.log(`User disconnection: ${uid} - Reason: ${reason}`);

  const ws = playerData.ws as ExtendedWebSocket;
  const gameId = playerGameMap.get(uid);
  const isInGame = !!gameId;

  closeAndCleanupSocket(uid, ws, reason || 'User disconnection');

  const timeoutHandler = async () => {
    failedPingAttempts.delete(uid);
    disconnectedUsers.delete(uid);
    playerGameMap.delete(uid);

    if (isInGame && gameId) {
      const currentGameState = gameStates.get(gameId);
      if (currentGameState) {
        const allPlayerIds = Object.keys(currentGameState.players);
        const opponentId = allPlayerIds.find(playerId => playerId !== uid);

        if (opponentId && currentGameState.players[uid]) {
          const disconnectedPlayerStake = currentGameState.stake;

          await sendGameLostTimeoutNotification({
            uid,
            stake: disconnectedPlayerStake,
          });

console.log('======LOST FROM HEARTBEAT')
          await endGame({
            gameId,
            winner: opponentId,
            loser: {
              stake: disconnectedPlayerStake,
              uid
            },
            reason: 'TIMEOUT',
          });
        }
      }
    }
  };

  const disconnectionTimeout = setTimeout(timeoutHandler, DISCONNECTION_TIMEOUT);

  disconnectedUsers.set(uid, {
    gameId: gameId || undefined,
    disconnectTime: Date.now(),
    timer: disconnectionTimeout,
    isInGame,
  });

  if (isInGame && gameId) {
    const gameState = gameStates.get(gameId);
    if (gameState && gameState.players[uid]) {
      gameState.players[uid].status = 'DISCONNECTED';
      gameState.players[uid].disconectedAt = Date.now();
      gameState.players[uid].reconnectionGraceEndsIn = Date.now() + DISCONNECTION_TIMEOUT;
      gameStates.set(gameId, gameState);

      broadcastToGame({
        gameId,
        message: {
          type: 'PLAYER_DISCONNECTED',
          disconnectedPlayer: uid,
          reconnectionTimeLimit: DISCONNECTION_TIMEOUT,
          turnExpiresAt: Date.now() + DISCONNECTION_TIMEOUT,
          gameStatus: 'SUSPENDED',
          message: `Player ${uid} disconnected. ${DISCONNECTION_TIMEOUT / 1000}s to reconnect or game ends.`
        }
      });
    }
  }

  failedPingAttempts.set(uid, 0);
  
  setTimeout(() => {
    disconnectionInProgress.delete(uid);
  }, 1000);

  broadcastOnlineUsers();
};

export const handleUserReconnection = async (uid: string, newWs: ExtendedWebSocket): Promise<boolean> => {
  const disconnectedInfo = disconnectedUsers.get(uid);
  if (!disconnectedInfo) return false;
  if(!disconnectedInfo.isInGame){
    const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;
    if (timeSinceDisconnect <= DISCONNECTION_TIMEOUT) {
      if (disconnectedInfo.timer) {
        clearTimeout(disconnectedInfo.timer);
        disconnectedUsers.delete(uid);
      }
      handleNewConnection(uid, newWs);
      return true;
    }
  }
  return false;
};

export const handleInGameReconnection = async (uid: string, gameId: string, newWs: ExtendedWebSocket): Promise<void> => {
  const disconnectedInfo = disconnectedUsers.get(uid);
    if (disconnectedInfo?.timer) {
      clearTimeout(disconnectedInfo.timer);
      disconnectedUsers.delete(uid);
    }
    
    handleNewConnection(uid, newWs);

  const gameState = gameStates.get(gameId);
  if (!gameState || !gameState.players[uid]) return;

  gameState.players[uid].status = 'PLAYING';
  delete gameState.players[uid].disconectedAt;
  delete gameState.players[uid].reconnectionGraceEndsIn;

  gameState.status = 'PLAYING';
  gameStates.set(gameId, gameState);
  startTimeout(gameId);

  playerGameMap.set(uid, gameId);

  const { moveTimeout, waitTimeout, ...cleanGameState } = gameState;
  broadcastToGame({
    gameId,
    message: {
      type: 'PLAYER_RECONNECTED',
      data: { gameState: cleanGameState }
    }
  });
};

