// @ts-nocheck
// websocket/handlers/identifyHandler.ts

import { WebSocketMessageType } from '../../types/messageTypes';
// import { broadcastOnlineUsers } from './broadcastOnlineUsers';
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
  isZeroStake,
} from '../../utils/stakeValidation';

const handleNewUser = (
  ws: any,
  _id: string,
  playerData: any,
  nearbyUsers: any[],
  validatedStake: any,
  stakeMessage?: string,
) => {
  ws._id = _id;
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

  // Include warning message if stake was adjusted
  if (stakeMessage) {
    responseData.warning = stakeMessage;
  }

  sendToClient({
    ws,
    message: {
      type: WebSocketMessageType.IDENTIFY,
      data: responseData,
    },
  });

  console.log(
    `✅ User ${_id} identified with stake ${
      validatedStake.amount
    } (cost: ${getStakeCost(validatedStake)}), balance: ${playerData.balance}`,
  );
};

// Main implementation
export const handleIdentify = async ({
  ws,
  data,
}: HandleIdentifyProps): Promise<void> => {
  const { _id, gameId } = data;

  try {
    console.log('=====idAB=======xxx', data._id);
    const user = await handleNearbyPlayers(data._id, data.country);

    if (!user) {
      console.error(`❌ User with _id ${_id} not found in database`);
      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.ERROR,
          data: { message: 'User not found' },
        },
      });
      return;
    }

    // Validate stake against user balance
    const stakeValidation = validateStakeForGame(200, user.balance);

    if (!stakeValidation.valid) {
      console.error(
        `❌ User ${_id} has insufficient balance: ${stakeValidation.message}`,
      );

      // Send identify response with zero stake and insufficient balance flag
      const responseData = {
        user: await handleNearbyPlayers(data._id, data.country),
        stake: {
          amount: 0,
          charge: 0,
          total: 0,
        },
        insufficientBalance: true,
        minimumRequired: getStakeCost(STAKE_LEVELS[0]),
        currentBalance: user.balance,
        availableStakes: STAKE_LEVELS.map((s) => ({
          amount: s.amount,
          charge: s.charge,
          total: getStakeCost(s),
          affordable: false, // All are unaffordable
        })),
        message: stakeValidation.message,
      };

      const playerData = {
        ws,
        _id: user._id,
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
        stake: { amount: 0, charge: 0 }, // Zero stake
      };

      clients.set(_id, playerData);

      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.IDENTIFY,
          data: responseData,
        },
      });
      return;
    }

    const validatedStake = stakeValidation.stake;

    // Log if stake was adjusted
    if (stakeValidation.message) {
      console.warn(`⚠️ ${stakeValidation.message} for user ${_id}`);
    }

    const playerData = {
      ws,
      _id: user._id,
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
      stake: validatedStake, // Use validated stake
    };

    clients.set(_id, playerData);

    const client = clients.get(_id);

    // Handle game reconnection
    if (gameId) {
      // Update stake in reconnection
      if (client) {
        client.stake = validatedStake;
      }
      return handleReconnection(_id, gameId);
    }

    // Check if user has an active game
    if (!gameId) {
      const gameMapId = playerGameMap.get(_id);
      const gameState = gameStates.get(gameMapId);
      if (gameState && !gameState?.gameOverState) {
        startTimeout(gameState.gameId);

        // console.log('=====IDENTIFY RECONNECTED===', {
        //   gameId: gameState.gameId,
        //   _id,
        //   validatedStake: validatedStake.amount,
        // });

        const reconnectData: any = {
          user,
          gameState: encryptJSON(sanitizeGameState(gameState)),
          stake: {
            amount: validatedStake.amount,
            charge: validatedStake.charge,
            total: getStakeCost(validatedStake),
          },
        };

        // Include warning if stake was adjusted
        if (stakeValidation.message) {
          reconnectData.warning = stakeValidation.message;
        }

        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.IDENTIFY,
            data: reconnectData,
          }),
        );
        return;
      }
    }

    // Check for missed game results
    const missed = missedGameResults.get(_id);
    if (missed) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: {
            gameState: missed,
          },
        }),
      );
      missedGameResults.delete(_id);
      return;
    }

    // New user or no valid game
    if (!gameId) {
      await handleNewUser(
        ws,
        _id,
        playerData,
        user,
        validatedStake,
        stakeValidation.message,
      );
    }
  } catch (error) {
    console.error(`❌ Error handling identify for ${_id}:`, error);

    try {
      sendToClient({
        ws,
        message: {
          type: WebSocketMessageType.ERROR,
          data: {
            message: 'Failed to process identification',
            code: 'IDENTIFICATION_ERROR',
          },
        },
      });
    } catch (sendError) {
      console.error(`❌ Failed to send error message to ${_id}:`, sendError);
    }
  }
};
