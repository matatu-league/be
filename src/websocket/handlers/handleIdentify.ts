import { WebSocketMessageType } from '../../types/messageTypes';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import {
  clients,
  gameStates,
  playerGameMap,
  missedGameResults,
} from '../state';
import { sanitizeGameState, sendToClient, startTimeout } from '../wsUtil';
import { HandleIdentifyProps } from '../types';
import User from '../../models/User';
import {
  handleInGameReconnection,
  handleReconnection,
  handleUserReconnection,
} from '../heartbeatCleanup';
import { encryptJSON } from '../../utils';

const handleNewUser = (ws: any, uid: string, playerData: any) => {
  ws.uid = uid;
  clients.set(uid, playerData);

  sendToClient({
    ws,
    message: { type: WebSocketMessageType.IDENTIFY },
  });

  broadcastOnlineUsers();
};

// Main implementation
export const handleIdentify = async ({
  ws,
  data,
}: HandleIdentifyProps): Promise<void> => {
  const { uid, stake, gameId } = data;

  console.log(`🔑 Handling identify for user ${uid}`);
  // testGame()

  try {
    // Check if this is a reconnection attempt using the heartbeat system

    const user = await User.findOne({ uid });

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

    ws.uid = uid;

    clients.set(uid, playerData);

    const client = clients.get(uid);

    if (gameId) {
      console.log('=====IDENTIFY RECONNECTED===', gameId);
      return handleReconnection(uid, gameId);
      // handleInGameReconnection(uid, gameId, ws);
    }

    if (!gameId) {
      const gameMapId = playerGameMap.get(uid);
      const gameState = gameStates.get(gameMapId);
      if (gameState && !gameState?.gameOverState) {
        startTimeout(gameState.gameId);
        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.IDENTIFY,
            data: {
              gameState: encryptJSON(sanitizeGameState(gameState)),
            },
          }),
        );
        return;
      }
    }

    const missed = missedGameResults.get(uid);

    if (missed) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: {
            gameState: missed,
          },
        }),
      );
      missedGameResults.delete(uid);
      return;
    }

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
    // New user or no valid game
    if (!gameId) {
      await handleNewUser(ws, uid, playerData);
    }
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
