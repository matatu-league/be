// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import {
  clients,
  gameStates,
  playerGameMap,
  missedGameResults,
} from '../state';
import {
  sanitizeGameState,
  sendToClient,
  startTimeout,
  broadcastToGame,
} from '../wsUtil';
import { HandleIdentifyProps } from '../types';
import { handleReconnection } from '../heartbeatCleanup';
import { encryptJSON } from '../../utils';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import {
  validateStakeForGame,
  getStakeCost,
  STAKE_LEVELS,
} from '../../utils/stakeValidation';
import { ObjectId } from 'mongodb'; // ✅ Added ObjectId import for generating random IDs

const validStakes = [
  { amount: 0, charge: 0, points: 0, name: 'LOSER_PAY' },
  { amount: 50, charge: 0, points: 3, name: 'LOSER_PAY' },
  { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' },
  { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
  { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' },
];

/**
 * Handles adding a new user to the session and broadcasting their arrival.
 */
const handleNewUser = (
  ws: any,
  _id: string,
  playerData: any,
  nearbyUsers: any[],
  validatedStake: any,
  stakeMessage?: string,
) => {
  // 1. Set ID on the socket object
  ws._id = _id;

  // 2. Add to the Global Clients Map
  clients.set(_id, playerData);

  const responseData: any = {
    user: nearbyUsers,
    stake: {
      amount: validatedStake.amount,
      charge: validatedStake.charge,
      total: getStakeCost(validatedStake),
      name: validatedStake.name, // Include extra fields if available
      points: validatedStake.points,
    },
    availableStakes: STAKE_LEVELS.map((s) => ({
      amount: s.amount,
      charge: s.charge,
      total: getStakeCost(s),
      affordable: playerData.balance >= getStakeCost(s),
    })),
  };

  if (stakeMessage) {
    responseData.warning = stakeMessage;
  }

  // 3. Send successful ID response to the user
  sendToClient({
    ws,
    message: {
      type: WebSocketMessageType.IDENTIFY,
      data: responseData,
    },
  });

  // 4. Broadcast to ALL users
  broadcastOnlineUsers();
};

export const handleIdentify = async ({
  ws,
  data,
}: HandleIdentifyProps): Promise<void> => {
  // Ensure _id is a string from the start
  const _id = String(data._id);
  const { gameId } = data;

  // ✅ EXTRACT MODELS FROM WEBSOCKET CONTEXT
  // server.ts attaches ws.db, so we must use it to ensure we query the correct DB (Matatu vs Whot)
  if (!ws.db) {
    console.error("❌ Critical: ws.db is undefined in handleIdentify.");
    sendToClient({
      ws,
      message: {
        type: WebSocketMessageType.ERROR,
        data: { message: 'Internal Server Error: DB Context missing' },
      },
    });
    return;
  }

  // ✅ Extracted Announcement model as well
  const { User, Tournament, Prize, Theme, Announcement } = ws.db;

  try {
    // 1. Fetch User Data First (Required for all paths)
    // ✅ Pass the extracted models to handleNearbyPlayers, including Announcement
    const user = await handleNearbyPlayers(
      _id,
      null,
      { User, Tournament, Prize, Theme, Announcement }
    );

    if (!user) {
      console.error(`❌ User ${_id} not found`);
      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.ERROR,
          data: { message: 'User not found' },
        },
      });
      return;
    }

    // ✅ SEND ANNOUNCEMENTS EXPLICITLY DURING IDENTIFY
    // If the backend found unseen announcements for this user, send them down instantly
    if (user.announcements && user.announcements.length > 0) {
      sendToClient({
        ws,
        message: {
          type: 'PUBLIC_ANNOUNCEMENTS' as any, // Cast to any to bypass strict enum checks if needed
          data: user.announcements,
        },
      });
      
      // Remove it from the user object so it isn't redundantly packaged into the IDENTIFY response
      delete user.announcements; 
    }

    // Ensure user._id from DB is also treated as a string
    const userId = String(user._id);

    // Prepare myBattle object for the client if it exists
    let myBattleForClient = undefined;
    if (user.myBattle) {
      myBattleForClient = {
        _id: user.myBattle._id,
        stake: user.myBattle.stake,
        matchFormat: user.myBattle.matchFormat,
        rules: user.myBattle.rules,
      };
    }

    // ---------------------------------------------------------
    // 2. PRIORITY CHECK: EXISTING GAME
    // Check if user is in a game via Explicit ID or Map Lookup
    // ---------------------------------------------------------

    // Check if we have a mapping for this player
    const mappedGameId = playerGameMap.get(_id);
    const targetGameId = gameId || mappedGameId;

    if (targetGameId) {
      const gameState = gameStates.get(targetGameId);

      // Only reconnect if game exists and is NOT in a finalized game over state
      if (gameState && !gameState.gameOverState) {
        // Construct player data for the client map using the GAME'S stake
        const playerData = {
          ws,
          _id: userId,
          username: user.username,
          balance: user.balance,
          avatar: user.avatar,
          stake: gameState.stake, // Use the active game's stake
          myBattle: myBattleForClient, // Add myBattle info
        };

        // ALWAYS update ws._id
        ws._id = _id;

        // ALWAYS register/update in clients map
        clients.set(_id, playerData);

        // Run specific reconnection handlers
        if (gameId) {
          await handleReconnection(_id, gameId);
        }

        // Ensure the turn timer is active/managed
        startTimeout(gameState.gameId);

        // Prepare clean state for both the user and the broadcast
        const cleanGameState = encryptJSON(sanitizeGameState(gameState));

        // Prepare response data
        const reconnectData: any = {
          user,
          gameState: cleanGameState,
          stake: gameState.stake,
        };

        // Send IDENTIFY success with Game State to the reconnecting user
        ws.send(
          JSON.stringify({
            type: WebSocketMessageType.IDENTIFY,
            data: reconnectData,
          }),
        );

        // --- BROADCAST RECONNECTION TO GAME ---
        // Sends updated full state to all players in the game (including opponent) to ensure sync.
        // broadcastToGame handles iterating over gameState.players (which is an object map).
        broadcastToGame({
          gameId: targetGameId,
          message: {
            type: WebSocketMessageType.PLAYER_RECONNECTED,
            data: { gameState: cleanGameState },
          },
        });

        broadcastOnlineUsers();
        return; // EXIT HERE - Do not proceed to stake validation or new user logic
      } else {
        // If map had an ID but game is gone/over, clean up the map
        if (mappedGameId && !gameStates.has(mappedGameId)) {
          playerGameMap.delete(_id);
        }
      }
    }

    // ---------------------------------------------------------
    // 3. CHECK MISSED RESULTS
    // ---------------------------------------------------------
    const missed = missedGameResults.get(_id);
    if (missed) {
      // ALWAYS set ws._id
      ws._id = _id;

      // ALWAYS register in clients map
      clients.set(_id, {
        ws,
        _id: userId,
        username: user.username,
        balance: user.balance,
        avatar: user.avatar,
        stake: missed.stake,
        myBattle: myBattleForClient, // Add myBattle info
      });

      ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: { gameState: missed },
        }),
      );

      missedGameResults.delete(_id);
      broadcastOnlineUsers();
      return;
    }

    // ---------------------------------------------------------
    // 4. NEW SESSION STAKE VALIDATION
    // ---------------------------------------------------------
    const stakeValidation = validateStakeForGame(200, user.balance);

    // Handle Insufficient Balance
    if (!stakeValidation.valid) {
      // ALWAYS set ws._id
      ws._id = _id;

      // ✅ Re-fetch user data with models to include in response
      const userData = await handleNearbyPlayers(_id, null, { User, Tournament, Prize, Theme, Announcement });
      delete userData.announcements; // We already sent them above

      const responseData = {
        user: userData,
        stake: { amount: 0, charge: 0, total: 0 },
        insufficientBalance: true,
        minimumRequired: getStakeCost(STAKE_LEVELS[0]),
        currentBalance: user.balance,
        availableStakes: STAKE_LEVELS.map((s) => ({
          amount: s.amount,
          charge: s.charge,
          total: getStakeCost(s),
          affordable: false,
        })),
        message: stakeValidation.message,
      };

      // ALWAYS register in clients map as inactive/low-balance client
      clients.set(_id, {
        ws,
        _id: userId,
        username: user.username,
        balance: user.balance,
        avatar: user.avatar,
        stake: { amount: 0, charge: 0 },
        myBattle: myBattleForClient, // Add myBattle info
      });

      sendToClient({
        ws,
        message: { type: WebSocketMessageType.IDENTIFY, data: responseData },
      });
      broadcastOnlineUsers();
      return;
    }

    // ---------------------------------------------------------
    // 5. REGISTER NEW USER
    // ---------------------------------------------------------
    let finalStake = stakeValidation.stake;

    // Find the full stake object (with name, points, etc.) that matches the validated amount
    const matchedStake = validStakes.find(
      (s) => s.amount === finalStake.amount,
    );
    if (matchedStake) {
      finalStake = matchedStake;
    }

    const gamesPlayed = user.gamesPlayed !== undefined ? user.gamesPlayed : 0;

    const playerData: any = {
      ws,
      _id: userId,
      username: user.username,
      balance: user.balance,
      avatar: user.avatar,
      stake: finalStake,
      gamesPlayed: gamesPlayed, 
      myBattle: myBattleForClient, // Add myBattle info
    };

    // ✅ NEW LOGIC: Put new users directly "inplay" to avoid selection
    if (gamesPlayed === 0) {
      const tutorialBotId = new ObjectId().toString();
      const tutorialGameId = new ObjectId().toString();

      // Flag them as busy in the player client payload
      playerData.inGameWith = tutorialBotId;
      playerData.gameId = tutorialGameId;

      // Lock them in the global game map so they are entirely excluded from matchmaking
      playerGameMap.set(userId, tutorialGameId);
      
    }

    await handleNewUser(
      ws,
      _id,
      playerData,
      user,
      finalStake,
      stakeValidation.message,
    );
  } catch (error) {
    console.error(`❌ Identify Error ${_id}:`, error);
    sendToClient({
      ws,
      message: {
        type: WebSocketMessageType.ERROR,
        data: {
          message: 'Identification failed',
          code: 'IDENTIFICATION_ERROR',
        },
      },
    });
  }
};