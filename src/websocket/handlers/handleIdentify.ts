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
  handleReconnection,
} from '../heartbeatCleanup';
import { encryptJSON } from '../../utils';
import { handleNearbyPlayers } from './handleNearbyPlayers';

const handleNewUser = (ws: any, uid: string, playerData: any, nearbyUsers: any[]) => {
  ws.uid = uid;
  clients.set(uid, playerData);

  sendToClient({
    ws,
    message: { 
      type: WebSocketMessageType.IDENTIFY,
      data: {
        user: nearbyUsers
      }
    },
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

  try {
    const user = await handleNearbyPlayers(data.uid, data.country);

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
      rank: user.rank,
      stake: stake,
    };

    ws.uid = uid;
    clients.set(uid, playerData);

    const client = clients.get(uid);

    // Handle game reconnection
    if (gameId) {
      broadcastOnlineUsers();
      return handleReconnection(uid, gameId);
    }

    // Check if user has an active game
    if (!gameId) {
      const gameMapId = playerGameMap.get(uid);
      const gameState = gameStates.get(gameMapId);
      if (gameState && !gameState?.gameOverState) {
        startTimeout(gameState.gameId);
        
        console.log('=====IDENTIFY RECONNECTED===', {
          type: WebSocketMessageType.IDENTIFY,
          data: {
            user, 
            gameState: encryptJSON(sanitizeGameState(gameState)),
          },
        });
        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.IDENTIFY,
            data: {
              user, 
              gameState: encryptJSON(sanitizeGameState(gameState)),
            },
          }),
        );
        broadcastOnlineUsers();
        return;
      }
    }

    // Check for missed game results
    const missed = missedGameResults.get(uid);
    if (missed) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: {
            gameState: missed
          },
        }),
      );
      missedGameResults.delete(uid);
      broadcastOnlineUsers();
      return;
    }

    // New user or no valid game
    if (!gameId) {
      await handleNewUser(ws, uid, playerData, user);
    }
  } catch (error) {
    console.error(`❌ Error handling identify for ${uid}:`, error);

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