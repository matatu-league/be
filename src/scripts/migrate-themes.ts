/**
 * Run this script once to migrate from Embedded Themes to Independent Theme Models
 * Usage: npx ts-node src/scripts/migrate-themes.ts
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Theme, { DEFAULT_THEMES_DATA } from '../common/models/Theme';
import User from '../common/models/User';

dotenv.config();

const MATATU_DB_URI = process.env.MATATU_DB_URI;

async function migrate() {
  try {
    console.log('🔌 Connecting to MongoDB...');
    await mongoose.connect(MATATU_DB_URI);
    console.log('✅ Connected.');

    // 1. Seed the Themes Collection
    console.log('🎨 Seeding Theme Catalog...');
    for (const themeData of DEFAULT_THEMES_DATA) {
      await Theme.findOneAndUpdate(
        { id: themeData.id },
        { ...themeData },
        { upsert: true, new: true }
      );
    }
    console.log(`✅ Seeded ${DEFAULT_THEMES_DATA.length} themes.`);

    // 2. Migrate Users
    console.log('👥 Migrating Users...');
    
    // We fetch users using lean() to see the raw data, including the old 'themes' field
    const users = await User.find({}).lean();
    
    let updatedCount = 0;

    for (const user of users) {
      // @ts-ignore - 'themes' exists in DB but not in TS definition anymore
      const oldThemes = user.themes; 

      // If user has already been migrated or has no old themes, skip
      if (!oldThemes || !Array.isArray(oldThemes)) {
        continue;
      }

      // Use a Set to ensure uniqueness automatically
      const ownedIds = new Set<string>();
      let activeId = 'default';

      // Parse old structure
      oldThemes.forEach((t: any) => {
        // Logic: If it was purchased in the old system, they own it now.
        if (t.purchased === true) {
          ownedIds.add(t.id);
        }
        // Logic: If it was active in the old system, it is active now.
        if (t.active === true) {
          activeId = t.id;
        }
      });

      // SAFETY: If a theme is currently active, we MUST consider it owned 
      // (Handles inconsistent data where active=true but purchased=false)
      ownedIds.add(activeId);

      // SAFETY: Everyone always owns 'default'
      ownedIds.add('default');

      // Update the user
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            activeThemeId: activeId,
            ownedThemeIds: Array.from(ownedIds),
          },
          $unset: { themes: "" } // Remove the old embedded array
        }
      );
      
      updatedCount++;
      if (updatedCount % 100 === 0) console.log(`   Migrated ${updatedCount} users...`);
    }

    console.log(`🎉 Migration Complete. Updated ${updatedCount} users.`);
    process.exit(0);

  } catch (error) {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  }
}

migrate();