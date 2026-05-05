// @ts-nocheck
import mongoose, { Model } from 'mongoose';
import { UserType } from '@common/models/User'; // Importing Type is safe
import { sendCongratulatoryNotifications } from '@common/firebase/notifications';
import { clients } from '../state';
import { sendToClient } from '../wsUtil';

// ✅ Import WS utilities to do live broadcasting
// import { clients } from '../../matatu/websocket/state';
// import { sendToClient } from '../../matatu/websocket/wsUtil';

// ✅ Interface for injected models, now including Announcement
interface GameModels {
  User: Model<any>;
  Prize: Model<any>;
  Announcement?: Model<any>; // Used to broadcast winners to the lobby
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

// 🎯 Main function combining prize distribution, notifications, and public announcements
export async function runPrizeDistributionWithNotifications(
  models: GameModels,
  playerLimit?: number,
  customRewards?: RewardItem[],
): Promise<{
  players: PlayerWithPrize[];
}> {
  try {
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

    // Step 3: Send personal congratulatory push notifications
    await sendCongratulatoryNotifications(playersWithPrizes, models.User);
    
    // Step 4: 📢 CREATE PUBLIC ANNOUNCEMENT BANNER & BROADCAST LIVE
    try {
      if (models.Announcement) {
        // Extract up to the top 10 players who actually received coins
        const top10 = playersWithPrizes
          .filter(p => p.prize && p.prize.coins > 0)
          .slice(0, 10);
        
        if (top10.length > 0) {
          const winnerStrings = top10.map((p, idx) => {
            const formattedCoins = (p.prize?.coins || 0).toLocaleString('en-US');
            return `**${idx + 1}.** {{a:${p.avatar || 1}}} **${p.username}** ~${formattedCoins}/-`;
          });
          
          const messageStr = `🏆 CONGRATULATIONS TO THIS WEEK'S TOP 10 CHAMPIONS!   •   ${winnerStrings.join('   •   ')}`;
          
          const expiryDate = new Date();
          expiryDate.setDate(expiryDate.getDate() + 3);
          
          const newAnnouncement = await models.Announcement.create({
            message: messageStr,
            status: 'active',
            duration: 0,
            isDismissable: false,
            expiresAt: expiryDate
          });
          
          console.log(`✅ Created public announcement for Top 10 winners. Expires at: ${expiryDate}`);

          // 🔥 LIVE BROADCAST TO CURRENTLY ONLINE USERS
          const messagePayload = {
            type: 'PUBLIC_ANNOUNCEMENTS' as any,
            data: [{
              id: newAnnouncement._id.toString(),
              text: newAnnouncement.message,
              duration: newAnnouncement.duration,
              isDismissable: newAnnouncement.isDismissable
            }],
          };

          const onlineUserIds: string[] = [];

          for (const [_id, client] of clients.entries()) {
            if (client.isAI) continue;

            if (client.ws?.readyState === 1) { // WebSocket.OPEN
              try {
                sendToClient({ ws: client.ws, message: messagePayload });
                onlineUserIds.push(_id); 
              } catch (error) {
                console.error(`❌ Failed to live-broadcast top 10 announcement to ${_id}`, error);
              }
            }
          }

          // INSTANT DB UPDATE: Ensure these live users don't see it again on refresh
          if (onlineUserIds.length > 0) {
            try {
              const userObjIds = onlineUserIds.map(id => new mongoose.Types.ObjectId(id));
              
              await Promise.all([
                models.Announcement.updateOne(
                  { _id: newAnnouncement._id },
                  { $addToSet: { viewedBy: { $each: userObjIds } } }
                ).exec().catch(() => {}),
                models.User.updateMany(
                  { _id: { $in: userObjIds } },
                  { $addToSet: { viewedAnnouncements: newAnnouncement._id.toString() } },
                  { strict: false }
                ).exec().catch(() => {})
              ]);
              
              console.log(`[BROADCAST] 📢 Updated DB viewed logs for ${onlineUserIds.length} live users.`);
            } catch (err) {
              console.error('❌ Failed to process DB viewed records for live broadcast:', err);
            }
          }
        }
      }
    } catch (annError) {
      console.error('❌ Failed to create top winners public announcement:', annError);
    }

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