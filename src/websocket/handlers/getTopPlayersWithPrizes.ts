// @ts-nocheck
import User, { UserType } from '../../models/User';
import Prize from '../../models/Prize';
import { sendCongratulatoryNotifications } from '../../firebase/notifications';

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
export async function runPrizeDistributionWithNotifications(
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<{
  players: PlayerWithPrize[];
}> {
  try {
    console.log('🏁 Starting prize distribution and notifications...');

    // Step 1: Assign prizes to players
    const playersWithPrizes = await assignPrizesToPlayers(
      playerLimit,
      customRewards,
    );

    if (playersWithPrizes.length === 0) {
      console.log('No players found for prize distribution');
      return {
        players: []
      };
    }

    // Step 2: Update database with new balances and points
    await updatePrizesInDB(playersWithPrizes);

    // Step 3: Send congratulatory notifications
    await sendCongratulatoryNotifications(
      playersWithPrizes,
    );

    console.log('🎉 Prize distribution and notifications completed!');

    return {
      players: playersWithPrizes
    };
  } catch (error) {
    console.error('Error in prize distribution with notifications:', error);
    throw error;
  }
}

// Your existing functions remain the same...
export async function assignPrizesToPlayers(
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<PlayerWithPrize[]> {
  try {
    // Get rewards and players in parallel
    const [rewards, players] = await Promise.all([
      customRewards || Prize.findOne().then((p) => p?.rewards || []),
      User.find({ isAI: { $ne: true } })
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

export async function updatePrizesInDB(
  players: PlayerWithPrize[],
): Promise<void> {
  if (!players.length) return;

  const ops = players.map((p) => ({
    updateOne: {
      filter: { _id: p._id },
      update: { $set: { points: p.points, balance: p.balance } },
    },
  }));

  await User.bulkWrite(ops);
  console.log(`✅ Updated ${ops.length} players`);
}

export const resetPoints = () =>
  User.updateMany({ isAI: { $ne: true } }, { $set: { points: 0 } });

export const getLeaderboard = (limit = 50) =>
  User.find({ isAI: { $ne: true } })
    .sort({ points: -1 })
    .limit(limit)
    .select('uid username points balance gamesWon avatar')
    .lean();

// 🚀 Main function to run everything (original function remains for backward compatibility)
export async function runPrizeDistribution(
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<PlayerWithPrize[]> {
  const playersWithPrizes = await assignPrizesToPlayers(
    playerLimit,
    customRewards,
  );
  if (playersWithPrizes.length > 0) {
    await updatePrizesInDB(playersWithPrizes);
  }
  return playersWithPrizes;
}
