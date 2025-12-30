// migrations/addThemePrices.ts
import mongoose from 'mongoose';
import User from '../src/models/User';
import { DEFAULT_THEMES } from '../src/models/User';

/**
 * Migration script to update theme prices to match DEFAULT_THEMES
 * This will update ALL theme prices to current values, regardless of what they were before
 */

// Create a price map from DEFAULT_THEMES for quick lookup
const THEME_PRICES: Record<string, number> = DEFAULT_THEMES.reduce(
  (acc, theme) => {
    acc[theme.id] = theme.price;
    return acc;
  },
  {} as Record<string, number>
);

async function migrateThemePrices() {
  try {
    console.log('Starting theme price update migration...');
    console.log('This will update ALL theme prices to match current DEFAULT_THEMES\n');

    // Connect to MongoDB
    await mongoose.connect(
      process.env.MONGODB_URI ||
        'mongodb+srv://swaibu:sny4Bk1VX64CjZGs@cluster0.g7xuv.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0'
    );
    console.log('Connected to database');

    // Find all users with themes
    const users = await User.find({ themes: { $exists: true } }).lean();
    console.log(`Found ${users.length} users to process`);

    let updatedCount = 0;
    let errorCount = 0;
    let totalThemesUpdated = 0;

    // Process users in batches
    for (const user of users) {
      try {
        if (!user.themes || !Array.isArray(user.themes)) {
          continue;
        }

        let hasChanges = false;

        // Update all theme prices to match DEFAULT_THEMES
        const updatedThemes = user.themes.map((theme: any) => {
          const defaultPrice = THEME_PRICES[theme.id];
          
          // If theme exists in DEFAULT_THEMES and price is different
          if (defaultPrice !== undefined && theme.price !== defaultPrice) {
            totalThemesUpdated++;
            hasChanges = true;
            console.log(
              `  User ${user.username}: Updating theme "${theme.name}" (${theme.id}) from ${theme.price ?? 'undefined'} to ${defaultPrice}`
            );
            return {
              ...theme,
              price: defaultPrice,
            };
          }
          
          // If theme doesn't exist in DEFAULT_THEMES but has no price
          if (defaultPrice === undefined && (!theme.hasOwnProperty('price') || theme.price === undefined || theme.price === null)) {
            totalThemesUpdated++;
            hasChanges = true;
            console.log(
              `  User ${user.username}: Setting default price 0 for unknown theme "${theme.name}" (${theme.id})`
            );
            return {
              ...theme,
              price: 0,
            };
          }
          
          return theme;
        });

        // Only update if changes were made
        if (hasChanges) {
          await User.updateOne(
            { _id: user._id },
            { $set: { themes: updatedThemes } }
          );
          updatedCount++;
          console.log(`✓ Updated user: ${user.username}`);
        }
      } catch (error) {
        errorCount++;
        console.error(`✗ Error updating user ${user.username}:`, error);
      }
    }

    console.log('\n=== Migration Complete ===');
    console.log(`Total users processed: ${users.length}`);
    console.log(`Users updated: ${updatedCount}`);
    console.log(`Total themes updated: ${totalThemesUpdated}`);
    console.log(`Errors: ${errorCount}`);

    // Close database connection
    await mongoose.connection.close();
    console.log('Database connection closed');

    process.exit(0);
  } catch (error) {
    console.error('Migration failed:', error);
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.close();
    }
    process.exit(1);
  }
}

// Alternative: Bulk update approach for better performance
async function migrateThemePricesBulk() {
  try {
    console.log('Starting bulk theme price update migration...');
    console.log('This will update ALL theme prices to match current DEFAULT_THEMES\n');

    await mongoose.connect(
      process.env.MONGODB_URI ||
        'mongodb+srv://swaibu:sny4Bk1VX64CjZGs@cluster0.g7xuv.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0'
    );
    console.log('Connected to database');

    const bulkOps = [];
    const users = await User.find({ themes: { $exists: true } }).lean();
    console.log(`Found ${users.length} users to process`);

    let totalThemesUpdated = 0;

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
          console.log(
            `  ${user.username}: ${theme.name} (${theme.id}): ${theme.price ?? 'undefined'} → ${defaultPrice}`
          );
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
      }
    }

    if (bulkOps.length > 0) {
      console.log(`\nExecuting bulk update for ${bulkOps.length} users...`);
      const result = await User.bulkWrite(bulkOps);
      console.log('\n=== Migration Complete ===');
      console.log(`Users updated: ${result.modifiedCount}`);
      console.log(`Total themes updated: ${totalThemesUpdated}`);
    } else {
      console.log('\nNo users need updating - all prices are current!');
    }

    await mongoose.connection.close();
    console.log('Database connection closed');
    process.exit(0);
  } catch (error) {
    console.error('Bulk migration failed:', error);
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.close();
    }
    process.exit(1);
  }
}

// Run the migration (choose one approach)
// migrateThemePrices(); // Use this for detailed logging
migrateThemePricesBulk(); // Use this for better performance

export { migrateThemePrices, migrateThemePricesBulk };