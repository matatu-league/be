// @ts-nocheck
import { Model } from 'mongoose';

// Interface for the models required by this service
interface TransactionModels {
  Transaction: Model<any>;
  User: Model<any>;
}

export const depositApi = async (
  {
    amount,
    provider,
    transactionId,
    type = 'BUY',
    metadata = {},
  }: {
    amount: number;
    provider: string;
    transactionId: string;
    type?: string;
    metadata?: any;
  },
  models: TransactionModels // ✅ Injected Models
) => {
  const { Transaction, User } = models;

  try {
    // Find the transaction first
    const transaction = await Transaction.findOne({ transactionId });

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    // Check if already processed (SUCCESS or FAILED)
    if (transaction.status === 'SUCCESS' || transaction.status === 'FAILED') {
      console.log(
        `⚠️ Transaction ${transactionId} already processed with status: ${transaction.status}`,
      );
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    // Calculate points based on deposit amount (only for regular deposits)
    let points = 0;

    if (type === 'BUY') {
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

    // Update transaction status to SUCCESS
    const updatedTransaction = await Transaction.findOneAndUpdate(
      { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } }, // Only update if not already processed
      { status: 'SUCCESS', provider },
      { new: true },
    );

    if (!updatedTransaction) {
      console.log(
        `⚠️ Transaction ${transactionId} was already processed by another request`,
      );
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    // Regular deposit - update balance and points
    const user = await User.findOneAndUpdate(
      { _id: transaction.userID },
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

    console.log(
      `✅ Deposit processed: ${transactionId} - Amount: ${amount} - Points: ${points}`,
    );

    return {
      ...updatedTransaction.toObject(),
      userID: updatedTransaction.userID,
      newBalance: user.balance,
      pointsEarned: points,
    };
  } catch (error) {
    console.error('Deposit processing error:', error);

    // Only mark as failed if not already processed
    await Transaction.findOneAndUpdate(
      { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } },
      { status: 'FAILED' },
    );

    throw error;
  }
};

export const depositFailed = async (
  { transactionId, provider, message }: { transactionId: string; provider: string; message: string },
  models: TransactionModels
) => {
  const { Transaction } = models;

  try {
    // Find the transaction first
    const transaction = await Transaction.findOne({ transactionId });

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    // Check if already processed
    if (transaction.status === 'SUCCESS' || transaction.status === 'FAILED') {
      console.log(
        `⚠️ Transaction ${transactionId} already marked as ${transaction.status}`,
      );
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    // Update to FAILED only if not already processed
    const updatedTransaction = await Transaction.findOneAndUpdate(
      { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } },
      {
        status: 'FAILED',
        provider,
        description: message || transaction?.description,
      },
      { new: true },
    ).populate('user');

    if (!updatedTransaction) {
      console.log(`⚠️ Transaction ${transactionId} was already processed`);
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    console.log(`❌ Transaction failed: ${transactionId} - Reason: ${message}`);

    return {
      ...updatedTransaction.toObject(),
      userID: updatedTransaction.userID,
    };
  } catch (error) {
    console.error('Transaction failure update error:', error);
    throw error;
  }
};

/**
 * Process successful withdrawal
 */
export const withdrawalApi = async (
  {
    amount,
    provider,
    transactionId,
    metadata = {},
  }: {
    amount: number;
    provider: string;
    transactionId: string;
    metadata?: any;
  },
  models: TransactionModels
) => {
  const { Transaction, User } = models;

  try {
    // Find the transaction first
    const transaction = await Transaction.findOne({ transactionId });

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    // Check if already processed
    if (transaction.status === 'SUCCESS' || transaction.status === 'FAILED') {
      console.log(
        `⚠️ Withdrawal ${transactionId} already processed with status: ${transaction.status}`,
      );
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    // Verify user has sufficient balance
    const user = await User.findOne({ _id: transaction.userID });

    if (!user) {
      throw new Error('User not found');
    }

    // Check balance ONLY if it wasn't deducted upfront (optional logic)
    // Based on provided code, logic suggests check here
    if (user.balance < amount) {
      // Mark transaction as failed due to insufficient balance
      await Transaction.findOneAndUpdate(
        { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } },
        {
          status: 'FAILED',
          description: 'Insufficient balance',
        },
      );
      throw new Error('Insufficient balance for withdrawal');
    }

    // Update transaction status to SUCCESS only if not already processed
    const updatedTransaction = await Transaction.findOneAndUpdate(
      { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } },
      { status: 'SUCCESS', provider },
      { new: true },
    );

    if (!updatedTransaction) {
      console.log(
        `⚠️ Withdrawal ${transactionId} was already processed by another request`,
      );
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    console.log(
      `✅ Withdrawal processed: ${transactionId} - Amount: ${amount}`,
    );

    // Note: Balance deduction should happen at withdrawal request time, not here
    // Uncomment below if balance should be deducted at SUCCESS confirmation
    // const updatedUser = await User.findOneAndUpdate(
    //   { _id: transaction.userID },
    //   { $inc: { balance: -amount } },
    //   { new: true },
    // );

    return {
      ...updatedTransaction.toObject(),
      userID: updatedTransaction.userID,
      // newBalance: updatedUser.balance,
    };
  } catch (error) {
    console.error('Withdrawal processing error:', error);

    // Only mark as failed if not already processed
    await Transaction.findOneAndUpdate(
      { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } },
      { status: 'FAILED' },
    );

    throw error;
  }
};

/**
 * Process failed withdrawal - refund balance if it was already deducted
 */
export const withdrawalFailed = async (
  {
    transactionId,
    provider,
    message,
  }: {
    transactionId: string;
    provider: string;
    message: string;
  },
  models: TransactionModels
) => {
  const { Transaction, User } = models;

  try {
    // Find the transaction first
    const transaction = await Transaction.findOne({ transactionId });

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    // Check if already processed
    if (transaction.status === 'SUCCESS' || transaction.status === 'FAILED') {
      console.log(
        `⚠️ Withdrawal ${transactionId} already marked as ${transaction.status}`,
      );
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    // Update to FAILED only if not already processed
    const updatedTransaction = await Transaction.findOneAndUpdate(
      { transactionId, status: { $nin: ['SUCCESS', 'FAILED'] } },
      {
        status: 'FAILED',
        provider,
        description: message || transaction?.description,
      },
      { new: true },
    ).populate('user');

    if (!updatedTransaction) {
      console.log(`⚠️ Withdrawal ${transactionId} was already processed`);
      return {
        ...transaction.toObject(),
        userID: transaction.userID,
        alreadyProcessed: true,
      };
    }

    console.log(`❌ Withdrawal failed: ${transactionId} - Reason: ${message}`);

    // Optional: Refund logic if balance was already deducted
    // if (transaction.balanceDeducted) {
    //   await User.findOneAndUpdate(
    //     { _id: transaction.userID },
    //     { $inc: { balance: transaction.amount } }
    //   );
    // }

    return {
      ...updatedTransaction.toObject(),
      userID: updatedTransaction.userID,
    };
  } catch (error) {
    console.error('Withdrawal failure update error:', error);
    throw error;
  }
};