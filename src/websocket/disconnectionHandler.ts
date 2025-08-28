import { WebSocket } from 'ws';
import {
  ClientsMap,
  GameStatesMap,
  PlayerGameMap,
  GameState,
  PlayerState
} from './types';

// Enhanced disconnection tracking
interface DisconnectedPlayer {
  userId: string;
  gameId: string;
  disconnectedAt: number;
  reconnectionDeadline: number;
  wasCurrentTurn: boolean;
  remainingMoveTime?: number;
}

// Configuration
const RECONNECTION_TIMEOUT = 120000; // 2 minutes
const HEARTBEAT_INTERVAL = 30000; // 30 seconds
const MOVE_PAUSE_BUFFER = 5000; // 5 seconds buffer when pausing moves

// Enhanced maps
export const disconnectedUsers = new Map<string, DisconnectedPlayer>();
export const connectionHeartbeats = new Map<string, NodeJS.Timeout>();

// Enhanced disconnection handler
export const handleDisconnection = (ws: WebSocket, clients: ClientsMap, gameStates: GameStatesMap, playerGameMap: PlayerGameMap) => {
  // Find the disconnected user
  let disconnectedUserId: string | null = null;
  
  for (const [userId, playerData] of clients.entries()) {
    if (playerData.ws === ws) {
      disconnectedUserId = userId;
      break;
    }
  }

  if (!disconnectedUserId) return;

  console.log(`Player ${disconnectedUserId} disconnected`);
  
  // Clear heartbeat if exists
  const heartbeatTimer = connectionHeartbeats.get(disconnectedUserId);
  if (heartbeatTimer) {
    clearTimeout(heartbeatTimer);
    connectionHeartbeats.delete(disconnectedUserId);
  }

  const gameId = playerGameMap.get(disconnectedUserId);
  const gameState = gameId ? gameStates.get(gameId) : null;

  if (gameState && shouldHandleDisconnection(gameState)) {
    handleGameDisconnection(disconnectedUserId, gameState, gameStates);
    notifyPlayersOfDisconnection(gameState, disconnectedUserId, clients);
  }

  // Remove from active clients but keep in playerGameMap for reconnection
  clients.delete(disconnectedUserId);
  
  // Set reconnection timeout
  setTimeout(() => {
    handleReconnectionTimeout(disconnectedUserId, gameStates, playerGameMap);
  }, RECONNECTION_TIMEOUT);
};

// Check if game should handle disconnection (not already ended)
const shouldHandleDisconnection = (gameState: GameState): boolean => {
  return !['GAME_OVER', 'ENDED', 'TIMEOUT'].includes(gameState.status);
};

// Handle game-specific disconnection logic
const handleGameDisconnection = (userId: string, gameState: GameState, gameStates: GameStatesMap) => {
  const wasCurrentTurn = gameState.currentTurn === userId;
  let remainingMoveTime: number | undefined;

  // Calculate remaining move time if it was player's turn
  if (wasCurrentTurn && gameState.turnExpiresAt) {
    remainingMoveTime = Math.max(0, gameState.turnExpiresAt - Date.now());
    
    // Clear existing move timeout
    if (gameState.moveTimeout) {
      clearTimeout(gameState.moveTimeout);
      gameState.moveTimeout = null;
    }
  }

  // Store disconnection info
  disconnectedUsers.set(userId, {
    userId,
    gameId: gameState.gameId,
    disconnectedAt: Date.now(),
    reconnectionDeadline: Date.now() + RECONNECTION_TIMEOUT,
    wasCurrentTurn,
    remainingMoveTime
  });

  // Update game state to suspended
  gameState.status = 'SUSPENDED';
  gameState.pausedMoveTimeRemaining = remainingMoveTime;
  
  // Update player state
  if (gameState.players[userId]) {
    gameState.players[userId].connected = false;
    gameState.players[userId].disconnectedAt = Date.now();
  }

  gameStates.set(gameState.gameId, gameState);
};

