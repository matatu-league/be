// src/common/models/aiUsers.ts
// @ts-nocheck
import { WebSocket } from 'ws';
import { Model } from 'mongoose';
import { DEFAULT_THEMES } from './User'; // We only import the constant, NOT the model
// import Prize from './Prize'; // ❌ REMOVED
import { clients } from '../../matatu/websocket/state';
import { GameStake, PlayerData } from '../../matatu/websocket/types';
import { registerClient } from '../../matatu/websocket/wsUtil';
import { broadcastOnlineUsers } from '../../matatu/websocket/handlers/broadcastOnlineUsers';

// AI user configurations - Only 2 AI players
const AI_USERS_CONFIG = [
  {
    accountId: 1,
    username: 'Nova',
    email: 'nova@email.com',
    avatar: 1,
    phoneNumber: '+1234567893',
    balance: 1000,
    stakeAmount: 0,
  },
  {
    accountId: 91002,
    username: 'Cipher',
    email: 'ai2@email.com',
    avatar: 2,
    phoneNumber: '+1234567894',
    balance: 99999000,
    stakeAmount: 50,
  },
];

// Track which AI users are in game
const aiUsersInGame = new Set<string>();

// Cache for prize levels to avoid frequent DB queries
let cachedPrizeLevels: any[] = [];
let lastPrizeFetch = 0;
const PRIZE_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

// ✅ UPDATED: Accepts PrizeModel to query the correct DB
const fetchPrizeLevels = async (PrizeModel: Model<any>): Promise<any[]> => {
  const now = Date.now();

  // Return cached data if it's still fresh
  if (
    cachedPrizeLevels.length > 0 &&
    now - lastPrizeFetch < PRIZE_CACHE_DURATION
  ) {
    return cachedPrizeLevels;
  }

  try {
    // ✅ USE PASSED MODEL
    const prizeData = await PrizeModel.findOne();
    if (prizeData && prizeData.levels && prizeData.levels.length > 0) {
      cachedPrizeLevels = prizeData.levels;
      lastPrizeFetch = now;
      return cachedPrizeLevels;
    } else {
      // Fallback
      cachedPrizeLevels = [
        { amount: 0, charge: 0, points: 0, name: 'Free Stakes' },
        { amount: 50, charge: 0, points: 0, name: 'Basic Stakes' },
      ];
      return cachedPrizeLevels;
    }
  } catch (error) {
    console.error('❌ Error fetching prize levels:', error);
    return [
      { amount: 0, charge: 0, points: 0, name: 'Free Stakes' },
      { amount: 50, charge: 0, points: 0, name: 'Basic Stakes' },
    ];
  }
};

// ✅ UPDATED: Accepts PrizeModel
const getAIStake = async (stakeAmount: number, PrizeModel: Model<any>): Promise<GameStake> => {
  const prizeLevels = await fetchPrizeLevels(PrizeModel);

  const level = prizeLevels.find((level) => level.amount === stakeAmount);

  if (level) {
    return {
      amount: level.amount,
      charge: level.charge,
      points: level.points,
    };
  }

  return {
    amount: stakeAmount,
    charge: 0,
    points: 0,
  };
};

// Store active AI clients
const activeAIClients = new Map<string, PlayerData>();

// ✅ UPDATED: Accepts PrizeModel to pass to getAIStake
const registerAIClient = async (userData: any, stakeAmount: number, PrizeModel: Model<any>) => {
  const aiConfig = AI_USERS_CONFIG.find(
    (config) => config.accountId === userData.accountId,
  );

  if (!aiConfig) {
    return null;
  }

  const userIdStr = userData._id.toString();
  if (activeAIClients.has(userIdStr)) {
    return activeAIClients.get(userIdStr);
  }

  const fakeWebSocket = {
    _id: userIdStr,
    send: () => {},
    close: () => {},
    on: () => {},
    removeListener: () => {},
    readyState: 1, 
  } as unknown as WebSocket & { _id: string };

  // ✅ Pass PrizeModel
  const stake = await getAIStake(stakeAmount, PrizeModel);

  const playerData: PlayerData = {
    _id: userIdStr,
    ws: fakeWebSocket,
    username: aiConfig.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: stake,
    isAI: true,
  };

  activeAIClients.set(userIdStr, playerData);
  registerClient(playerData);

  return playerData;
};

