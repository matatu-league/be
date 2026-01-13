// src/common/models/aiUsers.ts
// @ts-nocheck
import { WebSocket } from 'ws';
import { Model } from 'mongoose';
import { DEFAULT_THEMES } from './User';

// AI user configurations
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

const aiUsersInGame = new Set<string>();
let cachedPrizeLevels: any[] = [];
let lastPrizeFetch = 0;
const PRIZE_CACHE_DURATION = 5 * 60 * 1000;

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
        { amount: 50, charge: 0, points: 0, name: 'Basic Stakes' },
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

// ✅ UPDATED: Accepts registerClient function from the broadcaster
const registerAIClient = async (
  userData: any, 
  stakeAmount: number, 
  PrizeModel: Model<any>, 
  registerFn: (player: any) => void
) => {
  const aiConfig = AI_USERS_CONFIG.find((c) => c.accountId === userData.accountId);
  if (!aiConfig) return null;

  const userIdStr = userData._id.toString();
  if (activeAIClients.has(userIdStr)) return activeAIClients.get(userIdStr);

  const fakeWebSocket = {
    _id: userIdStr,
    send: () => {},
    close: () => {},
    on: () => {},
    removeListener: () => {},
    readyState: 1, 
  };

  const stake = await getAIStake(stakeAmount, PrizeModel);

  const playerData = {
    _id: userIdStr,
    ws: fakeWebSocket,
    username: aiConfig.username,
    avatar: userData.avatar,
    balance: userData.balance,
    stake: stake,
    isAI: true,
  };

  activeAIClients.set(userIdStr, playerData);
  
  // ✅ Use the passed register function
  registerFn(playerData);

  return playerData;
};

// ... (Utility exports like markAIInGame, isAIInGame remain the same)

export const getAllAIClients = () => Array.from(activeAIClients.values());

// ✅ MAIN UPDATE: Accepts UserModel, PrizeModel, registerClient, and broadcastOnlineUsers
export const createAIUsers = async (
  UserModel: Model<any>, 
  PrizeModel: Model<any>,
  registerFn: (player: any) => void,
  broadcastFn: () => Promise<void>
) => {
  try {
    await fetchPrizeLevels(PrizeModel);

    await UserModel.updateMany(
      { $or: [{ themes: { $exists: false } }, { themes: { $size: 0 } }] },
      { $set: { themes: DEFAULT_THEMES } },
    );

    const createdUsers = [];

    for (const config of AI_USERS_CONFIG) {
      let existingUser = await UserModel.findOne({ accountId: config.accountId });

      if (existingUser) {
        await registerAIClient(existingUser, config.stakeAmount, PrizeModel, registerFn);
        createdUsers.push(existingUser);
      } else {
        try {
          const createdUser = await UserModel.create({
            accountId: config.accountId,
            username: config.username,
            email: config.email,
            avatar: config.avatar,
            phoneNumber: config.phoneNumber,
            balance: config.balance,
            isAI: true,
          });
          await registerAIClient(createdUser, config.stakeAmount, PrizeModel, registerFn);
          createdUsers.push(createdUser);
        } catch (createError) {
          if (createError.code === 11000) {
            const fetchedUser = await UserModel.findOne({ accountId: config.accountId });
            if (fetchedUser) {
              await registerAIClient(fetchedUser, config.stakeAmount, PrizeModel, registerFn);
              createdUsers.push(fetchedUser);
            }
          }
        }
      }
    }

    setTimeout(async () => {
      try {
        // ✅ Use the passed broadcaster function
        await broadcastFn();
        console.log('📡 Broadcasted AI clients to the current game network');
      } catch (error) {
        console.error('❌ Error broadcasting AI clients:', error);
      }
    }, 100);

    return createdUsers;
  } catch (error) {
    console.error('❌ Error creating/registering AI users:', error);
    throw error;
  }
};