// Handle reconnection attempt
export const handleReconnection = async (
  ws: WebSocket,
  userId: string,
  gameId: string,
  clients: ClientsMap,
  gameStates: GameStatesMap,
  playerGameMap: PlayerGameMap
): Promise<{ success: boolean; error?: string; gameState?: GameState }> => {
  
  console.log(`Attempting reconnection for user ${userId} to game ${gameId}`);

  // Validate reconnection
  const validation = validateReconnection(userId, gameId, gameStates);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }

  const gameState = validation.gameState!;
  const disconnectionInfo = disconnectedUsers.get(userId);

  // Restore player connection
  clients.set(userId, {
    ws,
    uid: userId,
    name: gameState.players[userId]?.name || 'Unknown',
    connected: true
  });

  // Update player state
  if (gameState.players[userId]) {
    gameState.players[userId].connected = true;
    delete gameState.players[userId].disconnectedAt;
  }

  // Resume game if all players are connected
  const allPlayersConnected = Object.values(gameState.players).every(p => p.connected);
  
  if (allPlayersConnected && gameState.status === 'SUSPENDED') {
    resumeGame(gameState, disconnectionInfo);
  }

  // Clean up disconnection tracking
  disconnectedUsers.delete(userId);

  // Setup heartbeat for reconnected player
  setupHeartbeat(userId, ws);

  // Notify other players of reconnection
  notifyPlayersOfReconnection(gameState, userId, clients);

  // Send game state sync to reconnected player
  sendGameStateSync(ws, gameState);

  gameStates.set(gameState.gameId, gameState);

  console.log(`Successfully reconnected user ${userId} to game ${gameId}`);
  
  return { success: true, gameState };
};

// Validate reconnection attempt
const validateReconnection = (
  userId: string, 
  gameId: string, 
  gameStates: GameStatesMap
): { valid: boolean; error?: string; gameState?: GameState } => {
  
  const gameState = gameStates.get(gameId);
  
  if (!gameState) {
    return { valid: false, error: 'Game not found' };
  }

  if (!gameState.players[userId]) {
    return { valid: false, error: 'User not part of this game' };
  }

  if (['GAME_OVER', 'ENDED'].includes(gameState.status)) {
    return { valid: false, error: 'Game has already ended' };
  }

  const disconnectionInfo = disconnectedUsers.get(userId);
  if (!disconnectionInfo) {
    return { valid: false, error: 'No disconnection record found' };
  }

  if (Date.now() > disconnectionInfo.reconnectionDeadline) {
    return { valid: false, error: 'Reconnection deadline expired' };
  }

  return { valid: true, gameState };
};

// Resume game after reconnection
const resumeGame = (gameState: GameState, disconnectionInfo: DisconnectedPlayer | undefined) => {
  gameState.status = gameState.status === 'SUSPENDED' ? 'PLAYING' : gameState.status;
  
  // Restore move timeout if it was the disconnected player's turn
  if (disconnectionInfo?.wasCurrentTurn && disconnectionInfo.remainingMoveTime) {
    const adjustedTime = Math.max(
      disconnectionInfo.remainingMoveTime - MOVE_PAUSE_BUFFER,
      5000 // Minimum 5 seconds
    );
    
    gameState.turnExpiresAt = Date.now() + adjustedTime;
    
    // Set new move timeout
    gameState.moveTimeout = setTimeout(() => {
      handleMoveTimeout(gameState);
    }, adjustedTime);
  }

  delete gameState.pausedMoveTimeRemaining;
};

// Handle reconnection timeout (abandon game)
const handleReconnectionTimeout = (
  userId: string,
  gameStates: GameStatesMap,
  playerGameMap: PlayerGameMap
) => {
  const disconnectionInfo = disconnectedUsers.get(userId);
  if (!disconnectionInfo) return;

  const gameState = gameStates.get(disconnectionInfo.gameId);
  if (!gameState) return;

  console.log(`Reconnection timeout for user ${userId} in game ${disconnectionInfo.gameId}`);

  // End the game due to disconnection timeout
  gameState.status = 'TIMEOUT';
  
  // Determine winner (other connected player)
  const connectedPlayers = Object.entries(gameState.players)
    .filter(([_, player]) => player.connected)
    .map(([id, _]) => id);

  if (connectedPlayers.length > 0) {
    // Award win to connected player(s)
    // Implementation depends on your game logic
  }

  // Clean up
  disconnectedUsers.delete(userId);
  playerGameMap.delete(userId);
  
  // Notify remaining players
  notifyGameTimeout(gameState, userId);
  
  gameStates.set(gameState.gameId, gameState);
};

