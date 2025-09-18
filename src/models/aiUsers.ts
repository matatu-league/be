// @ts-nocheck
import { WebSocket } from 'ws';
import User from './User';
import Prize from './Prize';
import { clients } from '../websocket/state';
import { GameStake, PlayerData } from '../websocket/types';
import { registerClient } from '../websocket/wsUtil';
import { broadcastOnlineUsers } from '../websocket/handlers/broadcastOnlineUsers';

// Exactly 59 usernames with static avatar mapping (index + 1 = avatar number)
const AI_USERNAMES = [
  'MP', // Avatar 1
  'Ainebyona', // Avatar 2
  'King of Matatu', // Avatar 3
  'Kyomuhendo Ruhi', // Avatar 4
  'Dramani Nesh', // Avatar 5
  'Matatu Master', // Avatar 6
  'Vote Nakato', // Avatar 7
  'Sheilah', // Avatar 8
  'Wasswa', // Avatar 9
  'Road Warrior 256', // Avatar 10
  'Mama cathy', // Avatar 11
  'Sasha', // Avatar 12
  'Mariam Nambi', // Avatar 13
  'King of', // Avatar 14
  'Sheilah Nyaka', // Avatar 15
  'Streets of KLA', // Avatar 16
  'Harriet256', // Avatar 17
  'Kampala Racer', // Avatar 18
  'Ssekandi', // Avatar 19
  'Boda Boy', // Avatar 20
  'Namugga Charity', // Avatar 21
  'Matatu Madness', // Avatar 22
  'Ssemakula', // Avatar 23
  'Kampala King', // Avatar 24
  'Namazzi', // Avatar 25
  'Uganda Legend', // Avatar 26
  'Sserwada', // Avatar 27
  'Game Master', // Avatar 28
  'Aria Nam', // Avatar 29
  'Ella', // Avatar 30
  'Nakimuli Prosy', // Avatar 31
  'F9', // Avatar 32
  'Maya bae', // Avatar 33
  'Isabella', // Avatar 34
  'Ssemwogerere', // Avatar 35
  'Hannah', // Avatar 36
  'mukunja', // Avatar 37
  'Phoenix UG', // Avatar 38
  'Ssekitoleko', // Avatar 39
  'Nambi', // Avatar 40
  'M7 the President', // Avatar 41
  'Lightning Fast', // Avatar 42
  'Ssebuliba', // Avatar 43
  'Midnight Rider', // Avatar 44
  'Nabirye', // Avatar 45
  'Silver Bullet', // Avatar 46
  'vella wa mummy', // Avatar 47
  'Golden Eagle', // Avatar 48
  'Namuleme', // Avatar 49
  'dream gal', // Avatar 50
  'Maria desh', // Avatar 51
  'Night Hawk', // Avatar 52
  'Nantume', // Avatar 53
  'Fire Storm', // Avatar 54
  'Ssebulime', // Avatar 55
  'Ice Breaker', // Avatar 56
  'Namusoke', // Avatar 57
  'Wind Runner', // Avatar 58
  'Star Player', // Avatar 59
];

// Database-seeded AI user UIDs (these are the only AI users we work with)
const DB_SEEDED_AI_UIDS = [
  'ai_bot_nova_001',
  'ai_bot_cipher_002',
  'ai_bot_zenith_003',
  'ai_bot_quantum_004',
];

// Track AI users in games (these should not get reassigned)
const aiUsersInGame = new Set<string>();

// Track used username indices to avoid duplicates
let usedUsernameIndices = new Set<number>();

// Intervals for reassigning names/avatars and stakes
const REASSIGN_INTERVALS = {
  MIN: 30000, // 30 seconds minimum
  MAX: 120000, // 2 minutes maximum
};

// Stake reassignment intervals (separate from name/avatar reassignment)
const STAKE_REASSIGN_INTERVALS = {
  MIN: 45000, // 45 seconds minimum
  MAX: 180000, // 3 minutes maximum
};

// Stake probabilities configuration
const STAKE_PROBABILITIES = {
  25: 0.50,  // 50% chance
  50: 0.35,  // 35% chance
  100: 0.15, // 15% chance
};

// Get avatar number for a specific username (static mapping)
const getAvatarForUsername = (username: string): number => {
  const index = AI_USERNAMES.indexOf(username);
  return index !== -1 ? index + 1 : 1; // Default to avatar 1 if not found
};

