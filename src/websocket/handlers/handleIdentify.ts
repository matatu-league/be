import { WebSocketMessageType } from '../../types/messageTypes';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import { clients, gameStates, playerGameMap } from '../state';
import { registerClient, sendToClient } from '../wsUtil';
import { GameState, HandleIdentifyProps } from '../types';
import User, { UserType } from '../../models/User'; // Import the User model
import '../initialState';

// Constants
const REQUIRED_PLAYERS = 2;

// Helper functions
const isGameExpired = (gameState: any): boolean => {
  const now = Date.now();
  return gameState.turnExpiresAt && now > gameState.turnExpiresAt;
};

const handleExpiredGame = async (
  ws: any,
  uid: string,
  gameId: string,
  playerData: any,
): Promise<void> => {
  console.log(`🕐 Game ${gameId} expired, cleaning up for player ${uid}`);

  ws.uid = uid;
  clients.set(uid, playerData);

  sendToClient({
    ws,
    message: { type: WebSocketMessageType.IDENTIFY },
  });

  gameStates.delete(gameId);
  playerGameMap.delete(uid);
  await broadcastOnlineUsers();
};

// Helper function to resume move timeout
const resumeMoveTimeout = (
  gameState: GameState,
  reconnectedUid: string,
): void => {
  if (
    gameState.currentTurn === reconnectedUid &&
    gameState.pausedMoveTimeRemaining &&
    !gameState.moveTimeout
  ) {
    console.log(
      `▶️  Resuming move timeout for reconnected player ${reconnectedUid}`,
    );

    const remainingTime = gameState.pausedMoveTimeRemaining;
    gameState.turnExpiresAt = Date.now() + remainingTime;

    // Resume the timeout
    gameState.moveTimeout = setTimeout(() => {
      // Handle move timeout - you'll need to implement this based on your game logic
      console.log(`⏰ Move timeout expired for player ${reconnectedUid}`);
      // handleMoveTimeout(gameState.id, reconnectedUid);
    }, remainingTime);

    // Clean up the paused state
    delete gameState.pausedMoveTimeRemaining;

    console.log(`▶️  Resumed with ${remainingTime}ms remaining`);
  }
};

const notifyOpponentOfReconnection = (gameState: any, uid: string): void => {
  const opponentId = Object.keys(gameState.players).find((id) => id !== uid);
  const opponent = clients.get(opponentId || '');

  if (opponent?.ws.readyState === opponent.ws.OPEN) {
    // Send updated game state to opponent
    const {
      moveTimeout,
      waitTimeout,
      pausedMoveTimeRemaining,
      ...cleanGameState
    } = gameState;

    sendToClient({
      ws: opponent.ws,
      message: {
        type: WebSocketMessageType.PLAYER_RECONNECTED,
        data: {
          uid,
          gameState: cleanGameState,
        },
      },
    });
  }
};

const handleReconnection = (
  ws: any,
  uid: string,
  gameId: string,
  gameState: any,
  playerData: any,
): void => {
  const player = gameState.players[uid];

  if (player?.status === 'DISCONNECTED') {
    player.status = 'WAITING';
    delete player.reconnectionGraceEndsIn;

    // Resume move timeout if it was paused
    resumeMoveTimeout(gameState, uid);

    notifyOpponentOfReconnection(gameState, uid);
  }

  // Remove timeout properties before sending to client
  const {
    moveTimeout,
    waitTimeout,
    pausedMoveTimeRemaining,
    ...cleanGameState
  } = gameState;

  sendToClient({
    ws,
    message: {
      type: WebSocketMessageType.IDENTIFY,
      data: { gameState: cleanGameState },
    },
  });

  ws.uid = uid;
  registerClient(playerData);
  console.log(`✅ Player ${uid} reconnected to game ${gameId}`);
};

const handleExistingGame = async (
  ws: any,
  uid: string,
  gameId: string,
  playerData: any,
): Promise<'handled' | 'continue'> => {
  const gameState = gameStates.get(gameId);

  if (!gameState) {
    // Cleanup stale mapping if game no longer exists
    playerGameMap.delete(uid);
    return 'continue';
  }

  if (isGameExpired(gameState)) {
    await handleExpiredGame(ws, uid, gameId, playerData);
    return 'handled';
  }

  // Valid game - handle reconnection
  handleReconnection(ws, uid, gameId, gameState, playerData);
  return 'handled';
};

const handleNewUser = async (
  ws: any,
  uid: string,
  playerData: any,
): Promise<void> => {
  console.log(`🆕 New user ${uid} connecting`);

  ws.uid = uid;
  clients.set(uid, playerData);

  sendToClient({
    ws,
    message: { type: WebSocketMessageType.IDENTIFY },
  });

  await broadcastOnlineUsers();
};

// Main implementation
export const handleIdentify = async ({
  ws,
  data,
}: HandleIdentifyProps): Promise<void> => {
  const { uid, stake } = data; // Only extract uid from the message data

  try {
    // Fetch user details from database
    const user = await User.findOne({ uid });

    if (!user) {
      console.error(`❌ User with uid ${uid} not found in database`);
      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.ERROR,
          data: { message: 'User not found' },
        },
      });
      return;
    }

    // Create player data object with database values
    const playerData = {
      ws,
      uid: user.uid,
      username: user.username,
      balance: user.balance,
      avatar: user.avatar,
      email: user.email,
      photoURL: user.photoURL,
      position: user.position,
      points: user.points,
      gamesPlayed: user.gamesPlayed,
      gamesWon: user.gamesWon,
      winRate: user.winRate,
      lives: user.lives,
      rank: user.rank,
      stake: stake,
      // Add any other fields you need from the user model
    };

    const gameId = playerGameMap.get(uid);

    if (gameId) {
      const result = await handleExistingGame(ws, uid, gameId, playerData);
      if (result === 'handled') return;
    }

    // New user or game no longer valid
    await handleNewUser(ws, uid, playerData);
  } catch (error) {
    console.error(`❌ Error handling identify for ${uid}:`, error);

    // Send error response to client
    try {
      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.ERROR,
          data: { message: 'Failed to process identification' },
        },
      });
    } catch (sendError) {
      console.error(`❌ Failed to send error message to ${uid}:`, sendError);
    }
  }
};
