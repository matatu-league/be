import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { join } from 'path';

// Load environment variables from .env file in root
dotenv.config({ path: join(__dirname, '../.env') });

// ✅ Correct Import Path: Points to the Common User Model
import User, { DEFAULT_THEMES } from '../src/common/models/User';

/**
 * Migration script to update theme prices to match DEFAULT_THEMES
 * Runs sequentially for both Matatu and Whot databases.
 */

// Create a price map from DEFAULT_THEMES for quick lookup
const THEME_PRICES: Record<string, number> = DEFAULT_THEMES.reduce(
  (acc: any, theme: any) => {
    acc[theme.id] = theme.price;
    return acc;
  },
  {} as Record<string, number>
);

// Define databases to migrate
const DATABASE_URIS = [
  { name: 'MATATU', uri: process.env.MATATU_DB_URI || 'mongodb://localhost:27017/matatu' },
  { name: 'WHOT', uri: process.env.WHOT_DB_URI || 'mongodb://localhost:27017/whot' }
];

async function migrateDatabase(dbName: string, uri: string) {
  console.log(`\n==================================================`);
  console.log(`🚀 Starting migration for ${dbName} database...`);
  console.log(`URI: ${uri.replace(/:([^:@]{1,})@/, ':****@')}`); // Log masked URI
  console.log(`==================================================\n`);

  try {
    // Connect to specific database
    // The global 'User' model will attach to this connection automatically
    await mongoose.connect(uri);
    console.log(`✅ Connected to ${dbName}`);

    const bulkOps = [];
    const users = await User.find({ themes: { $exists: true } }).lean();
    console.log(`Found ${users.length} users to process`);

    let totalThemesUpdated = 0;
    let updatedUsersCount = 0;

    for (const user of users) {
      if (!user.themes || !Array.isArray(user.themes)) {
        continue;
      }

      let needsUpdate = false;
      const updatedThemes = user.themes.map((theme: any) => {
        const defaultPrice = THEME_PRICES[theme.id];
        
        // Update price if it exists in DEFAULT_THEMES and is different
        if (defaultPrice !== undefined && theme.price !== defaultPrice) {
          needsUpdate = true;
          totalThemesUpdated++;
          // console.log(`  Update: ${theme.name} (${theme.id}) ${theme.price} -> ${defaultPrice}`);
          return { ...theme, price: defaultPrice };
        }
        
        // Set default price for themes not in DEFAULT_THEMES or missing price
        if (defaultPrice === undefined && (!theme.hasOwnProperty('price') || theme.price === undefined || theme.price === null)) {
          needsUpdate = true;
          totalThemesUpdated++;
          return { ...theme, price: 0 };
        }
        
        return theme;
      });

      if (needsUpdate) {
        bulkOps.push({
          updateOne: {
            filter: { _id: user._id },
            update: { $set: { themes: updatedThemes } },
          },
        });
        updatedUsersCount++;
      }
    }

    if (bulkOps.length > 0) {
      console.log(`\nExecuting bulk update for ${bulkOps.length} users...`);
      const result = await User.bulkWrite(bulkOps);
      console.log(`✅ ${dbName} Migration Complete`);
      console.log(`   - Users Modified: ${result.modifiedCount}`);
      console.log(`   - Themes Updated: ${totalThemesUpdated}`);
    } else {
      console.log(`✨ No updates needed for ${dbName} - all prices are current!`);
    }

  } catch (error) {
    console.error(`❌ Error migrating ${dbName}:`, error);
  } finally {
    // Close connection to allow connecting to next DB cleanly
    await mongoose.disconnect();
    console.log(`🔌 Disconnected from ${dbName}`);
  }
}

async function runAllMigrations() {
  console.log('Starting Multi-Database Migration: Update Theme Prices');
  
  for (const db of DATABASE_URIS) {
    if (!db.uri || db.uri.includes('undefined')) {
        console.warn(`Skipping ${db.name} - Invalid URI configured`);
        continue;
    }
    await migrateDatabase(db.name, db.uri);
  }

  console.log('\n🎉 All migrations finished.');
  process.exit(0);
}

// Execute
runAllMigrations().catch(err => {
    console.error("Fatal Error:", err);
    process.exit(1);
});