// Get a random unused username and its corresponding avatar
const getRandomUnusedUsername = (): { username: string; avatar: number } | null => {
  // Filter out empty usernames and already used ones
  const availableIndices = AI_USERNAMES
    .map((name, index) => ({ name, index }))
    .filter(({ name, index }) => name && !usedUsernameIndices.has(index))
    .map(({ index }) => index);

  if (availableIndices.length === 0) {
    // If all usernames are used, reset and start over
    usedUsernameIndices.clear();
    return getRandomUnusedUsername();
  }

  const randomIndex = availableIndices[Math.floor(Math.random() * availableIndices.length)];
  usedUsernameIndices.add(randomIndex);
  
  return {
    username: AI_USERNAMES[randomIndex],
    avatar: randomIndex + 1, // Avatar number is index + 1
  };
};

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
      console.log(
        `📊 Fetched ${cachedPrizeLevels.length} prize levels from database`,
      );
      return cachedPrizeLevels;
    } else {
      console.log(
        '⚠️ No prize levels found in database, using fallback stakes',
      );
      // Fallback to basic stakes if no prize data exists
      cachedPrizeLevels = [
        { amount: 25, charge: 2, points: 5, name: 'Basic Stakes' },
        { amount: 50, charge: 5, points: 10, name: 'Standard Stakes' },
        { amount: 100, charge: 10, points: 20, name: 'Premium Stakes' },
      ];
      return cachedPrizeLevels;
    }
  } catch (error) {
    console.error('❌ Error fetching prize levels:', error);
    // Return fallback stakes on error
    return [
      { amount: 25, charge: 2, points: 5, name: 'Basic Stakes' },
      { amount: 50, charge: 5, points: 10, name: 'Standard Stakes' },
      { amount: 100, charge: 10, points: 20, name: 'Premium Stakes' },
    ];
  }
};

// Generate random stake based on probabilities (50% 25, 35% 50, 15% 100)
const getRandomStakeAmount = (): number => {
  const random = Math.random();
  
  if (random < STAKE_PROBABILITIES[25]) {
    return 25; // 50% chance
  } else if (random < STAKE_PROBABILITIES[25] + STAKE_PROBABILITIES[50]) {
    return 50; // 35% chance
  } else {
    return 100; // 15% chance
  }
};

// Get random stake for AI users with dynamic probability-based selection
const getRandomAIStake = async (): Promise<GameStake> => {
  const prizeLevels = await fetchPrizeLevels();
  const targetAmount = getRandomStakeAmount();

  if (prizeLevels.length === 0) {
    // Ultimate fallback based on target amount
    const fallbackStakes = {
      25: { amount: 25, charge: 2, points: 5 },
      50: { amount: 50, charge: 5, points: 10 },
      100: { amount: 100, charge: 10, points: 20 },
    };
    return fallbackStakes[targetAmount] || fallbackStakes[25];
  }

  // Find the matching stake level from database
  const matchingLevel = prizeLevels.find(level => level.amount === targetAmount);
  
  if (matchingLevel) {
    return {
      amount: matchingLevel.amount,
      charge: matchingLevel.charge,
      points: matchingLevel.points,
    };
  }

  // Fallback to first available level if exact match not found
  const fallbackLevel = prizeLevels[0];
  return {
    amount: fallbackLevel.amount,
    charge: fallbackLevel.charge,
    points: fallbackLevel.points,
  };
};

// Store active AI clients (only the 4 DB-seeded users as clients)
const activeAIClients = new Map<string, PlayerData>();

// Store name reassignment timers
const reassignmentTimers = new Map<string, NodeJS.Timeout>();

// Store stake reassignment timers
const stakeReassignmentTimers = new Map<string, NodeJS.Timeout>();

// Helper to register a DB-seeded AI user as a client
const registerAIClient = async (userData: any) => {
  // Only register if it's one of our 4 DB-seeded users
  if (!DB_SEEDED_AI_UIDS.includes(userData.uid)) {
    console.log(
      `⚠️ Attempted to register non-DB-seeded user ${userData.uid}, skipping`,
    );
    return null;
  }

  // Check if client already exists
  if (activeAIClients.has(userData.uid)) {
    console.log(
      `🔄 AI Client ${userData.uid} already exists, skipping registration`,
    );
    return activeAIClients.get(userData.uid);
  }

  const fakeWebSocket = {
    uid: userData.uid,
    send: () => {},
    close: () => {},
    on: () => {},
    removeListener: () => {},
    readyState: 1, // WebSocket.OPEN
  } as unknown as WebSocket & { uid: string };

  // Get random stake with probability-based selection
  const randomStake = await getRandomAIStake();

  // Get initial random username and avatar
  const randomData = getRandomUnusedUsername();
  
  const playerData: PlayerData = {
    uid: userData.uid,
    ws: fakeWebSocket,
    username: randomData?.username || userData.username,
    avatar: randomData?.avatar || userData.avatar,
    balance: userData.balance,
    stake: randomStake,
    lives: userData.lives,
    isAI: true,
  };

  activeAIClients.set(userData.uid, playerData);
  registerClient(playerData);

  // Start the name/avatar reassignment timer for this AI user
  startReassignmentTimer(userData.uid);
  
  // Start the stake reassignment timer for this AI user
  startStakeReassignmentTimer(userData.uid);

  console.log(`🎯 AI user ${userData.uid} registered with stake: ${randomStake.amount}`);

  return playerData;
};

