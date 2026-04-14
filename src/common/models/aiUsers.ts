// @ts-nocheck
import { Model } from 'mongoose';
import { DEFAULT_THEMES } from '../models/User';

// ----------------------------------------------------------------------
// AI CONFIGURATION
// ----------------------------------------------------------------------

// AI user configurations
const AI_USERS_CONFIG = [
  {
    accountId: 1,
    username: 'Nova',
    email: 'nova@email.com',
    avatar: 1,
    phoneNumber: '0770000000',
    balance: 1000,
    stakeAmount: 0, // 0 indicates a Trial/Free User
  },
 {
    accountId: 2, // ✅ FIXED: Changed from 1 to 2 to prevent DB conflict with Nova
    username: 'Cipher',
    email: 'cipher@email.com',
    avatar: 1,
    phoneNumber: '0770000001',
    balance: 1000,
    stakeAmount: 500, 
  }
];

const aiUsersInGame = new Set<string>();
const activeAIClients = new Map<string, any>();
let cachedPrizeLevels: any[] = [];
let lastPrizeFetch = 0;
const PRIZE_CACHE_DURATION = 5 * 60 * 1000;

// ----------------------------------------------------------------------
// PRIZE CACHE HELPERS
// ----------------------------------------------------------------------

const fetchPrizeLevels = async (PrizeModel: Model<any>): Promise<any[]> => {
  const now = Date.now();
  if (cachedPrizeLevels.length > 0 && now - lastPrizeFetch < PRIZE_CACHE_DURATION) {
    return cachedPrizeLevels;
  }

  try {
    const prizeData = await PrizeModel.findOne();
    if (prizeData && prizeData.levels && prizeData.levels.length > 0) {
      cachedPrizeLevels = prizeData.levels;
      lastPrizeFetch = now;
      return cachedPrizeLevels;
    } else {
      cachedPrizeLevels = [
        { amount: 0, charge: 0, points: 0, name: 'Free Stakes' },
      ];
      return cachedPrizeLevels;
    }
  } catch (error) {
    console.error('❌ Error fetching prize levels:', error);
    return [{ amount: 0, charge: 0, points: 0, name: 'Free Stakes' }];
  }
};

const getAIStake = async (stakeAmount: number, PrizeModel: Model<any>) => {
  const prizeLevels = await fetchPrizeLevels(PrizeModel);
  const level = prizeLevels.find((l) => l.amount === stakeAmount);
  return level ? { amount: level.amount, charge: level.charge, points: level.points } : { amount: stakeAmount, charge: 0, points: 0 };
};

// ----------------------------------------------------------------------
// TRIAL BATTLE HELPER
// ----------------------------------------------------------------------

/**
 * Ensures a 'Trial Battle' tournament exists for the AI user.
 */
const ensureTrialBattle = async (
  userId: string, 
  TournamentModel: Model<any>
) => {
  if (!TournamentModel || typeof TournamentModel.findOne !== 'function') {
    console.error('❌ TournamentModel is missing or invalid in ensureTrialBattle');
    return null;
  }

  try {
    let battle = await TournamentModel.findOne({
      userId: userId,
      status: { $in: ['active', 'upcoming'] }
    });

    if (!battle) {
      battle = await TournamentModel.create({
        userId: userId,
        type: 'public',
        amount: 0,       
        matchFormat: 3,  
      });
    }

    return battle;
  } catch (error) {
    console.error('❌ Failed to ensure Trial Battle for AI:', error);
    return null;
  }
};

// ----------------------------------------------------------------------
// AI INITIALIZATION & REGISTRATION
// ----------------------------------------------------------------------

