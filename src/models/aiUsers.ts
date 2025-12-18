// @ts-nocheck
import { WebSocket } from 'ws';
import User, { DEFAULT_THEMES } from './User';
import Prize from './Prize';
import { clients } from '../websocket/state';
import { GameStake, PlayerData } from '../websocket/types';
import { registerClient } from '../websocket/wsUtil';
import { broadcastOnlineUsers } from '../websocket/handlers/broadcastOnlineUsers';

// AI user UIDs
const AI_USER_UIDS = {
  NOVA: 'ai_bot_nova_001',
  CIPHER: 'ai_bot_cipher_002',
};

// AI user configurations - Only 2 AI players
const AI_USERS_CONFIG = [
  {
    _id: AI_USER_UIDS.NOVA,
    accountId: 1,
    username: 'Nova',
    email: 'nova@email.com',
    avatar: 1,
    phoneNumber: '+1234567893',
    balance: 1000,
    stakeAmount: 0,
  },
  // {
  //   _id: AI_USER_UIDS.CIPHER,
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
  // Check if this is an AI user
  const aiConfig = AI_USERS_CONFIG.find(
    (config) => config._id === userData._id,
  );
  if (!aiConfig) {
    return null;
  }

  // Check if client already exists
  if (activeAIClients.has(userData._id)) {
    return activeAIClients.get(userData._id);
  }

  const fakeWebSocket = {
    _id: userData._id,
    send: () => {},
    close: () => {},
    on: () => {},
    removeListener: () => {},
    readyState: 1, // WebSocket.OPEN
  } as unknown as WebSocket & { _id: string };

  // Get stake based on configured amount
  const stake = await getAIStake(stakeAmount);

  const playerData: PlayerData = {
    _id: userData._id,
    ws: fakeWebSocket,
    username: aiConfig.username, // Use username from config, not database
    avatar: userData.avatar,
    balance: userData.balance,
    stake: stake,
    isAI: true,
  };

  activeAIClients.set(userData._id, playerData);
  registerClient(playerData);

  return playerData;
};

// Mark AI user as in game
export const markAIInGame = (_id: string) => {
  const isAIUser = AI_USERS_CONFIG.some((config) => config._id === _id);
  if (isAIUser) {
    aiUsersInGame.add(_id);
    console.log(`🎮 AI user ${_id} marked as in game`);
  }
};

// Mark AI user as out of game
export const markAIOutOfGame = (_id: string) => {
  const isAIUser = AI_USERS_CONFIG.some((config) => config._id === _id);
  if (isAIUser) {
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
  // Return true if any AI user is in game (backwards compatibility)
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
      // Check if AI user already exists by _id OR accountId
      const existingUser = await User.findOne({
        $or: [{ _id: config._id }, { accountId: config.accountId }],
      });

      if (existingUser) {
        console.log(
          `⚠️ ${config.username} (${config._id}) already exists in database. Registering as client...`,
        );

        // Register existing database user as client with configured stake
        await registerAIClient(existingUser, config.stakeAmount);
        createdUsers.push(existingUser);

        console.log(
          `✅ ${config.username} registered with stake ${config.stakeAmount}`,
        );
      } else {
        // Create AI user in database (one-time setup)
        const aiUser = {
          _id: config._id,
          accountId: config.accountId,
          username: config.username,
          email: config.email,
          avatar: config.avatar,
          phoneNumber: config.phoneNumber,
          balance: config.balance,
          isAI: true,
        };

        try {
          // Save to database (one-time setup)
          const createdUser = await User.create(aiUser);
          console.log(`✅ Successfully created ${config.username} in database`);

          // Register as client
          await registerAIClient(createdUser, config.stakeAmount);
          createdUsers.push(createdUser);

          console.log(
            `✅ ${config.username} registered with stake ${config.stakeAmount}`,
          );
        } catch (createError: any) {
          // Handle duplicate key error specifically
          if (createError.code === 11000) {
            console.log(
              `⚠️ ${config.username} duplicate detected during creation. Fetching existing user...`,
            );

            // Fetch the existing user and register it
            const fetchedUser = await User.findOne({
              $or: [{ _id: config._id }, { accountId: config.accountId }],
            });

            if (fetchedUser) {
              await registerAIClient(fetchedUser, config.stakeAmount);
              createdUsers.push(fetchedUser);
              console.log(
                `✅ ${config.username} registered with stake ${config.stakeAmount}`,
              );
            } else {
              console.error(
                `❌ Could not fetch ${config.username} after duplicate error`,
              );
            }
          } else {
            // Re-throw if it's not a duplicate key error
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

        // Log stakes for all AI users
        activeAIClients.forEach((client, _id) => {
          console.log(`📊 ${client.username} stake: ${client.stake.amount}`);
        });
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