// Start reassignment timer for an AI user
const startReassignmentTimer = (uid: string) => {
  // Clear existing timer if any
  if (reassignmentTimers.has(uid)) {
    clearTimeout(reassignmentTimers.get(uid)!);
  }

  const scheduleReassignment = () => {
    const interval = Math.random() * (REASSIGN_INTERVALS.MAX - REASSIGN_INTERVALS.MIN) + REASSIGN_INTERVALS.MIN;
    
    const timer = setTimeout(() => {
      reassignNameAndAvatar(uid);
      // Schedule next reassignment
      scheduleReassignment();
    }, interval);

    reassignmentTimers.set(uid, timer);
  };

  scheduleReassignment();
};

// Start stake reassignment timer for an AI user
const startStakeReassignmentTimer = (uid: string) => {
  // Clear existing timer if any
  if (stakeReassignmentTimers.has(uid)) {
    clearTimeout(stakeReassignmentTimers.get(uid)!);
  }

  const scheduleStakeReassignment = () => {
    const interval = Math.random() * (STAKE_REASSIGN_INTERVALS.MAX - STAKE_REASSIGN_INTERVALS.MIN) + STAKE_REASSIGN_INTERVALS.MIN;
    
    const timer = setTimeout(async () => {
      await reassignStake(uid);
      // Schedule next stake reassignment
      scheduleStakeReassignment();
    }, interval);

    stakeReassignmentTimers.set(uid, timer);
  };

  scheduleStakeReassignment();
};

// Reassign name and avatar for an AI user
const reassignNameAndAvatar = (uid: string) => {
  // Don't reassign if AI is in a game
  if (aiUsersInGame.has(uid)) {
    console.log(`⏸️ AI user ${uid} is in game, skipping name/avatar reassignment`);
    return;
  }

  const aiClient = activeAIClients.get(uid);
  if (!aiClient) {
    console.log(`❌ AI client ${uid} not found for reassignment`);
    return;
  }

  // Get the current username index to free it up
  const currentIndex = AI_USERNAMES.indexOf(aiClient.username);
  if (currentIndex !== -1) {
    usedUsernameIndices.delete(currentIndex);
  }

  // Get new random username and avatar
  const randomData = getRandomUnusedUsername();
  if (randomData) {
    aiClient.username = randomData.username;
    aiClient.avatar = randomData.avatar;

    // Update in the clients map as well
    const clientData = clients.get(uid);
    if (clientData) {
      clientData.username = randomData.username;
      clientData.avatar = randomData.avatar;
    }

    console.log(`🔄 Reassigned AI user ${uid}: ${randomData.username} (Avatar ${randomData.avatar})`);

    // Broadcast the update to all users
    broadcastOnlineUsers();
  }
};

// Reassign stake for an AI user
const reassignStake = async (uid: string) => {
  // Don't reassign if AI is in a game
  if (aiUsersInGame.has(uid)) {
    console.log(`⏸️ AI user ${uid} is in game, skipping stake reassignment`);
    return;
  }

  const aiClient = activeAIClients.get(uid);
  if (!aiClient) {
    console.log(`❌ AI client ${uid} not found for stake reassignment`);
    return;
  }

  // Get new random stake
  const newStake = await getRandomAIStake();
  const oldStakeAmount = aiClient.stake.amount;
  
  aiClient.stake = newStake;

  // Update in the clients map as well
  const clientData = clients.get(uid);
  if (clientData) {
    clientData.stake = newStake;
  }

  // console.log(`💰 Reassigned stake for AI user ${uid}: ${oldStakeAmount} → ${newStake.amount}`);

  // Broadcast the update to all users (if needed by your system)
  broadcastOnlineUsers();
};

// Mark AI user as in game (prevents reassignment)
export const markAIInGame = (uid: string) => {
  aiUsersInGame.add(uid);
  console.log(`🎮 AI user ${uid} marked as in game`);
};