// Setup heartbeat monitoring
const setupHeartbeat = (userId: string, ws: WebSocket) => {
  // Clear existing heartbeat
  const existingTimer = connectionHeartbeats.get(userId);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const heartbeatTimer = setTimeout(() => {
    checkPlayerConnection(userId, ws);
  }, HEARTBEAT_INTERVAL);

  connectionHeartbeats.set(userId, heartbeatTimer);
};

// Check player connection via ping
const checkPlayerConnection = (userId: string, ws: WebSocket) => {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.ping();
      // Setup next heartbeat
      setupHeartbeat(userId, ws);
    } catch (error) {
      console.log(`Heartbeat failed for user ${userId}, treating as disconnected`);
      handleDisconnection(ws, clients, gameStates, playerGameMap);
    }
  } else {
    connectionHeartbeats.delete(userId);
  }
};

// Notification functions
const notifyPlayersOfDisconnection = (gameState: GameState, disconnectedUserId: string, clients: ClientsMap) => {
  const message = {
    type: 'PLAYER_DISCONNECTED',
    data: {
      gameId: gameState.gameId,
      disconnectedPlayer: disconnectedUserId,
      gameStatus: 'SUSPENDED',
      message: 'A player has disconnected. Game suspended.',
      reconnectionDeadline: Date.now() + RECONNECTION_TIMEOUT
    }
  };

  broadcastToGame(gameState, message, clients, [disconnectedUserId]);
};

const notifyPlayersOfReconnection = (gameState: GameState, reconnectedUserId: string, clients: ClientsMap) => {
  const message = {
    type: 'PLAYER_RECONNECTED',
    data: {
      gameId: gameState.gameId,
      reconnectedPlayer: reconnectedUserId,
      gameStatus: gameState.status,
      message: 'Player has reconnected. Game resumed.'
    }
  };

  broadcastToGame(gameState, message, clients, [reconnectedUserId]);
};

const notifyGameTimeout = (gameState: GameState, timedOutUserId: string) => {
  const message = {
    type: 'GAME_TIMEOUT',
    data: {
      gameId: gameState.gameId,
      timedOutPlayer: timedOutUserId,
      gameStatus: 'TIMEOUT',
      reason: 'Player failed to reconnect'
    }
  };

  // Note: Need to implement broadcasting to remaining connected players
};

// Send complete game state to reconnected player
const sendGameStateSync = (ws: WebSocket, gameState: GameState) => {
  const syncData = {
    type: 'GAME_STATE_SYNC',
    data: {
      gameId: gameState.gameId,
      players: gameState.players,
      currentTurn: gameState.currentTurn,
      deck: gameState.deck,
      playedCards: gameState.playedCards,
      currentCard: gameState.currentCard,
      chosenSuit: gameState.chosenSuit,
      status: gameState.status,
      turnExpiresAt: gameState.turnExpiresAt,
      stake: gameState.stake,
      activePenaltyCount: gameState.activePenaltyCount,
      actions: gameState.actions
    }
  };

  ws.send(JSON.stringify(syncData));
};

// Utility function to broadcast to game players
const broadcastToGame = (
  gameState: GameState, 
  message: any, 
  clients: ClientsMap, 
  excludeUsers: string[] = []
) => {
  Object.keys(gameState.players).forEach(playerId => {
    if (excludeUsers.includes(playerId)) return;
    
    const playerData = clients.get(playerId);
    if (playerData?.ws.readyState === WebSocket.OPEN) {
      playerData.ws.send(JSON.stringify(message));
    }
  });
};

// Handle move timeout (placeholder - implement based on your game logic)
const handleMoveTimeout = (gameState: GameState) => {
  // Implementation depends on your specific game rules
  console.log(`Move timeout for game ${gameState.gameId}`);
};

// Export utility functions
export {
  setupHeartbeat,
  handleGameDisconnection,
  validateReconnection,
  sendGameStateSync,
  broadcastToGame,
  RECONNECTION_TIMEOUT,
  HEARTBEAT_INTERVAL
};