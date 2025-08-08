import { WebSocket } from 'ws';
import User from './User';
import { clients } from '../websocket/state';
import { GameStake, PlayerData } from '../websocket/types';
import { registerClient } from '../websocket/wsUtil';
import { broadcastOnlineUsers } from '../websocket/handlers/broadcastOnlineUsers';
// import { PlayerData, GameStake } from '../types';
// import { registerClient } from '../websocket/wsUtil';
// import { broadcastOnlineUsers } from '../websocket/broadcast';
// import { clients } from '../state';

// Keep your original usernames and add more variations
const AI_USERNAMES = [
  'Babirye256', 'Ainebyona', 'Kyomuhendo kims', 'Dramani',
  'Babirye', 'Nakato', 'Wasswa', 'Kato', 'Nalongo', 'Salongo',
  'Namukasa', 'Ssekandi', 'Namugga', 'Ssemakula', 'Namazzi', 'Sserwada',
  'Namubiru', 'Ssebunya', 'Nakimuli', 'Ssemwogerere', 'Nambi', 'Ssekitoleko',
  'Nansubuga', 'Ssebuliba', 'Nabirye', 'Ssebugwawo', 'Namuleme', 'Ssekamwa',
  'Nantume', 'Ssebulime', 'Namusoke', 'Ssekabira', 'Namuyanja', 'Ssebowa',
  'Ainebyona Jr', 'Kyomuhendo', 'Tusiime', 'Asiimwe', 'Tumwebaze', 'Tugume',
  'Byamugisha', 'Kanyesigye', 'Muhwezi', 'Tumukunde', 'Byaruhanga', 'Karungi'
];

// Database-seeded AI user UIDs (these are the only AI users we work with)
const DB_SEEDED_AI_UIDS = [
  'ai_bot_nova_001',
  'ai_bot_cipher_002',
  'ai_bot_zenith_003',
  'ai_bot_quantum_004'
];

