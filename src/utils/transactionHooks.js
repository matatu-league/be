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
        points += 30;
      } else if (amount >= 5000) {
        points += 20;
      } else if (amount >= 2000) {
        points += 10;
      } else if (amount >= 1000) {
        points += 5;
      }
    }

    // Find and update transaction status to SUCCESS
    const transaction = await Transaction.findOneAndUpdate(
      { transactionId },
      { status: 'SUCCESS', provider },
      { new: true },
    );

    if (!transaction) {
      throw new Error('Transaction not found');
    }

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

/**
 * Process successful withdrawal
 */
export const withdrawalApi = async ({
  amount,
  provider,
  transactionId,
  metadata = {},
}) => {
  try {
    // Find and update transaction status to SUCCESS
    const transaction = await Transaction.findOneAndUpdate(
      { transactionId },
      { status: 'SUCCESS', provider },
      { new: true },
    );

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    // Verify user has sufficient balance (this should have been checked earlier, but double-check)
    const user = await User.findOne({ uid: transaction.userUID });

    if (!user) {
      throw new Error('User not found');
    }

    if (user.balance < amount) {
      // Mark transaction as failed due to insufficient balance
      await Transaction.findOneAndUpdate(
        { transactionId },
        { 
          status: 'FAILED',
          description: 'Insufficient balance'
        }
      );
      throw new Error('Insufficient balance for withdrawal');
    }

    // Deduct amount from user's balance
    // const updatedUser = await User.findOneAndUpdate(
    //   { uid: transaction.userUID },
    //   {
    //     $inc: {
    //       balance: -amount, // Subtract the withdrawal amount
    //     },
    //   },
    //   { new: true },
    // );

    return {
      ...transaction.toObject(),
      userUID: transaction.userUID,
      // newBalance: updatedUser.balance,
    };
  } catch (error) {
    console.error('Withdrawal processing error:', error);

    // Mark transaction as failed
    await Transaction.findOneAndUpdate(
      { transactionId }, 
      { status: 'FAILED' }
    );

    throw error;
  }
};

/**
 * Process failed withdrawal - refund balance if it was already deducted
 */
export const withdrawalFailed = async ({ transactionId, provider, message }) => {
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

    // If balance was already deducted (transaction was in PENDING state with balance deducted),
    // we should refund it. This would depend on your workflow.
    // For safety, you might want to check if the transaction had a "balanceDeducted" flag

    // Optional: Refund logic if needed
    // if (transaction.balanceDeducted) {
    //   await User.findOneAndUpdate(
    //     { uid: transaction.userUID },
    //     { $inc: { balance: transaction.amount } }
    //   );
    // }

    return {
      ...transaction.toObject(),
      userUID: transaction.userUID,
    };
  } catch (error) {
    console.error('Withdrawal failure update error:', error);
    throw error;
  }
};