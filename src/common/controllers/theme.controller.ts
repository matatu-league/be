// @ts-nocheck
import { Request, Response } from 'express';
import { Model } from 'mongoose';

// Extend Request type to include user
interface AuthRequest extends Request {
  user?: {
    _id: string;
    [key: string]: any;
  };
  db?: {
    User: Model<any>;
    Theme: Model<any>;
  };
}

/**
 * Purchase a theme
 * 1. Checks if theme exists in global Theme collection
 * 2. Checks if user already owns it in user.ownedThemeIds
 * 3. Deducts balance and adds to owned list
 */
export const purchaseTheme = async (req: AuthRequest, res: Response) => {
  if (!req.db) {
    return res.status(500).json({ error: 'Internal Server Error: DB Context missing' });
  }
  const { User, Theme } = req.db;

  try {
    const { themeId, _id } = req.body;

    if (!_id) return res.status(401).json({ error: 'Unauthorized' });
    if (!themeId) return res.status(400).json({ error: 'Theme ID is required' });

    // 1. Find the theme globally to get price and status
    const theme = await Theme.findOne({ id: themeId, isActive: true });
    if (!theme) {
      return res.status(404).json({ error: 'Theme not found or inactive' });
    }

    // 2. Find the user
    const user = await User.findById(_id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // 3. Check if already owned
    if (user.ownedThemeIds.includes(themeId)) {
      return res.status(400).json({ error: 'Theme already purchased' });
    }

    // 4. Check balance
    if (user.balance < theme.price) {
      return res.status(400).json({ error: 'Insufficient balance' });
    }

    // 5. Execute transaction logic
    user.balance -= theme.price;
    user.ownedThemeIds.push(themeId);
    user.activeThemeId = themeId; // Automatically activate on purchase

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Theme purchased and activated successfully',
      activeThemeId: user.activeThemeId,
      ownedThemeIds: user.ownedThemeIds,
      balance: user.balance,
    });
  } catch (error) {
    console.error('Error purchasing theme:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Switch active theme
 * 1. Verifies the user owns the theme
 * 2. Updates user.activeThemeId
 */
export const switchActiveTheme = async (req: AuthRequest, res: Response) => {
  if (!req.db) {
    return res.status(500).json({ error: 'Internal Server Error: DB Context missing' });
  }
  const { User } = req.db;

  try {
    const _id = req.params._id;
    const { themeId } = req.body;

    if (!_id) return res.status(401).json({ error: 'Unauthorized' });
    if (!themeId) return res.status(400).json({ error: 'Theme ID is required' });

    const user = await User.findById(_id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Check if theme is owned
    if (!user.ownedThemeIds.includes(themeId)) {
      return res.status(403).json({
        error: 'Theme not owned. Please purchase it first.',
      });
    }

    // Check if already active
    if (user.activeThemeId === themeId) {
      return res.status(400).json({ error: 'Theme is already active' });
    }

    // Update active theme
    user.activeThemeId = themeId;
    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Theme switched successfully',
      activeThemeId: user.activeThemeId,
    });
  } catch (error) {
    console.error('Error switching theme:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Helper function to purchase a theme programmatically
 */
export const purchaseThemeHelper = async (
  _id: string,
  themeId: string,
  UserModel: Model<any>,
  ThemeModel: Model<any>
) => {
  const [user, theme] = await Promise.all([
    UserModel.findById(_id),
    ThemeModel.findOne({ id: themeId, isActive: true })
  ]);

  if (!user) throw new Error('User not found');
  if (!theme) throw new Error('Theme not found or inactive');
  if (user.ownedThemeIds.includes(themeId)) throw new Error('Theme already owned');
  if (user.balance < theme.price) throw new Error('Insufficient balance');

  user.balance -= theme.price;
  user.ownedThemeIds.push(themeId);
  user.activeThemeId = themeId;

  await user.save();
  return { activeThemeId: user.activeThemeId, balance: user.balance };
};

/**
 * Helper function to switch active theme programmatically
 */
export const switchThemeHelper = async (
  _id: string,
  themeId: string,
  UserModel: Model<any>
) => {
  const user = await UserModel.findById(_id);

  if (!user) throw new Error('User not found');
  if (!user.ownedThemeIds.includes(themeId)) throw new Error('Theme not owned');
  if (user.activeThemeId === themeId) throw new Error('Theme is already active');

  user.activeThemeId = themeId;
  await user.save();

  return user.activeThemeId;
};