import { WebSocketMessageType } from '../../types/messageTypes';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import {
  clients,
  gameStates,
  playerGameMap,
  disconnectedUsers,
} from '../state';
import { registerClient, sendToClient } from '../wsUtil';
import { GameState, HandleIdentifyProps } from '../types';
import User, { UserType } from '../../models/User'; // Import the User model
import { endGame } from './endGame'; // Import endGame function
import '../initialState';
import { sendGameLostTimeoutNotification } from '../../firebase/notifications';
import { testSuitSelector } from '../initialState';

// Constants
const REQUIRED_PLAYERS = 2;
const PLAY_TIMEOUT_DURATION = 35000; // 35 seconds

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

// Helper function to resume move timeout with fresh time
const resumeMoveTimeout = (
  gameState: GameState,
  reconnectedUid: string,
): void => {
  if (gameState.currentTurn === reconnectedUid && !gameState.moveTimeout) {
    console.log(
      `▶️ Setting fresh move timeout for reconnected player ${reconnectedUid}`,
    );

    // Use fresh PLAY_TIMEOUT_DURATION instead of pausedMoveTimeRemaining
    const freshTime = PLAY_TIMEOUT_DURATION;
    gameState.turnExpiresAt = Date.now() + freshTime;

    // Set new timeout
    gameState.moveTimeout = setTimeout(() => {
      console.log(`⏰ Move timeout expired for player ${reconnectedUid}`);
      const opponentId = Object.keys(gameState.players).find(
        (id) => id !== reconnectedUid,
      );
      if (opponentId) {
        sendGameLostTimeoutNotification({
          uid: reconnectedUid,
          stake: gameState.stake.amount,
        });
        endGame({
          gameId: gameState.gameId,
          winner: opponentId,
          loser: { uid: reconnectedUid, stake: gameState.stake },
          reason: 'TIMEOUT',
        });
      }
    }, freshTime);

    // Clean up the paused state if it exists
    if (gameState.pausedMoveTimeRemaining) {
      delete gameState.pausedMoveTimeRemaining;
    }

    console.log(`▶️ Set fresh timeout with ${freshTime}ms`);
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
        type: WebSocketMessageType.IDENTIFY,
        data: {
          uid,
          gameState: cleanGameState,
        },
      },
    });
  }
};

const handleReconnection = async (
  ws: any,
  uid: string,
  gameId: string,
  gameState: any,
  playerData: any,
): Promise<void> => {
  const player = gameState.players[uid];
  const disconnectedInfo = disconnectedUsers.get(uid);
  const gracePeriod = 30000; // 30 seconds

  if (
    disconnectedInfo &&
    Date.now() - disconnectedInfo.disconnectTime > gracePeriod
  ) {
    // Grace period expired, end the game
    console.log(
      `⏰ Grace period expired for player ${uid}, ending game ${gameId}`,
    );
    const opponentId = Object.keys(gameState.players).find((id) => id !== uid);
    if (opponentId) {
      // Send game-over message to the reconnecting player
      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.GAME_OVER,
          data: {
            winner: opponentId,
            loser: uid,
            reason: 'RECONNECT_TIMEOUT',
          },
        },
      });

      await endGame({
        gameId,
        winner: opponentId,
        loser: { uid, stake: playerData.stake },
        reason: 'RECONNECT_TIMEOUT',
      });
    }
    // Clean up disconnected user data
    if (disconnectedInfo) {
      clearTimeout(disconnectedInfo.timer);
      disconnectedUsers.delete(uid);
    }
    return;
  }

  if (player?.status === 'DISCONNECTED') {
    player.status = 'WAITING';
    delete player.reconnectionGraceEndsIn;

    // Resume move timeout with fresh time if it's the player's turn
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
  // Clean up disconnected user data after successful reconnection
  if (disconnectedInfo) {
    clearTimeout(disconnectedInfo.timer);
    disconnectedUsers.delete(uid);
  }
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
    console.log('====================================');
    console.log('expired');
    console.log('====================================');
    await handleExpiredGame(ws, uid, gameId, playerData);
    return 'handled';
  }


  // Valid game - handle reconnection
  await handleReconnection(ws, uid, gameId, gameState, playerData);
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
    };

    // Check for reconnection within grace period
    if (disconnectedUsers && typeof disconnectedUsers.get === 'function') {
      const disconnectedInfo = disconnectedUsers.get(uid);
      if (disconnectedInfo) {
        const gracePeriod = 30000; // 30 seconds
        const timeSinceDisconnect =
          Date.now() - disconnectedInfo.disconnectTime;

        if (timeSinceDisconnect <= gracePeriod) {
          console.log(
            `✅ Player ${uid} reconnected within grace period (${timeSinceDisconnect}ms)`,
          );
          const gameId = disconnectedInfo.gameId;
          if (gameId) {
            const gameState = gameStates.get(gameId);
            if (gameState) {
              await handleReconnection(ws, uid, gameId, gameState, playerData);
              return;
            } else {
              // Clean up stale game mapping
              playerGameMap.delete(uid);
            }
          }
        } else {
          // Grace period expired, retain game data and wait for reconnection
          console.log(
            `⏰ Grace period expired for player ${uid}, retaining game data`,
          );
          // Do not clean up gameStates or playerGameMap
        }
      }
    } else {
      console.warn(`⚠️ disconnectedUsers is not properly initialized`);
    }

    // Check for existing game
    const gameId = 'hgsru70cbilk794omf8z1' || playerGameMap.get(uid);
    if (gameId) {
      gameStates.set('hgsru70cbilk794omf8z1', testSuitSelector);

      console.log();

      const result = await handleExistingGame(ws, uid, gameId, playerData);

      console.log('==result===', result);
      if (result === 'handled') return;
    }

    // New user or no valid game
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
