import { WebSocket } from 'ws';
import User from './User';
import Prize from './Prize'; // Import Prize model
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
  'Liz Vybz', // Avatar 12
  'mariam Nambi', // Avatar 13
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
  '', // Avatar 37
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

// Get avatar number for a specific username (static mapping)
const getAvatarForUsername = (username: string): number => {
  const index = AI_USERNAMES.indexOf(username);
  return index !== -1 ? index + 1 : 1; // Default to avatar 1 if not found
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
        '⚠️ No prize levels found in database, using fallback stakes (max 100 for AI)',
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
    ];
  }
};

// Generate random stake from available prize levels
const getRandomStake = async (): Promise<GameStake> => {
  const prizeLevels = await fetchPrizeLevels();

  if (prizeLevels.length === 0) {
    // Ultimate fallback
    return {
      amount: 25,
      charge: 2,
      points: 5,
    };
  }

  // Filter levels suitable for AI users (capped at 100)
  const suitableLevels = prizeLevels.filter(
    (level) => level.amount >= 10 && level.amount <= 100, // AI users limited to max 100 stake
  );

  const levelsToUse =
    suitableLevels.length > 0 ? suitableLevels : prizeLevels.slice(0, 5); // First 5 levels as fallback

  // Weighted selection: favor lower stakes for AI users
  const weights = levelsToUse.map((_, index) =>
    Math.max(1, levelsToUse.length - index),
  );
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);

  let random = Math.random() * totalWeight;
  let selectedLevel = levelsToUse[0]; // fallback

  for (let i = 0; i < levelsToUse.length; i++) {
    random -= weights[i];
    if (random <= 0) {
      selectedLevel = levelsToUse[i];
      break;
    }
  }

  return {
    amount: selectedLevel.amount,
    charge: selectedLevel.charge,
    points: selectedLevel.points,
  };
};

// Get a specific stake level by amount (for targeted updates)
const getStakeLevelByAmount = async (
  amount: number,
): Promise<GameStake | null> => {
  const prizeLevels = await fetchPrizeLevels();
  const level = prizeLevels.find((l) => l.amount === amount);

  if (!level) return null;

  return {
    amount: level.amount,
    charge: level.charge,
    points: level.points,
  };
};

// Get random stake from a specific tier (with 100 max cap for AI)
const getRandomStakeFromTier = async (
  tier: 'beginner' | 'intermediate' = 'beginner',
): Promise<GameStake> => {
  const prizeLevels = await fetchPrizeLevels();

  let tierLevels: any[] = [];

  switch (tier) {
    case 'beginner':
      tierLevels = prizeLevels.filter(
        (level) => level.amount >= 10 && level.amount <= 50,
      );
      break;
    case 'intermediate':
      tierLevels = prizeLevels.filter(
        (level) => level.amount > 50 && level.amount <= 100,
      ); // Capped at 100
      break;
  }

  if (tierLevels.length === 0) {
    // Fallback to any available level under 100
    const fallbackLevels = prizeLevels.filter((level) => level.amount <= 100);
    if (fallbackLevels.length > 0) {
      const randomLevel =
        fallbackLevels[Math.floor(Math.random() * fallbackLevels.length)];
      return {
        amount: randomLevel.amount,
        charge: randomLevel.charge,
        points: randomLevel.points,
      };
    }
    // Ultimate fallback
    return await getRandomStake();
  }

  const randomLevel = tierLevels[Math.floor(Math.random() * tierLevels.length)];

  return {
    amount: randomLevel.amount,
    charge: randomLevel.charge,
    points: randomLevel.points,
  };
};

// Registration interval range (0.5 to 2 minutes in milliseconds)
const MIN_INTERVAL = 30 * 1000; // 30 seconds
const MAX_INTERVAL = 120 * 1000; // 2 minutes

// Store active AI clients (only the 4 DB-seeded users as clients)
const activeAIClients = new Map<string, PlayerData>();
const updateTimeouts = new Map<string, NodeJS.Timeout>();
let isSystemRunning = false;

