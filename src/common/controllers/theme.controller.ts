// @ts-nocheck
import { Request, Response } from 'express';
import { Model } from 'mongoose';

// Extend Request type to include user
interface AuthRequest extends Request {
  user?: {
    _id: string;
    [key: string]: any;
  };
}

export const purchaseTheme = async (req: AuthRequest, res: Response) => {
  // ✅ FIX: Extract User model from request context
  if (!req.db) {
    return res.status(500).json({ error: 'Internal Server Error: DB Context missing' });
  }
  const { User } = req.db;

  try {
    const { themeId, _id } = req.body;

    if (!_id) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (!themeId) {
      return res.status(400).json({ error: 'Theme name is required' });
    }

    const user = await User.findOne({ _id });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Find the theme by id
    const themeIndex = user.themes.findIndex((t) => t.id === themeId);

    if (themeIndex === -1) {
      return res.status(404).json({ error: 'Theme not found' });
    }

    // Check if already purchased
    if (user.themes[themeIndex].purchased) {
      return res.status(400).json({ error: 'Theme already purchased' });
    }

    // FIRST: Deactivate all themes to ensure only one is active
    user.themes.forEach((theme) => {
      theme.active = false;
    });

    // Purchase and activate the theme
    user.themes[themeIndex].purchased = true;
    user.themes[themeIndex].active = true;
    const price = user.themes[themeIndex].price || 0;

    if (price && user.balance < price) {
      return res.status(400).json({ error: 'Insufficient balance' });
    }

    // Deduct balance if price is provided
    if (price) {
      user.balance -= price;
    }

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Theme purchased and activated successfully',
      theme: user.themes[themeIndex],
      balance: user.balance,
    });
  } catch (error) {
    console.error('Error purchasing theme:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const switchActiveTheme = async (req: AuthRequest, res: Response) => {
  // ✅ FIX: Extract User model from request context
  if (!req.db) {
    return res.status(500).json({ error: 'Internal Server Error: DB Context missing' });
  }
  const { User } = req.db;

  try {
    const _id = req.params._id;
    const { themeId } = req.body;

    if (!_id) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (!themeId) {
      return res.status(400).json({ error: 'Theme name is required' });
    }

    const user = await User.findOne({ _id });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Find the theme by id
    const themeIndex = user.themes.findIndex((t) => t.id === themeId);

    if (themeIndex === -1) {
      return res.status(404).json({ error: 'Theme not found' });
    }

    // Check if theme is purchased
    if (!user.themes[themeIndex].purchased) {
      return res.status(403).json({
        error: 'Theme not purchased. Please purchase it first.',
      });
    }

    // FIRST: Deactivate all themes to ensure only one is active
    // Do this BEFORE checking if theme is already active
    const wasActive = user.themes[themeIndex].active;

    user.themes.forEach((theme) => {
      theme.active = false;
    });

    // Check if theme was already active (after ensuring data integrity)
    if (wasActive) {
      // Reactivate it since we just deactivated everything
      user.themes[themeIndex].active = true;
      await user.save();
      return res.status(400).json({ error: 'Theme is already active' });
    }

    // Activate the selected theme
    user.themes[themeIndex].active = true;

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Theme switched successfully',
      theme: user.themes[themeIndex],
    });
  } catch (error) {
    console.error('Error switching theme:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};


/**
 * Helper function to purchase a theme programmatically
 * ✅ UPDATED: Requires UserModel injection
 */
export const purchaseThemeHelper = async (
  _id: string,
  themeId: string,
  price: number | undefined,
  UserModel: Model<any>
) => {
  const user = await UserModel.findOne({ _id });

  if (!user) {
    return;
  }

  const themeIndex = user.themes.findIndex((t) => t.id === themeId);

  if (themeIndex === -1) {
    throw new Error('Theme not found');
  }

  if (user.themes[themeIndex].purchased) {
    throw new Error('Theme already purchased');
  }

  if (price && user.balance < price) {
    throw new Error('Insufficient balance');
  }

  // FIRST: Deactivate all themes to ensure only one is active
  user.themes.forEach((theme) => {
    theme.active = false;
  });

  // Purchase and activate
  user.themes[themeIndex].purchased = true;
  user.themes[themeIndex].active = true;

  if (price) {
    user.balance -= price;
  }

  await user.save();

  return user.themes[themeIndex];
};

/**
 * Helper function to switch active theme programmatically
 * ✅ UPDATED: Requires UserModel injection
 */
export const switchThemeHelper = async (
  _id: string,
  themeId: string,
  UserModel: Model<any>
) => {
  const user = await UserModel.findOne({ _id });

  if (!user) {
    throw new Error('User not found');
  }

  const themeIndex = user.themes.findIndex((t) => t.id === themeId);

  if (themeIndex === -1) {
    throw new Error('Theme not found');
  }

  if (!user.themes[themeIndex].purchased) {
    throw new Error('Theme not purchased');
  }

  // FIRST: Check if already active before deactivating
  const wasActive = user.themes[themeIndex].active;

  // Deactivate all themes to ensure only one is active
  user.themes.forEach((theme) => {
    theme.active = false;
  });

  if (wasActive) {
    // Reactivate it since we just deactivated everything
    user.themes[themeIndex].active = true;
    await user.save();
    throw new Error('Theme is already active');
  }

  // Activate selected theme
  user.themes[themeIndex].active = true;

  await user.save();

  return user.themes[themeIndex];
};