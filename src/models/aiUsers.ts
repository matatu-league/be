// @ts-nocheck
import { WebSocket } from 'ws';
import User, { DEFAULT_THEMES } from './User';
import Prize from './Prize';
import { clients } from '../websocket/state';
import { GameStake, PlayerData } from '../websocket/types';
import { registerClient } from '../websocket/wsUtil';
import { broadcastOnlineUsers } from '../websocket/handlers/broadcastOnlineUsers';

// Single AI user UID
const AI_USER_UID = 'ai_bot_nova_001';

// Track if AI user is in game
let aiUserInGame = false;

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
      ];
      return cachedPrizeLevels;
    }
  } catch (error) {
    console.error('❌ Error fetching prize levels:', error);
    // Return fallback stakes on error
    return [{ amount: 0, charge: 0, points: 0, name: 'Free Stakes' }];
  }
};

// Get fixed 0 stake for Nova
const getFixedNovaStake = async (): Promise<GameStake> => {
  const prizeLevels = await fetchPrizeLevels();

  // Find the 0 stake level from database
  const level0 = prizeLevels.find((level) => level.amount === 0);

  if (level0) {
    return {
      amount: level0.amount,
      charge: level0.charge,
      points: level0.points,
    };
  }

  // Fallback to fixed 0 stake if not found in database
  return {
    amount: 0,
    charge: 0,
    points: 0,
  };
};

// Store active Nova client
let activeNovaClient: PlayerData | null = null;

// Helper to register Nova as a client
const registerNovaClient = async (userData: any) => {
  // Only register if it's our single AI user
  if (userData.uid !== AI_USER_UID) {
    return null;
  }

  // Check if client already exists
  if (activeNovaClient) {
    return activeNovaClient;
  }

  const fakeWebSocket = {
    uid: userData.uid,
    send: () => {},
    close: () => {},
    on: () => {},
    removeListener: () => {},
    readyState: 1, // WebSocket.OPEN
  } as unknown as WebSocket & { uid: string };

  // Get fixed 0 stake
  const fixedStake = await getFixedNovaStake();

  const playerData: PlayerData = {
    uid: userData.uid,
    ws: fakeWebSocket,
    username: userData.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: fixedStake,
    isAI: true,
  };

  activeNovaClient = playerData;
  registerClient(playerData);

  return playerData;
};

// Mark Nova as in game
export const markAIInGame = (uid: string) => {
  if (uid === AI_USER_UID) {
    aiUserInGame = true;
    console.log(`🎮 Nova ${uid} marked as in game`);
  }
};

// Mark Nova as out of game
export const markAIOutOfGame = (uid: string) => {
  if (uid === AI_USER_UID) {
    aiUserInGame = false;
    console.log(`🚶 Nova ${uid} marked as out of game`);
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

// Get Nova client
export const getAIClient = (): PlayerData | null => {
  return activeNovaClient;
};

// Check if a UID is the active Nova client
export const isActiveAIClient = (uid: string): boolean => {
  return uid === AI_USER_UID && activeNovaClient !== null;
};

// Check if Nova is in game
export const isAIInGame = (): boolean => {
  return aiUserInGame;
};

// Main function to create/register Nova as client
export const createAIUsers = async () => {
  try {
    // Fetch prize levels first
    await fetchPrizeLevels();

    await User.updateMany(
      {
        $or: [
          { themes: { $exists: false } }, // themes field doesn’t exist
          { themes: { $size: 0 } }, // themes exists but is an empty array
        ],
      },
      { $set: { themes: DEFAULT_THEMES } },
    );

    // Check if Nova already exists in database
    const existingNovaUser = await User.findOne({
      isAI: true,
      uid: AI_USER_UID,
    });

    if (existingNovaUser) {
      console.log(`⚠️ Nova found in database. Registering as client...`);

      // Register existing database user as client with fixed 0 stake
      await registerNovaClient(existingNovaUser);

      // Broadcast Nova client once after registration
      setTimeout(async () => {
        try {
          broadcastOnlineUsers();
          console.log('📡 Broadcasted Nova client to all users');
          console.log(`📊 Nova stake: ${activeNovaClient?.stake.amount || 0}`);
        } catch (error) {
          console.error('❌ Error broadcasting Nova client:', error);
        }
      }, 100);

      console.log('✅ Nova client system started with fixed stake 0');
      return [existingNovaUser];
    }

    // Create Nova in database (one-time setup)
    const novaUser = {
      uid: AI_USER_UID,
      accountId: 91001,
      username: 'Nova',
      email: 'nova@email.com',
      avatar: 1,
      phoneNumber: '+1234567893',
      balance: 1000,
      isAI: true,
    };

    // Save to database (one-time setup)
    const createdUser = await User.create(novaUser);
    console.log(`✅ Successfully created Nova in database`);

    // Register as client
    await registerNovaClient(createdUser);

    // Broadcast Nova client once after registration
    setTimeout(async () => {
      try {
        await broadcastOnlineUsers();
        console.log(`📊 Nova stake: ${activeNovaClient?.stake.amount || 0}`);
      } catch (error) {
        console.error('❌ Error broadcasting Nova client:', error);
      }
    }, 100);

    console.log('✅ Nova client system started with fixed stake 0');
    return [createdUser];
  } catch (error) {
    console.error('❌ Error creating/registering Nova:', error);
    throw error;
  }
};
