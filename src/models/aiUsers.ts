// @ts-nocheck
import { WebSocket } from 'ws';
import User, { DEFAULT_THEMES } from './User';
import Prize from './Prize';
import { clients } from '../websocket/state';
import { GameStake, PlayerData } from '../websocket/types';
import { registerClient } from '../websocket/wsUtil';
import { broadcastOnlineUsers } from '../websocket/handlers/broadcastOnlineUsers';

// AI user configurations - Only 2 AI players
// Removed _id field to allow MongoDB to generate valid ObjectIds
const AI_USERS_CONFIG = [
  {
    // _id removed to prevent CastError
    accountId: 1,
    username: 'Nova',
    email: 'nova@email.com',
    avatar: 1,
    phoneNumber: '+1234567893',
    balance: 1000,
    stakeAmount: 0,
  },
  // {
  //   accountId: 91002,
  //   username: 'Cipher',
  //   email: 'ai2@email.com',
  //   avatar: 2,
  //   phoneNumber: '+1234567894',
  //   balance: 1000,
  //   stakeAmount: 50,
  // },
];

// Track which AI users are in game
const aiUsersInGame = new Set<string>();

// Cache for prize levels to avoid frequent DB queries
let cachedPrizeLevels: any[] = [];
let lastPrizeFetch = 0;
const PRIZE_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

// Fetch prize levels from database
const fetchPrizeLevels = async (): Promise<any[]> => {
  const now = Date.now();

  // Return cached data if it's still fresh
  if (
    cachedPrizeLevels.length > 0 &&
    now - lastPrizeFetch < PRIZE_CACHE_DURATION
  ) {
    return cachedPrizeLevels;
  }

  try {
    const prizeData = await Prize.findOne();
    if (prizeData && prizeData.levels && prizeData.levels.length > 0) {
      cachedPrizeLevels = prizeData.levels;
      lastPrizeFetch = now;
      return cachedPrizeLevels;
    } else {
      // Fallback to basic stakes if no prize data exists
      cachedPrizeLevels = [
        { amount: 0, charge: 0, points: 0, name: 'Free Stakes' },
        { amount: 50, charge: 0, points: 0, name: 'Basic Stakes' },
      ];
      return cachedPrizeLevels;
    }
  } catch (error) {
    console.error('❌ Error fetching prize levels:', error);
    // Return fallback stakes on error
    return [
      { amount: 0, charge: 0, points: 0, name: 'Free Stakes' },
      { amount: 50, charge: 0, points: 0, name: 'Basic Stakes' },
    ];
  }
};

// Get stake for AI user based on configured amount
const getAIStake = async (stakeAmount: number): Promise<GameStake> => {
  const prizeLevels = await fetchPrizeLevels();

  // Find the matching stake level from database
  const level = prizeLevels.find((level) => level.amount === stakeAmount);

  if (level) {
    return {
      amount: level.amount,
      charge: level.charge,
      points: level.points,
    };
  }

  // Fallback to configured stake if not found in database
  return {
    amount: stakeAmount,
    charge: 0,
    points: 0,
  };
};

// Store active AI clients
const activeAIClients = new Map<string, PlayerData>();

// Helper to register AI user as a client
const registerAIClient = async (userData: any, stakeAmount: number) => {
  // Check if this is an AI user by matching Account ID
  const aiConfig = AI_USERS_CONFIG.find(
    (config) => config.accountId === userData.accountId,
  );

  if (!aiConfig) {
    return null;
  }

  // Check if client already exists (using string version of ObjectId)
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
    readyState: 1, // WebSocket.OPEN
  } as unknown as WebSocket & { _id: string };

  // Get stake based on configured amount
  const stake = await getAIStake(stakeAmount);

  const playerData: PlayerData = {
    _id: userIdStr,
    ws: fakeWebSocket,
    username: aiConfig.username, // Use username from config
    avatar: userData.avatar,
    balance: userData.balance,
    stake: stake,
    isAI: true,
  };

  activeAIClients.set(userIdStr, playerData);
  registerClient(playerData);

  return playerData;
};