// Generate random username from pool (ensuring uniqueness among active clients)
const getRandomUsername = (excludeUid?: string): string => {
  const usedNames = Array.from(activeAIClients.values())
    .filter((client) => client.uid !== excludeUid)
    .map((client) => client.username);

  const availableNames = AI_USERNAMES.filter(
    (name) => !usedNames.includes(name),
  );

  if (availableNames.length === 0) {
    // If all names are taken, add a random number suffix
    const baseName =
      AI_USERNAMES[Math.floor(Math.random() * AI_USERNAMES.length)];
    return `${baseName}${Math.floor(Math.random() * 999) + 1}`;
  }

  return availableNames[Math.floor(Math.random() * availableNames.length)];
};

// Generate random interval between min and max
const getRandomInterval = (): number => {
  return (
    Math.floor(Math.random() * (MAX_INTERVAL - MIN_INTERVAL + 1)) + MIN_INTERVAL
  );
};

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

  // Get dynamic stake from prize levels
  const dynamicStake = await getRandomStake();

  const playerData: PlayerData = {
    uid: userData.uid,
    ws: fakeWebSocket,
    username: userData.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: dynamicStake,
    lives: userData.lives,
    isAI: true,
  };

  activeAIClients.set(userData.uid, playerData);
  registerClient(playerData);

  console.log(
    `🤖 AI Client registered: ${userData.username} (UID: ${userData.uid}, Avatar: ${userData.avatar}, Stake: ${playerData.stake.amount}, Charge: ${playerData.stake.charge}, Points: ${playerData.stake.points})`,
  );

  // Broadcast updated online users list after registration
  setTimeout(async () => {
    try {
      await broadcastOnlineUsers();
      console.log(
        `📡 Broadcasted new AI client registration: ${userData.username}`,
      );
    } catch (error) {
      console.error('❌ Error broadcasting AI client registration:', error);
    }
  }, 100); // Small delay to ensure registration is complete

  return playerData;
};

// Update existing AI client's stake only (now using dynamic data)
const updateAIClientStake = async (uid: string) => {
  const client = activeAIClients.get(uid);
  if (!client) return;

  const oldStake = client.stake.amount;
  const oldCharge = client.stake.charge;
  const oldPoints = client.stake.points;

  // Get new dynamic stake
  client.stake = await getRandomStake();

  // Update the client data in the global clients map
  clients.set(uid, client);

  console.log(
    `🎰 AI User ${client.username} (${uid}) changed stake: ${oldStake}→${client.stake.amount} (charge: ${oldCharge}→${client.stake.charge}, points: ${oldPoints}→${client.stake.points})`,
  );

  // Broadcast updated online users list to all clients
  try {
    await broadcastOnlineUsers();
    console.log(`📡 Broadcasted stake update for ${client.username}`);
  } catch (error) {
    console.error('❌ Error broadcasting stake update:', error);
  }
};

// Update AI client with specific stake amount (max 100 for AI)
const updateAIClientSpecificStake = async (uid: string, amount: number) => {
  const client = activeAIClients.get(uid);
  if (!client) return;

  // Enforce 100 max limit for AI users
  if (amount > 100) {
    console.log(`⚠️ Amount ${amount} exceeds AI limit (100), capping at 100`);
    amount = 100;
  }

  const specificStake = await getStakeLevelByAmount(amount);
  if (!specificStake) {
    console.log(
      `⚠️ No stake level found for amount ${amount}, using random stake`,
    );
    await updateAIClientStake(uid);
    return;
  }

  const oldStake = client.stake.amount;
  client.stake = specificStake;

  // Update the client data in the global clients map
  clients.set(uid, client);

  console.log(
    `🎯 AI User ${client.username} (${uid}) set to specific stake: ${oldStake}→${client.stake.amount}`,
  );

  // Broadcast updated online users list to all clients
  try {
    await broadcastOnlineUsers();
    console.log(`📡 Broadcasted specific stake update for ${client.username}`);
  } catch (error) {
    console.error('❌ Error broadcasting specific stake update:', error);
  }
};