export const markAIInGame = (_id: string) => {
  if (activeAIClients.has(_id)) {
    aiUsersInGame.add(_id);
    console.log(`🎮 AI user ${_id} marked as in game`);
  }
};

export const markAIOutOfGame = (_id: string) => {
  if (activeAIClients.has(_id)) {
    aiUsersInGame.delete(_id);
    console.log(`🚶 AI user ${_id} marked as out of game`);
  }
};

export const refreshPrizeLevelsCache = async (PrizeModel: Model<any>) => {
  cachedPrizeLevels = [];
  lastPrizeFetch = 0;
  await fetchPrizeLevels(PrizeModel);
  console.log('✅ Prize levels cache refreshed');
};

export const getCurrentPrizeLevels = async (PrizeModel: Model<any>) => {
  return await fetchPrizeLevels(PrizeModel);
};

export const getAIClient = (_id?: string): PlayerData | null => {
  if (_id) {
    return activeAIClients.get(_id) || null;
  }
  return activeAIClients.values().next().value || null;
};

export const getAllAIClients = (): PlayerData[] => {
  return Array.from(activeAIClients.values());
};

export const isActiveAIClient = (_id: string): boolean => {
  return activeAIClients.has(_id);
};

export const isAIInGame = (_id?: string): boolean => {
  if (_id) {
    return aiUsersInGame.has(_id);
  }
  return aiUsersInGame.size > 0;
};

// ✅ MAIN UPDATE: Accepts UserModel and PrizeModel
export const createAIUsers = async (UserModel: Model<any>, PrizeModel: Model<any>) => {
  try {
    // 1. Fetch prizes using specific DB
    await fetchPrizeLevels(PrizeModel);

    // 2. Update themes using specific DB
    await UserModel.updateMany(
      {
        $or: [{ themes: { $exists: false } }, { themes: { $size: 0 } }],
      },
      { $set: { themes: DEFAULT_THEMES } },
    );

    const createdUsers = [];

    // 3. Process Config
    for (const config of AI_USERS_CONFIG) {
      // ✅ Use passed UserModel
      const existingUser = await UserModel.findOne({
        accountId: config.accountId,
      });

      if (existingUser) {
        await registerAIClient(existingUser, config.stakeAmount, PrizeModel);
        createdUsers.push(existingUser);
      } else {
        const aiUser = {
          accountId: config.accountId,
          username: config.username,
          email: config.email,
          avatar: config.avatar,
          phoneNumber: config.phoneNumber,
          balance: config.balance,
          isAI: true,
        };

        try {
          // ✅ Use passed UserModel
          const createdUser = await UserModel.create(aiUser);
          console.log(`✅ Successfully created ${config.username} in database`);

          await registerAIClient(createdUser, config.stakeAmount, PrizeModel);
          createdUsers.push(createdUser);
        } catch (createError: any) {
          if (createError.code === 11000) {
            console.log(
              `⚠️ ${config.username} duplicate key error. Fetching existing...`,
            );
            // ✅ Use passed UserModel
            const fetchedUser = await UserModel.findOne({
              accountId: config.accountId,
            });
            if (fetchedUser) {
              await registerAIClient(fetchedUser, config.stakeAmount, PrizeModel);
              createdUsers.push(fetchedUser);
            }
          } else {
            throw createError;
          }
        }
      }
    }

    setTimeout(async () => {
      try {
        await broadcastOnlineUsers();
        console.log('📡 Broadcasted all AI clients to all users wow');
      } catch (error) {
        console.error('❌ Error broadcasting AI clients:', error);
      }
    }, 100);

    console.log(
      `✅ AI client system started with ${activeAIClients.size} bots`,
    );
    return createdUsers;
  } catch (error) {
    console.error('❌ Error creating/registering AI users:', error);
    throw error;
  }
};