// Mark AI user as out of game (allows reassignment)
export const markAIOutOfGame = (uid: string) => {
  aiUsersInGame.delete(uid);
  console.log(`🚶 AI user ${uid} marked as out of game`);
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

// Get current AI client count
export const getAIClientCount = (): number => {
  return activeAIClients.size;
};

// Get all AI clients
export const getAIClients = (): PlayerData[] => {
  return Array.from(activeAIClients.values());
};

// Get AI client by UID
export const getAIClient = (uid: string): PlayerData | undefined => {
  return activeAIClients.get(uid);
};

// Check if a UID is an active AI client
export const isActiveAIClient = (uid: string): boolean => {
  return activeAIClients.has(uid);
};

// Get stake distribution statistics (for debugging)
export const getStakeDistributionStats = (): { [key: number]: number } => {
  const stats: { [key: number]: number } = { 25: 0, 50: 0, 100: 0 };
  
  for (const client of activeAIClients.values()) {
    const amount = client.stake.amount;
    if (stats[amount] !== undefined) {
      stats[amount]++;
    }
  }
  
  return stats;
};

// Cleanup function to stop all reassignment timers
export const stopAllReassignmentTimers = () => {
  // Stop name/avatar timers
  for (const timer of reassignmentTimers.values()) {
    clearTimeout(timer);
  }
  reassignmentTimers.clear();
  
  // Stop stake timers
  for (const timer of stakeReassignmentTimers.values()) {
    clearTimeout(timer);
  }
  stakeReassignmentTimers.clear();
  
  console.log('⏹️ Stopped all AI reassignment timers (names/avatars and stakes)');
};

// Force reassign stake for specific AI user (for testing)
export const forceReassignStake = async (uid: string) => {
  await reassignStake(uid);
};

// Force reassign stakes for all AI users (for testing)
export const forceReassignAllStakes = async () => {
  for (const uid of activeAIClients.keys()) {
    if (!aiUsersInGame.has(uid)) {
      await reassignStake(uid);
    }
  }
  // console.log('🔄 Force reassigned stakes for all available AI users');
};

// Main function to create/register AI users as clients (ENHANCED)
export const createAIUsers = async () => {
  try {
    // Fetch prize levels first
    await fetchPrizeLevels();

    // Check if AI users already exist in database
    const existingAIUsers = await User.find({
      isAI: true,
      uid: { $in: DB_SEEDED_AI_UIDS },
    });

    if (existingAIUsers.length > 0) {
      console.log(
        `⚠️ ${existingAIUsers.length} DB-seeded AI users found in database. Registering them as dynamic clients...`,
      );

      // Register existing database users as clients with random names and stakes
      for (const user of existingAIUsers) {
        await registerAIClient(user);
      }

      // Broadcast the AI clients once after registration
      setTimeout(async () => {
        try {
          broadcastOnlineUsers();
          console.log('📡 Broadcasted AI clients to all users');
          
          // Log initial stake distribution
          const stakeStats = getStakeDistributionStats();
          console.log('📊 Initial stake distribution:', stakeStats);
        } catch (error) {
          console.error('❌ Error broadcasting AI clients:', error);
        }
      }, 100);

      console.log('✅ AI client system started with dynamic name and stake reassignment');
      return existingAIUsers;
    }

    // Create the 4 original AI users in database (one-time setup)
    const aiUsers = [
      {
        uid: 'ai_bot_nova_001',
        accountId: 91001,
        username: 'AI Bot Nova',
        email: 'ai1@email.com',
        avatar: 1,
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
      {
        uid: 'ai_bot_cipher_002',
        accountId: 91002,
        username: 'AI Bot Cipher',
        email: 'ai2@email.com',
        avatar: 2,
        phoneNumber: '+1234567893',
        balance: 1000,
        lives: 4,
        isAI: true,
      },
      {
        uid: 'ai_bot_zenith_003',
        accountId: 91003,
        username: 'AI Bot Zenith',
        email: 'ai3@email.com',
        avatar: 3,
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
      {
        uid: 'ai_bot_quantum_004',
        accountId: 91004,
        username: 'AI Bot Quantum',
        email: 'ai4@email.com',
        avatar: 4,
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
    ];

    // Save to database (one-time setup)
    const createdUsers = await User.insertMany(aiUsers);
    console.log(
      `✅ Successfully created ${createdUsers.length} AI users in database`,
    );

    // Register them as dynamic clients
    for (const user of createdUsers) {
      await registerAIClient(user);
    }

    // Broadcast the AI clients once after registration
    setTimeout(async () => {
      try {
        await broadcastOnlineUsers();
        console.log('📡 Broadcasted new AI clients to all users');
        
        // Log initial stake distribution
        const stakeStats = getStakeDistributionStats();
        console.log('📊 Initial stake distribution:', stakeStats);
      } catch (error) {
        console.error('❌ Error broadcasting AI clients:', error);
      }
    }, 100);

    console.log('✅ AI client system started with dynamic name and stake reassignment');
    return createdUsers;
  } catch (error) {
    console.error('❌ Error creating/registering AI users:', error);
    throw error;
  }
};