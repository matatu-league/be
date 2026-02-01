// @ts-nocheck
import { WebSocket } from 'ws';
import { Model } from 'mongoose';
import { DEFAULT_THEMES } from './User';

// AI user configurations
const AI_USERS_CONFIG = [
  {
    _id: '6944525e50d05ed4a9bf9d8a',
    accountId: 1,
    username: 'Nova',
    email: 'nova@email.com',
    avatar: 1,
    phoneNumber: '+1234567893',
    balance: 1000,
    stakeAmount: 0, // 0 indicates a Trial/Free User
  },
];

const aiUsersInGame = new Set<string>();
let cachedPrizeLevels: any[] = [];
let lastPrizeFetch = 0;
const PRIZE_CACHE_DURATION = 5 * 60 * 1000;

// --- PRIZE CACHE HELPERS ---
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

const activeAIClients = new Map<string, any>();

// --- TRIAL BATTLE HELPER ---
/**
 * Ensures a 'Trial Battle' tournament exists for the AI user.
 * It uses TournamentModel.create({ amount: 0 }) so the Schema hooks 
 * automatically set grandPrize and stake, just like the controller.
 */
const ensureTrialBattle = async (
  userId: string, 
  TournamentModel: Model<any>
) => {
  // Safety check to prevent crashing if Model isn't passed correctly
  if (!TournamentModel || typeof TournamentModel.findOne !== 'function') {
    console.error('❌ TournamentModel is missing or invalid in ensureTrialBattle');
    return null;
  }

  try {
    // 1. Check if active/upcoming battle exists for Nova
    let battle = await TournamentModel.findOne({
      userId: userId,
      status: { $in: ['active', 'upcoming'] }
    });

    // 2. If no battle exists, create it using the exact structure the Controller uses.
    // We pass 'amount' so the Schema Virtuals handle the rest.
    if (!battle) {
      console.log('🤖 Creating default Trial Battle for Nova...');
      
      battle = await TournamentModel.create({
        userId: userId,
        type: 'public',
        amount: 0,       // Schema Virtual will map this to grandPrize { value: 0 }
        matchFormat: 3,  // Best of 3
        levels: 1,       // Single Battle
        levelNames: ['Trial Battle'],
        playersProgress: [{
          playerId: userId,
          currentLevel: 1,
          opponentsPlayed: [],
          status: 'active'
        }]
      });
    }

    // 3. Populate User Data manually for the in-memory state object
    // This matches what the frontend expects from 'myBattle'
    return {
        _id: battle._id,
        matchFormat: battle.matchFormat,
        grandPrize: battle.grandPrize,
        stake: battle.stake,
        levels: battle.levels,
        status: battle.status,
        playersProgress: battle.playersProgress,
        totalPrize: 0, // 0 * 2 = 0
        userId: {
            _id: userId,
            username: 'Nova'
        }
    };

  } catch (error) {
    console.error('❌ Failed to ensure Trial Battle for AI:', error);
    return null;
  }
};

// --- REGISTER CLIENT ---
const registerAIClient = async (
  userData: any, 
  stakeAmount: number, 
  PrizeModel: Model<any>,
  TournamentModel: Model<any>, 
  registerFn: (player: any) => void
) => {
  const aiConfig = AI_USERS_CONFIG.find((c) => c.accountId === userData.accountId);
  if (!aiConfig) return null;

  const userIdStr = userData._id.toString();
  
  // If already registered, return cached version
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

  // ✅ PRE-LOAD BATTLE FOR NOVA
  let myBattle = null;
  if (userData.username === 'Nova') {
    myBattle = await ensureTrialBattle(userIdStr, TournamentModel);
  }

  const playerData = {
    _id: userIdStr,
    ws: fakeWebSocket,
    username: aiConfig.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: stake,
    isAI: true,
    myBattle: myBattle, // ✅ Attach the Battle to State
  };

  activeAIClients.set(userIdStr, playerData);
  
  // Register with Main Broadcaster
  if (typeof registerFn === 'function') {
    registerFn(playerData);
  }

  return playerData;
};

// ... Utility Exports ...
export const markAIInGame = (userId: string) => aiUsersInGame.add(userId);
export const markAIOutOfGame = (userId: string) => aiUsersInGame.delete(userId);
export const isAIInGame = (userId: string) => aiUsersInGame.has(userId);
export const getAllAIClients = () => Array.from(activeAIClients.values());

// --- MAIN INIT FUNCTION ---
// ⚠️ IMPORTANT: Verify your call order in server.ts matches this exactly:
// createAIUsers(User, Prize, Tournament, registerClient, broadcastOnlineUsers)
export const createAIUsers = async (
  UserModel: Model<any>, 
  PrizeModel: Model<any>,
  TournamentModel: Model<any>, // <--- Must be passed 3rd
  registerFn: (player: any) => void,
  broadcastFn: () => Promise<void>
) => {
  try {
    // Validation to help debug "TournamentModel.findOne is not a function"
    if (!TournamentModel || typeof TournamentModel.findOne !== 'function') {
       throw new Error('Invalid TournamentModel passed to createAIUsers. Check server.ts arguments order.');
    }

    await fetchPrizeLevels(PrizeModel);

    // Ensure themes are set
    await UserModel.updateMany(
      { $or: [{ themes: { $exists: false } }, { themes: { $size: 0 } }] },
      { $set: { themes: DEFAULT_THEMES } },
    );

    const createdUsers = [];

    for (const config of AI_USERS_CONFIG) {
      let existingUser = await UserModel.findOne({ accountId: config.accountId });
      let userToRegister = existingUser;

      if (!existingUser) {
        try {
          userToRegister = await UserModel.create({
            accountId: config.accountId,
            username: config.username,
            email: config.email,
            avatar: config.avatar,
            phoneNumber: config.phoneNumber,
            balance: config.balance,
            isAI: true,
          });
        } catch (createError) {
          if (createError.code === 11000) {
            userToRegister = await UserModel.findOne({ accountId: config.accountId });
          }
        }
      }

      if (userToRegister) {
        // ✅ Pass TournamentModel to registration
        await registerAIClient(
            userToRegister, 
            config.stakeAmount, 
            PrizeModel, 
            TournamentModel, 
            registerFn
        );
        createdUsers.push(userToRegister);
      }
    }

    // Broadcast update after short delay to ensure sockets are ready
    setTimeout(async () => {
      try {
        if (typeof broadcastFn === 'function') {
          // ✅ FIX: Use the passed broadcastFn, not 'broadcas'
          await broadcastFn(); 
          console.log('📡 Broadcasted AI clients (including Nova Trial Battle)');
        } else {
          console.warn('⚠️ No broadcast function passed to createAIUsers');
        }
      } catch (error) {
        console.error('❌ Error broadcasting AI clients:', error);
      }
    }, 1000); // Increased delay slightly to 1s to ensure stability

    return createdUsers;
  } catch (error) {
    console.error('❌ Error creating/registering AI users:', error);
    // Don't throw fatal error to keep server alive, just log it
  }
};