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
import User, { UserType } from '../../models/User';
import { endGame } from './endGame';
import { sendGameLostTimeoutNotification } from '../../firebase/notifications';
import { handleUserReconnection } from '../heartbeatCleanup';
import { testGame } from '../initialState';

// Constants
const REQUIRED_PLAYERS = 2;
const PLAY_TIMEOUT_DURATION = 35000; // 35 seconds

// Helper functions
const isGameExpired = (gameState: any): boolean => {
  const now = Date.now();
  return gameState.turnExpiresAt && now > gameState.turnExpiresAt;
};

const handleExpiredGame = (
  ws: any,
  uid: string,
  gameId: string,
  playerData: any,
) => {
  console.log(`🕘 Game ${gameId} expired, cleaning up for player ${uid}`);

  ws.uid = uid;
  clients.set(uid, playerData);

  sendToClient({
    ws,
    message: { type: WebSocketMessageType.IDENTIFY },
  });

  gameStates.delete(gameId);
  // playerGameMap.delete(uid);
  broadcastOnlineUsers();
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
        type: 'PLAYER_RECONNECTED',
        data: {
          reconnectedPlayer: uid,
          gameState: cleanGameState,
        },
      },
    });
  }
};

const handleInGameReconnection = async (
  ws: any,
  uid: string,
  gameId: string,
  gameState: any,
  playerData: any,
): Promise<void> => {
  const player = gameState.players[uid];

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
    // playerGameMap.delete(uid);
    return 'continue';
  }

  if (isGameExpired(gameState)) {
    console.log('Game expired, handling cleanup...');
    await handleExpiredGame(ws, uid, gameId, playerData);
    return 'handled';
  }

  // Valid game - handle reconnection
  await handleInGameReconnection(ws, uid, gameId, gameState, playerData);
  return 'handled';
};

const handleNewUser = (ws: any, uid: string, playerData: any) => {
  console.log(`🆕 New user ${uid} connecting`);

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
  const { uid, stake } = data;

  console.log(`🔑 Handling identify for user ${uid}`);
  // testGame()


  try {
    // Check if this is a reconnection attempt using the heartbeat system
    await handleUserReconnection(uid,ws);

    // const disconnectedInfo = disconnectedUsers.get(uid);

    // console.log('===========', disconnectedInfo);
    const gameId = playerGameMap.get(uid);

    console.log('====gameId====', data, gameId);
    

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
    

    clients.set(uid, playerData);

    if (gameId) {

      const gameState = gameStates.get(gameId);

      const {
        moveTimeout,
        waitTimeout,
        pausedMoveTimeRemaining,
        ...cleanGameState
      } = gameState;


      if (gameState?.status === 'GAME_OVER' || gameState.gameOverState) {
        console.log('GAME_OVER=======', playerData.ws.readyState);
        
        playerData.ws.send(JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: { 
            gameState: {
              ...cleanGameState,
              status: 'GAME_OVER',
              gameOverState: gameState.gameOverState
            }
          }
        }));
      }

      // ws.uid = uid;

      // clients.set(uid, playerData);
  // playerData.ws.uid = playerData.ws.uid;

      // const {
      //   moveTimeout,
      //   waitTimeout,
      //   pausedMoveTimeRemaining,
      //   ...cleanGameState
      // } = gameState;
      // ws.uid = uid;

      
      // console.log('====DISCONNECTION====', cleanGameState.lastActionAt > cleanGameState.players[uid].disconectedAt);

      // if (cleanGameState.lastActionAt > cleanGameState.players[uid]?.disconectedAt) {
      //   console.log('===MOVE SENT==',);
        
      //   sendToClient({
      //     ws,
      //     message: {
      //       type: WebSocketMessageType.MOVE,
      //       data: { gameState: cleanGameState },
      //     },
      //   });
      // }

      
      // registerClient(playerData);
      // console.log(`✅ Player ${uid} reconnected to game ${gameId}`);
      return;
      // return handleInGameReconnection(ws,uid)
      // console.log(`🔄 Heartbeat system handled reconnection for ${uid}`);
    }


    // Fetch user details from database
    // const user = await User.findOne({ uid });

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
    

    // Check for existing disconnection info (handled by heartbeat system)
    // const disconnectedInfo = disconnectedUsers.get(uid);
    // if (disconnectedInfo) {
    //   const gracePeriod = disconnectedInfo.isInGame ? 30000 : 10000;
    //   const timeSinceDisconnect = Date.now() - disconnectedInfo.disconnectTime;

    //   if (timeSinceDisconnect <= gracePeriod && disconnectedInfo.gameId) {
    //     console.log(
    //       `✅ Player ${uid} reconnected within grace period (${timeSinceDisconnect}ms)`,
    //     );

    //     const gameState = gameStates.get(disconnectedInfo.gameId);
    //     if (gameState) {
    //       await handleInGameReconnection(
    //         ws,
    //         uid,
    //         disconnectedInfo.gameId,
    //         gameState,
    //         playerData,
    //       );

    //       // Clear the disconnection timer
    //       clearTimeout(disconnectedInfo.timer);
    //       disconnectedUsers.delete(uid);
    //       return;
    //     }
    //   }
    // }

    // Check for existing game (for testing purposes - your testSuitSelector)
    // const gameId = 'hgsru70cbilk794omf8z1';
    // const gameId = playerGameMap.get(uid);
    // if (gameId) {
    //   gameStates.set(gameId, gameStates.get(gameId));
    //   // gameStates.set('hgsru70cbilk794omf8z1', testSuitSelector);

    //   const result = await handleExistingGame(ws, uid, gameId, playerData);

    //   if (result === 'handled') return;
    // }

    

    // console.log('========', disconnectedInfo);

    // const playerData = {
    //   ws,
    //   uid: user.uid,
    //   username: user.username,
    //   balance: user.balance,
    //   avatar: user.avatar,
    //   email: user.email,
    //   photoURL: user.photoURL,
    //   position: user.position,
    //   points: user.points,
    //   gamesPlayed: user.gamesPlayed,
    //   gamesWon: user.gamesWon,
    //   winRate: user.winRate,
    //   lives: user.lives,
    //   rank: user.rank,
    //   stake: stake,
    // };
    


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
