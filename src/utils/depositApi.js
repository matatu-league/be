import Transaction from '../models/Transaction';
import User from '../models/User';

export const depositApi = async ({
  amount,
  provider,
  transactionId,
  type = 'DEPOSIT',
  metadata = {},
}) => {
  try {
    // Calculate points based on deposit amount (only for regular deposits)
    let points = 0;

    if (type === 'DEPOSIT') {
      points = 1;

      // Additional points for larger deposits
      if (amount >= 10000) {
        points += 10;
      } else if (amount >= 5000) {
        points += 5;
      } else if (amount >= 2000) {
        points += 2;
      } else if (amount >= 1000) {
        points += 1;
      }
    }
    console.log('===YYYY==', transactionId);

    // Find and update transaction status to SUCCESS
    const transaction = await Transaction.findOneAndUpdate(
      { transactionId },
      { status: 'SUCCESS', provider },
      { new: true },
    );

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    // Handle different transaction types
    if (type === 'THEME_PURCHASE') {
      // Handle theme purchase using transaction amount to identify theme
      const user = await User.findOne({ uid: transaction.userUID });

      if (!user) {
        throw new Error('User not found');
      }

      // Find the theme by matching the transaction amount with theme price
      const themeIndex = user.themes.findIndex(
        (t) => t.id === transaction.meta.themeId,
      );

      if (themeIndex === -1) {
        throw new Error(`No theme found with price ${amount}`);
      }

      const theme = user.themes[themeIndex];

      // Check if theme is already purchased
      if (theme.purchased) {
        throw new Error('Theme already purchased');
      }

      // Deactivate all other themes
      user.themes.forEach((t) => {
        t.active = false;
      });

      // Purchase and activate the theme (no balance deduction)
      user.themes[themeIndex].purchased = true;
      user.themes[themeIndex].active = true;

      await user.save();

      return {
        ...transaction.toObject(),
        userUID: transaction.userUID,
        themeData: {
          themeId: theme.id,
          themeName: theme.name,
          themePrice: theme.price,
          purchased: true,
          active: true,
        },
        balance: user.balance,
      };
    } else {
      // Regular deposit - update balance and points
      const user = await User.findOneAndUpdate(
        { uid: transaction.userUID },
        {
          $inc: {
            balance: amount,
            points: points,
          },
        },
        { new: true },
      );

      if (!user) {
        throw new Error('User not found');
      }

      return {
        ...transaction.toObject(),
        userUID: transaction.userUID,
        newBalance: user.balance,
        pointsEarned: points,
      };
    }
  } catch (error) {
    console.error('Deposit processing error:', error);

    // Mark transaction as failed
    await Transaction.findOneAndUpdate({ transactionId }, { status: 'FAILED' });

    throw error;
  }
};

export const depositFailed = async ({ transactionId, provider, message }) => {
  try {
    const transaction = await Transaction.findOneAndUpdate(
      { transactionId },
      {
        status: 'FAILED',
        provider,
        description: message || transaction?.description,
      },
      { new: true },
    ).populate('user');

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    return {
      ...transaction.toObject(),
      userUID: transaction.userUID,
    };
  } catch (error) {
    console.error('Transaction failure update error:', error);
    throw error;
  }
};