// Update existing AI client's username and avatar dynamically
const updateAIClientUsername = async (uid: string) => {
  const client = activeAIClients.get(uid);
  if (!client) return;

  const oldUsername = client.username;
  const oldAvatar = client.avatar;

  // Get new username and its corresponding avatar
  client.username = getRandomUsername(uid);
  client.avatar = getAvatarForUsername(client.username);

  // Update the client data in the global clients map
  clients.set(uid, client);

  console.log(
    `🔄 AI User ${oldUsername} (${uid}) changed identity: ${oldUsername}→${client.username}, Avatar: ${oldAvatar}→${client.avatar}`,
  );

  // Broadcast updated online users list to all clients
  try {
    await broadcastOnlineUsers();
    console.log(`📡 Broadcasted identity update for ${client.username}`);
  } catch (error) {
    console.error('❌ Error broadcasting identity update:', error);
  }
};

// Schedule random updates for a specific AI client
const scheduleRandomUpdatesForClient = (uid: string) => {
  const scheduleNext = () => {
    if (!isSystemRunning || !activeAIClients.has(uid)) return;

    const interval = getRandomInterval();
    const timeoutId = setTimeout(async () => {
      if (activeAIClients.has(uid)) {
        // 70% chance to change stake, 30% chance to change username+avatar
        if (Math.random() < 0.7) {
          await updateAIClientStake(uid);
        } else {
          await updateAIClientUsername(uid);
        }

        // Schedule next update
        scheduleNext();
      }
    }, interval);

    updateTimeouts.set(uid, timeoutId);
    console.log(
      `⏰ Next update for AI user ${uid} scheduled in ${Math.round(
        interval / 1000,
      )} seconds`,
    );
  };

  scheduleNext();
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

// Start the AI user system
export const startAIUserSystem = async () => {
  if (isSystemRunning) {
    console.log('⚠️ AI User System is already running');
    return;
  }

  // Refresh prize levels on startup
  await fetchPrizeLevels();

  isSystemRunning = true;
  console.log(
    '🚀 AI User Registration System started with dynamic prize levels',
  );
  console.log(
    `📊 Managing ${activeAIClients.size} AI clients with dynamic usernames, static avatars (1-59), and stakes`,
  );

  // Start random updates for all active AI clients
  activeAIClients.forEach((client, uid) => {
    scheduleRandomUpdatesForClient(uid);
  });
};

// Stop the AI user system (but keep clients registered)
export const stopAIUserSystem = () => {
  if (!isSystemRunning) {
    console.log('⚠️ AI User System is not running');
    return;
  }

  isSystemRunning = false;

  // Clear all timeouts
  updateTimeouts.forEach((timeout) => {
    clearTimeout(timeout);
  });
  updateTimeouts.clear();

  console.log(
    '🛑 AI User Registration System stopped (clients remain registered)',
  );
};

// Manually trigger stake update for all AI clients
export const triggerStakeUpdateForAllAI = async () => {
  console.log('🎯 Manual stake update triggered for all AI clients');

  // Update all AI clients
  for (const [uid] of activeAIClients) {
    await updateAIClientStake(uid);
  }

  console.log('✅ All AI client stakes updated and broadcasted');
};

// Manually trigger specific stake amount for random AI client
export const triggerSpecificStakeUpdate = async (amount: number) => {
  const uids = Array.from(activeAIClients.keys());
  if (uids.length === 0) {
    console.log('⚠️ No AI clients available for specific stake update');
    return;
  }

  const randomUid = uids[Math.floor(Math.random() * uids.length)];
  console.log(`🎯 Manual specific stake update (${amount}) triggered`);
  await updateAIClientSpecificStake(randomUid, amount);
};

// Update AI clients to use stakes from specific tier (capped at 100)
export const updateAIClientsToTier = async (
  tier: 'beginner' | 'intermediate',
) => {
  console.log(`🎯 Updating all AI clients to ${tier} tier stakes (max 100)`);

  for (const [uid, client] of activeAIClients) {
    const oldStake = client.stake.amount;
    client.stake = await getRandomStakeFromTier(tier);
    clients.set(uid, client);

    console.log(
      `🔄 ${client.username}: ${oldStake}→${client.stake.amount} (${tier} tier)`,
    );
  }

  // Broadcast updates
  try {
    await broadcastOnlineUsers();
    console.log(`📡 Broadcasted ${tier} tier updates for all AI clients`);
  } catch (error) {
    console.error('❌ Error broadcasting tier updates:', error);
  }
};

// Manually trigger username and avatar update for a random AI client
export const triggerUsernameUpdate = async () => {
  const uids = Array.from(activeAIClients.keys());
  if (uids.length === 0) {
    console.log('⚠️ No AI clients available for username update');
    return;
  }

  const randomUid = uids[Math.floor(Math.random() * uids.length)];
  console.log('🎯 Manual username and avatar update triggered');
  await updateAIClientUsername(randomUid);
};

// Manually trigger username and avatar update for all AI clients
export const triggerUsernameUpdateForAllAI = async () => {
  console.log(
    '🎯 Manual username and avatar update triggered for all AI clients',
  );

  // Update all AI clients
  for (const [uid] of activeAIClients) {
    await updateAIClientUsername(uid);
  }

  console.log('✅ All AI client usernames and avatars updated and broadcasted');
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

// Main function to create/register AI users as clients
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
        `⚠️ ${existingAIUsers.length} DB-seeded AI users found in database. Registering them as clients with dynamic stakes and avatars...`,
      );

      // Register existing database users as clients
      for (const user of existingAIUsers) {
        await registerAIClient(user);
      }

      // Start the dynamic system
      console.log('🚀 Starting AI client management system...');
      await startAIUserSystem();

      return existingAIUsers;
    }

    // Create the 4 original AI users in database (one-time setup)
    const aiUsers = [
      {
        uid: 'ai_bot_nova_001',
        accountId: 91001,
        username: 'Smiling Danger',
        email: 'ai1@email.com',
        avatar: getAvatarForUsername('Babirye256'), // Avatar 1
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
      {
        uid: 'ai_bot_cipher_002',
        accountId: 91002,
        username: 'Ainebyona',
        email: 'ai2@email.com',
        avatar: getAvatarForUsername('Ainebyona'), // Avatar 2
        phoneNumber: '+1234567893',
        balance: 1000,
        lives: 4,
        isAI: true,
      },
      {
        uid: 'ai_bot_zenith_003',
        accountId: 91003,
        username: 'KingOfMatatu',
        email: 'ai3@email.com',
        avatar: getAvatarForUsername('KingOfMatatu'), // Avatar 3
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
      {
        uid: 'ai_bot_quantum_004',
        accountId: 91004,
        username: 'Lost winner',
        email: 'ai4@email.com',
        avatar: getAvatarForUsername('Kyomuhendo'), // Avatar 4
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
    ];

    // Save to database (one-time setup)
    const createdUsers = await User.insertMany(aiUsers);
    console.log(
      `✅ Successfully created ${createdUsers.length} AI users in database with static avatar mapping`,
    );

    // Register them as clients with dynamic stakes
    for (const user of createdUsers) {
      await registerAIClient(user);
    }

    // Start the AI client management system
    console.log(
      '🚀 Starting AI client management system with dynamic stakes and static avatar mapping...',
    );
    await startAIUserSystem();

    return createdUsers;
  } catch (error) {
    console.error('❌ Error creating/registering AI users:', error);
    throw error;
  }
};

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('🛑 Shutting down AI User System...');
  stopAIUserSystem();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('🛑 Shutting down AI User System...');
  stopAIUserSystem();
  process.exit(0);
});