const registerAIClient = async (
  userData: any, 
  stakeAmount: number, 
  PrizeModel: Model<any>,
  TournamentModel: Model<any>, 
  registerFn: (player: any) => void
) => {
  // ✅ FIXED: Look up by username instead of accountId to prevent DB lingering issues
  const aiConfig = AI_USERS_CONFIG.find((c) => c.username === userData.username);
  if (!aiConfig) {
    console.error(`[AI-INIT] ❌ Could not find AI config for user: ${userData.username}`);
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
  };

  const stake = await getAIStake(stakeAmount, PrizeModel);
  
  // Override charge if specified in config
  if (aiConfig.stakeCharge !== undefined) {
    stake.charge = aiConfig.stakeCharge;
  }

  // PRE-LOAD BATTLE FOR NOVA
  let myBattle = null;
  if (userData.username === 'Nova') {
    const rawBattle = await ensureTrialBattle(userIdStr, TournamentModel);
    if (rawBattle) {
      myBattle = {
        _id: rawBattle._id,
        stake: rawBattle.stake,
        matchFormat: rawBattle.matchFormat,
        rules: rawBattle.rules,
      };
    }
  }

  const playerData = {
    _id: userIdStr,
    ws: fakeWebSocket,
    username: aiConfig.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: stake,
    isAI: true,
    myBattle: myBattle, 
  };

  activeAIClients.set(userIdStr, playerData);
  
  if (typeof registerFn === 'function') {
    registerFn(playerData);
  }

  return playerData;
};

export const markAIInGame = (userId: string) => aiUsersInGame.add(userId);
export const markAIOutOfGame = (userId: string) => aiUsersInGame.delete(userId);
export const isAIInGame = (userId: string) => aiUsersInGame.has(userId);
export const getAllAIClients = () => Array.from(activeAIClients.values());

export const createAIUsers = async (
  UserModel: Model<any>, 
  PrizeModel: Model<any>,
  TournamentModel: Model<any>, 
  registerFn: (player: any) => void,
  broadcastFn: () => Promise<void>
) => {
  try {
    if (!TournamentModel || typeof TournamentModel.findOne !== 'function') {
       throw new Error('Invalid TournamentModel passed to createAIUsers. Check server.ts arguments order.');
    }

    await fetchPrizeLevels(PrizeModel);

    await UserModel.updateMany(
      { $or: [{ themes: { $exists: false } }, { themes: { $size: 0 } }] },
      { $set: { themes: DEFAULT_THEMES } },
    );

    const createdUsers = [];

    for (const config of AI_USERS_CONFIG) {
      // ✅ FIXED: Better lookup to catch lingering partial documents
      let existingUser = await UserModel.findOne({ 
        $or: [{ accountId: config.accountId }, { username: config.username }] 
      });
      let userToRegister = existingUser;

      if (!existingUser) {
        try {
          userToRegister = await UserModel.create({
            accountId: config.accountId,
            username: config.username,
            names: config.username, // ✅ ADDED: Satisfies the unique 'names' index in your DB schema
            email: config.email,
            avatar: config.avatar,
            phoneNumber: config.phoneNumber,
            balance: config.balance,
            isAI: true,
          });
          console.log(`[AI-INIT] ✅ Created new AI in DB: ${config.username}`);
        } catch (createError) {
          console.warn(`[AI-INIT] ⚠️ Failed to create ${config.username}:`, createError.message);
          if (createError.code === 11000) {
            userToRegister = await UserModel.findOne({ username: config.username });
            console.log(`[AI-INIT] 🔄 Recovered via username: ${userToRegister?.username}`);
          }
        }
      } else {
         console.log(`[AI-INIT] ⚡ Found existing AI in DB: ${existingUser.username}`);
      }

      if (userToRegister) {
        const registeredPlayer = await registerAIClient(
            userToRegister, 
            config.stakeAmount, 
            PrizeModel, 
            TournamentModel, 
            registerFn
        );
        if (registeredPlayer) {
          console.log(`[AI-INIT] 🚀 Registered ${config.username} into active clients map.`);
          createdUsers.push(userToRegister);
        }
      }
    }

    setTimeout(async () => {
      try {
        if (typeof broadcastFn === 'function') {
          await broadcastFn(); 
          console.log(`[AI-INIT] 📡 Successfully broadcasted AIs to active clients.`);
        } else {
          console.warn('⚠️ No broadcast function passed to createAIUsers');
        }
      } catch (error) {
        console.error('❌ Error broadcasting AI clients:', error);
      }
    }, 1000); 

    return createdUsers;
  } catch (error) {
    console.error('❌ Error creating/registering AI users:', error);
  }
};