// Mark AI user as in game
export const markAIInGame = (_id: string) => {
  if (activeAIClients.has(_id)) {
    aiUsersInGame.add(_id);
    console.log(`🎮 AI user ${_id} marked as in game`);
  }
};

// Mark AI user as out of game
export const markAIOutOfGame = (_id: string) => {
  if (activeAIClients.has(_id)) {
    aiUsersInGame.delete(_id);
    console.log(`🚶 AI user ${_id} marked as out of game`);
  }
};

// Force refresh prize levels cache
export const refreshPrizeLevelsCache = async () => {
  cachedPrizeLevels = [];
  lastPrizeFetch = 0;
  await fetchPrizeLevels();
  console.log('✅ Prize levels cache refreshed');
};

// Get current prize levels (for debugging)
export const getCurrentPrizeLevels = async () => {
  return await fetchPrizeLevels();
};

// Get AI client by UID
export const getAIClient = (_id?: string): PlayerData | null => {
  if (_id) {
    return activeAIClients.get(_id) || null;
  }
  // Return first AI client if no UID specified (backwards compatibility)
  return activeAIClients.values().next().value || null;
};

// Get all AI clients
export const getAllAIClients = (): PlayerData[] => {
  return Array.from(activeAIClients.values());
};

// Check if a UID is an active AI client
export const isActiveAIClient = (_id: string): boolean => {
  return activeAIClients.has(_id);
};

// Check if AI user is in game
export const isAIInGame = (_id?: string): boolean => {
  if (_id) {
    return aiUsersInGame.has(_id);
  }
  return aiUsersInGame.size > 0;
};

// Main function to create/register AI users as clients
export const createAIUsers = async () => {
  try {
    // Fetch prize levels first
    await fetchPrizeLevels();

    // Update users with missing themes
    await User.updateMany(
      {
        $or: [{ themes: { $exists: false } }, { themes: { $size: 0 } }],
      },
      { $set: { themes: DEFAULT_THEMES } },
    );

    const createdUsers = [];

    // Process each AI user configuration
    for (const config of AI_USERS_CONFIG) {
      // Check if AI user already exists by accountId (Safe look up)
      const existingUser = await User.findOne({
        accountId: config.accountId,
      });

      if (existingUser) {
        console.log(
          `⚠️ ${config.username} (Acc: ${config.accountId}) already exists. Registering...`,
        );

        // Register existing database user as client
        await registerAIClient(existingUser, config.stakeAmount);
        createdUsers.push(existingUser);
      } else {
        // Create AI user in database (Let Mongo generate _id)
        const aiUser = {
          accountId: config.accountId,
          username: config.username,
          email: config.email,
          avatar: config.avatar,
          phoneNumber: config.phoneNumber,
          balance: config.balance,
          isAI: true,
          // _id is omitted, so Mongo generates a valid ObjectId
        };

        try {
          const createdUser = await User.create(aiUser);
          console.log(`✅ Successfully created ${config.username} in database`);

          // Register as client
          await registerAIClient(createdUser, config.stakeAmount);
          createdUsers.push(createdUser);
        } catch (createError: any) {
          if (createError.code === 11000) {
            console.log(
              `⚠️ ${config.username} duplicate key error. Fetching existing...`,
            );
            const fetchedUser = await User.findOne({
              accountId: config.accountId,
            });
            if (fetchedUser) {
              await registerAIClient(fetchedUser, config.stakeAmount);
              createdUsers.push(fetchedUser);
            }
          } else {
            throw createError;
          }
        }
      }
    }

    // Broadcast all AI clients once after registration
    setTimeout(async () => {
      try {
        await broadcastOnlineUsers();
        console.log('📡 Broadcasted all AI clients to all users');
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