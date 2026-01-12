// @ts-nocheck
import { Model } from 'mongoose';
import { UserType } from '@common/models/User'; // Importing Type is safe
import { sendCongratulatoryNotifications } from '@common/firebase/notifications';
// import { sendCongratulatoryNotifications } from '@common/services/notificationService'; // Ensure correct path

// ✅ Interface for injected models
interface GameModels {
  User: Model<any>;
  Prize: Model<any>;
}

interface RewardItem {
  range: string;
  coins: number;
  points: number;
}

interface PlayerWithPrize extends UserType {
  position: number;
  prize: RewardItem | null;
}

const isPositionInRange = (position: number, range: string): boolean => {
  if (range.includes('-')) {
    const [start, end] = range.split('-').map(Number);
    return position >= start && position <= end;
  }
  return position === Number(range);
};

// 🎯 Main function combining prize distribution and notifications
// ✅ UPDATED: Accepts models
export async function runPrizeDistributionWithNotifications(
  models: GameModels,
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<{
  players: PlayerWithPrize[];
}> {
  try {
    console.log('🏁 Starting prize distribution and notifications...');

    // Step 1: Assign prizes to players (Pass models)
    const playersWithPrizes = await assignPrizesToPlayers(
      models,
      playerLimit,
      customRewards,
    );

    if (playersWithPrizes.length === 0) {
      return {
        players: [],
      };
    }

    // Step 2: Update database with new balances and points (Pass User model)
    await updatePrizesInDB(playersWithPrizes, models.User);

    // Step 3: Send congratulatory notifications (Pass User model)
    await sendCongratulatoryNotifications(playersWithPrizes, models.User);

    console.log('🎉 Prize distribution and notifications completed!');

    return {
      players: playersWithPrizes,
    };
  } catch (error) {
    console.error('Error in prize distribution with notifications:', error);
    throw error;
  }
}

// ✅ UPDATED: Accepts models
export async function assignPrizesToPlayers(
  models: GameModels,
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<PlayerWithPrize[]> {
  const { User, Prize } = models;

  try {
    // Get rewards and players in parallel using injected models
    const [rewards, players] = await Promise.all([
      customRewards || Prize.findOne().then((p) => p?.rewards || []),
      User.find()
        .sort({ points: -1 })
        .limit(playerLimit || 0)
        .lean(),
    ]);

    if (!rewards.length) throw new Error('No prize configuration found');
    if (!players.length) return [];

    return players.map((player, index) => {
      const position = index + 1;
      const prize =
        rewards.find((r) => isPositionInRange(position, r.range)) || null;

      return {
        ...player,
        position,
        prize,
        balance: (player.balance || 0) + (prize?.coins || 0),
        points: prize?.points || 0,
      };
    });
  } catch (error) {
    console.error('Prize assignment error:', error);
    throw error;
  }
}

// ✅ UPDATED: Accepts User Model
export async function updatePrizesInDB(
  players: PlayerWithPrize[],
  UserModel: Model<any>
): Promise<void> {
  if (!players.length) return;

  const ops = players.map((p) => ({
    updateOne: {
      filter: { _id: p._id },
      update: { $set: { points: p.points, balance: p.balance } },
    },
  }));

  await UserModel.bulkWrite(ops);
}

// ✅ UPDATED: Accepts User Model
export const resetPoints = (UserModel: Model<any>) =>
  UserModel.updateMany({ isAI: { $ne: true } }, { $set: { points: 0 } });

// ✅ UPDATED: Accepts User Model
export const getLeaderboard = (UserModel: Model<any>, limit = 50) =>
  UserModel.find({ isAI: { $ne: true } })
    .sort({ points: -1 })
    .limit(limit)
    .select('_id username points balance gamesWon avatar')
    .lean();

// 🚀 Main function to run everything
// ✅ UPDATED: Accepts models
export async function runPrizeDistribution(
  models: GameModels,
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<PlayerWithPrize[]> {
  const playersWithPrizes = await assignPrizesToPlayers(
    models,
    playerLimit,
    customRewards,
  );
  if (playersWithPrizes.length > 0) {
    await updatePrizesInDB(playersWithPrizes, models.User);
  }
  return playersWithPrizes;
}