// Generate random stake with 75% chance for 25 and 25% chance for 50
const getRandomStake = (): GameStake => {
  const amount = Math.random() < 0.75 ? 25 : 50; // 75% chance for 25, 25% chance for 50
  return {
    amount,
    charge: Math.floor(amount * 0.1), // 10% charge
    points: Math.floor(amount / 5), // 5 points per 25 coins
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
    .filter(client => client.uid !== excludeUid)
    .map(client => client.username);
  
  const availableNames = AI_USERNAMES.filter(name => !usedNames.includes(name));
  
  if (availableNames.length === 0) {
    // If all names are taken, add a random number suffix
    const baseName = AI_USERNAMES[Math.floor(Math.random() * AI_USERNAMES.length)];
    return `${baseName}${Math.floor(Math.random() * 999) + 1}`;
  }
  
  return availableNames[Math.floor(Math.random() * availableNames.length)];
};

// Generate random interval between min and max
const getRandomInterval = (): number => {
  return Math.floor(Math.random() * (MAX_INTERVAL - MIN_INTERVAL + 1)) + MIN_INTERVAL;
};

// Helper to register a DB-seeded AI user as a client
const registerAIClient = (userData: any) => {
  // Only register if it's one of our 4 DB-seeded users
  if (!DB_SEEDED_AI_UIDS.includes(userData.uid)) {
    console.log(`⚠️ Attempted to register non-DB-seeded user ${userData.uid}, skipping`);
    return null;
  }

  // Check if client already exists
  if (activeAIClients.has(userData.uid)) {
    console.log(`🔄 AI Client ${userData.uid} already exists, skipping registration`);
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

  const playerData: PlayerData = {
    uid: userData.uid,
    ws: fakeWebSocket,
    username: userData.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: getRandomStake(),
    lives: userData.lives,
    isAI: true,
  };

  activeAIClients.set(userData.uid, playerData);
  registerClient(playerData);
  
  console.log(`🤖 AI Client registered: ${userData.username} (UID: ${userData.uid}, Stake: ${playerData.stake.amount})`);
  
  // Broadcast updated online users list after registration
  setTimeout(async () => {
    try {
      await broadcastOnlineUsers();
      console.log(`📡 Broadcasted new AI client registration: ${userData.username}`);
    } catch (error) {
      console.error('❌ Error broadcasting AI client registration:', error);
    }
  }, 100); // Small delay to ensure registration is complete
  
  return playerData;
};

// Update existing AI client's stake only
const updateAIClientStake = async (uid: string) => {
  const client = activeAIClients.get(uid);
  if (!client) return;
  
  const oldStake = client.stake.amount;
  client.stake = getRandomStake();
  
  // Update the client data in the global clients map
  clients.set(uid, client);
  
  console.log(`🎰 AI User ${client.username} (${uid}) changed stake: ${oldStake} → ${client.stake.amount}`);
  
  // Broadcast updated online users list to all clients
  try {
    await broadcastOnlineUsers();
    console.log(`📡 Broadcasted stake update for ${client.username}`);
  } catch (error) {
    console.error('❌ Error broadcasting stake update:', error);
  }
};

// Update existing AI client's username dynamically
const updateAIClientUsername = async (uid: string) => {
  const client = activeAIClients.get(uid);
  if (!client) return;
  
  const oldUsername = client.username;
  client.username = getRandomUsername(uid);
  
  // Update the client data in the global clients map
  clients.set(uid, client);
  
  console.log(`🔄 AI User ${oldUsername} (${uid}) changed username to: ${client.username}`);
  
  // Broadcast updated online users list to all clients
  try {
    await broadcastOnlineUsers();
    console.log(`📡 Broadcasted username update for ${client.username}`);
  } catch (error) {
    console.error('❌ Error broadcasting username update:', error);
  }
};

// Schedule random updates for a specific AI client
const scheduleRandomUpdatesForClient = (uid: string) => {
  const scheduleNext = () => {
    if (!isSystemRunning || !activeAIClients.has(uid)) return;
    
    const interval = getRandomInterval();
    const timeoutId = setTimeout(async () => {
      if (activeAIClients.has(uid)) {
        // 60% chance to change stake, 40% chance to change username
        if (Math.random() < 0.6) {
          await updateAIClientStake(uid);
        } else {
          await updateAIClientUsername(uid);
        }
        
        // Schedule next update
        scheduleNext();
      }
    }, interval);
    
    updateTimeouts.set(uid, timeoutId);
    console.log(`⏰ Next update for AI user ${uid} scheduled in ${Math.round(interval / 1000)} seconds`);
  };
  
  scheduleNext();
};

// Start the AI user system
export const startAIUserSystem = async () => {
  if (isSystemRunning) {
    console.log('⚠️ AI User System is already running');
    return;
  }
  
  isSystemRunning = true;
  console.log('🚀 AI User Registration System started');
  console.log(`📊 Managing ${activeAIClients.size} AI clients with dynamic usernames and stakes`);
  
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
  
  console.log('🛑 AI User Registration System stopped (clients remain registered)');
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

// Manually trigger username update for a random AI client
export const triggerUsernameUpdate = async () => {
  const uids = Array.from(activeAIClients.keys());
  if (uids.length === 0) {
    console.log('⚠️ No AI clients available for username update');
    return;
  }
  
  const randomUid = uids[Math.floor(Math.random() * uids.length)];
  console.log('🎯 Manual username update triggered');
  await updateAIClientUsername(randomUid);
};

// Manually trigger username update for all AI clients
export const triggerUsernameUpdateForAllAI = async () => {
  console.log('🎯 Manual username update triggered for all AI clients');
  
  // Update all AI clients
  for (const [uid] of activeAIClients) {
    await updateAIClientUsername(uid);
  }
  
  console.log('✅ All AI client usernames updated and broadcasted');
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
    // Check if AI users already exist in database
    const existingAIUsers = await User.find({ 
      isAI: true, 
      uid: { $in: DB_SEEDED_AI_UIDS } 
    });

    if (existingAIUsers.length > 0) {
      console.log(`⚠️ ${existingAIUsers.length} DB-seeded AI users found in database. Registering them as clients...`);
      
      // Register existing database users as clients
      existingAIUsers.forEach(user => {
        registerAIClient(user);
      });
      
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
        username: 'Babirye256',
        email: 'ai1@email.com',
        avatar: 47,
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
      {
        uid: 'ai_bot_cipher_002',
        accountId: 91002,
        username: 'Ainebyona',
        email: 'ai2@email.com',
        avatar: 48,
        phoneNumber: '+1234567893',
        balance: 1000,
        lives: 4,
        isAI: true,
      },
      {
        uid: 'ai_bot_zenith_003',
        accountId: 91003,
        username: 'Kyomuhendo kims',
        email: 'ai3@email.com',
        avatar: 49,
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      },
      {
        uid: 'ai_bot_quantum_004',
        accountId: 91004,
        username: 'Dramani',
        email: 'ai4@email.com',
        avatar: 50,
        phoneNumber: '+1234567893',
        balance: 1000,
        isAI: true,
      }
    ];

    // Save to database (one-time setup)
    const createdUsers = await User.insertMany(aiUsers);
    console.log(`✅ Successfully created ${createdUsers.length} AI users in database`);

    // Register them as clients
    createdUsers.forEach(user => {
      registerAIClient(user);
    });

    // Start the AI client management system
    console.log('🚀 Starting AI client management system...');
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