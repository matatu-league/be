// @ts-nocheck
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
import { handleReconnection } from '../heartbeatCleanup';
import { encryptJSON } from '../../utils';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import {
  validateStakeForGame,
  getStakeCost,
  STAKE_LEVELS,
} from '../../utils/stakeValidation';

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

  console.log(
    `✅ User ${_id} identified. Balance: ${playerData.balance}`
  );

  // 4. Broadcast to ALL users
  broadcastOnlineUsers();
};

export const handleIdentify = async ({
  ws,
  data,
}: HandleIdentifyProps): Promise<void> => {
  const { _id, gameId } = data;

  try {
    // 1. Fetch User Data First (Required for all paths)
    const user = await handleNearbyPlayers(data._id, data.country);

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
          _id: user._id,
          username: user.username,
          balance: user.balance,
          avatar: user.avatar,
          stake: gameState.stake, // Use the active game's stake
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

        // Prepare response data
        const reconnectData: any = {
          user,
          gameState: encryptJSON(sanitizeGameState(gameState)),
          stake: gameState.stake,
        };

        // Send IDENTIFY success with Game State
        ws.send(JSON.stringify({
          type: WebSocketMessageType.IDENTIFY,
          data: reconnectData,
        }));
        
        console.log(`🔄 User ${_id} reconnected to game ${targetGameId}`);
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
        _id: user._id,
        username: user.username,
        balance: user.balance,
        avatar: user.avatar,
        stake: missed.stake,
      });

      ws.send(JSON.stringify({
        type: WebSocketMessageType.GAME_OVER,
        data: { gameState: missed },
      }));
      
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

      const responseData = {
        user: await handleNearbyPlayers(data._id, data.country),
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
        _id: user._id,
        username: user.username,
        balance: user.balance,
        avatar: user.avatar,
        stake: { amount: 0, charge: 0 },
      });

      sendToClient({
        ws,
        message: { type: WebSocketMessageType.IDENTIFY, data: responseData },
      });

      console.log(`⚠️ User ${_id} identified with insufficient balance`);
      broadcastOnlineUsers();
      return;
    }

    // ---------------------------------------------------------
    // 5. REGISTER NEW USER
    // ---------------------------------------------------------
    const validatedStake = stakeValidation.stake;

    const playerData = {
      ws,
      _id: user._id,
      username: user.username,
      balance: user.balance,
      avatar: user.avatar,
      stake: validatedStake,
    };

    await handleNewUser(
      ws,
      _id,
      playerData,
      user,
      validatedStake,
      stakeValidation.message,
    );

  } catch (error) {
    console.error(`❌ Identify Error ${_id}:`, error);
    sendToClient({
      ws,
      message: {
        type: WebSocketMessageType.ERROR,
        data: { message: 'Identification failed', code: 'IDENTIFICATION_ERROR' },
      },
    });
  }
};