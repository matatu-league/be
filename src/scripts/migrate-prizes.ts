/**
 * Run this script to add Daily Login Bonuses to existing Prize configurations
 * Usage: npx ts-node src/scripts/migrate-prizes.ts
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Prize from '../common/models/Prize';

dotenv.config();

const WHOT_DB_URI = process.env.WHOT_DB_URI || 'mongodb://localhost:27017/matatu'; // Adjust DB name if needed

const DEFAULT_DAILY_REWARDS = [
			{"day": 1, "coins": 0, "points": 20},
			{"day": 2, "coins": 200, "points": 0},
			{"day": 3, "coins": 0, "points": 30},
			{"day": 4, "coins": 700, "points": 0},
			{"day": 5, "coins": 0, "points": 50},
			{"day": 6, "coins": 0, "points": 100},
			{"day": 7, "coins": 1000, "points": 100}
		];

async function migratePrizes() {
  try {
    console.log('🔌 Connecting to MongoDB...');
    await mongoose.connect(WHOT_DB_URI);
    console.log('✅ Connected.');

    console.log('🎁 checking Prize configuration...');

    // 1. Find the existing Prize document (usually there is only one)
    const prizeDoc = await Prize.findOne({});

    if (!prizeDoc) {
      console.log('⚠️ No Prize document found. Creating a new one with defaults...');
      await Prize.create({ dailyLoginRewards: DEFAULT_DAILY_REWARDS });
      console.log('✅ Created new Prize document.');
    } else {
      // 2. Update existing document if dailyLoginRewards is missing or empty
      if (!prizeDoc.dailyLoginRewards || prizeDoc.dailyLoginRewards.length === 0) {
        console.log('🛠 Updating existing Prize document with Daily Rewards...');
        
        await Prize.updateOne(
          { _id: prizeDoc._id },
          { $set: { dailyLoginRewards: DEFAULT_DAILY_REWARDS } }
        );
        console.log('✅ Updated Prize document successfully.');
      } else {
        console.log('✅ Prize document already has daily rewards configured. No changes needed.');
      }
    }

    process.exit(0);

  } catch (error) {
    console.error('❌ Prize Migration failed:', error);
    process.exit(1);
  }
}

migratePrizes();