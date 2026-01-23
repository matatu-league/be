// @ts-nocheck
import {
  getAccessToken,
  mobileMoneyPayment,
  sendPayment,
} from '@matatu/utils/payments';
import { WebSocketMessageType } from '../types/messageTypes';
import { sendTransactionNotification } from '../firebase/notifications';
import axios from 'axios';
import {
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
} from '@matatu/utils/transactionHooks';
import { sendToClient, clients } from '@matatu/websocket/wsUtil';

// Configuration
const MAX_DAILY_WITHDRAWAL = 30000;

export const processDeposit = async (req, res) => {
  // ✅ Extract models from request context
  const { User, Transaction } = req.db;

  try {
    const { _id, amount, phoneNumber } = req.body;

    // 1. Resolve Phone Number
    // If phoneNumber is not in the request, fetch it from the DB
    let targetPhoneNumber = phoneNumber;
    
    if (!targetPhoneNumber && _id) {
        const userDoc = await User.findById(_id);
        if (userDoc) {
            targetPhoneNumber = userDoc.phoneNumber;
        }
    }

    if (!targetPhoneNumber) {
        return res.status(422).send({ status: 422, error: 'Phone number is required' });
    }

    // Build payment options dynamically
    const paymentOptions = {
      amount,
    };

    // ✅ Pass req.db models to payment service
    const data = await mobileMoneyPayment(
      {
        _id,
        phoneNumber: targetPhoneNumber, // ✅ Use the resolved phone number
      },
      paymentOptions,
      req.db // Passing injected models
    );

    return res.status(200).send({ status: 200, data });
  } catch (error) {
    console.warn('Payment processing error:', error.message);

    return res.status(422).send({
      status: 422,
      error: error.message || 'Unable to process your transaction',
    });
  }
};

export const withdrawMoney = async (req, res) => {
  // ✅ Added Prize to injected models
  const { User, Transaction, Prize } = req.db;

  try {
    const { _id, amount, phoneNumber } = req.body;

    // 1. Fetch User
    const user = await User.findById(_id);
    if (!user) {
      return res.status(404).send({ status: 404, error: 'User not found' });
    }

    // 0. Security Check: Is User Blocked?
    if (user.isBlocked) {
      return res.status(403).send({ 
        status: 403, 
        error: 'Account blocked due to suspicious activity. Contact support.' 
      });
    }

    // 2. PRIMARY CHECK: Wallet Balance (Before anything else)
    if (user.balance < amount) {
      return res.status(422).send({ 
        status: 422, 
        error: 'Insufficient wallet balance' 
      });
    }

    // 3. SCAM DETECTION: Descending Amounts Logic
    // Fetch the last 2 withdrawal attempts (SELL) for this user, sorted by most recent
    const lastTransactions = await Transaction.find({
      userID: _id,
      type: 'SELL'
    })
    .sort({ createdAt: -1 })
    .limit(2);

    // We need at least 2 previous transactions to compare with the current one (making 3 total)
    if (lastTransactions.length === 2) {
      const last1 = lastTransactions[0]; // Most recent
      const last2 = lastTransactions[1]; // One before that

      // Check pattern: Last2 > Last1 > Current Request (Descending Order)
      // This detects users trying to guess their max withdrawable amount or draining accounts
      if (last2.amount > last1.amount && last1.amount > amount) {
        
        console.warn(`Scam detected for user ${_id}: Descending withdrawal amounts (${last2.amount} -> ${last1.amount} -> ${amount})`);

        // Block the user
        await User.findByIdAndUpdate(_id, { isBlocked: true });

        return res.status(403).send({
          status: 403,
          error: 'Suspicious transaction pattern detected. Your account has been temporarily blocked.'
        });
      }
    }

    // 4. DYNAMIC DAILY LIMIT CHECK
    const now = new Date();
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);

    // Start with default limit
    let effectiveDailyLimit = MAX_DAILY_WITHDRAWAL;

    // Check if today is Sunday (0 = Sunday)
    if (now.getDay() === 0) {
      try {
        // Fetch the prize configuration
        const prizeConfig = await Prize.findOne();
        
        if (prizeConfig && prizeConfig.rewards && prizeConfig.rewards.length > 0) {
          // Find the maximum coin reward available in the prizes
          const maxPrizeCoin = Math.max(...prizeConfig.rewards.map(r => r.coins || 0));
          
          // If the prize amount is higher than default limit, increase the limit for Sunday
          if (maxPrizeCoin > effectiveDailyLimit) {
            effectiveDailyLimit = maxPrizeCoin;
          }
        }
      } catch (err) {
        console.error("Error fetching Prize configuration for Sunday limit:", err);
        // Continue with default limit if Prize fetch fails
      }
    }

    // Calculate total successful withdrawals for today
    const dailyStats = await Transaction.aggregate([
      {
        $match: {
          userID: user._id, // Ensure ObjectId matching
          type: 'SELL',     // Only withdrawals
          status: 'SUCCESS', // Only successful ones
          createdAt: { $gte: startOfDay }
        }
      },
      {
        $group: {
          _id: null,
          totalWithdrawn: { $sum: '$amount' }
        }
      }
    ]);

    const totalWithdrawnToday = dailyStats[0]?.totalWithdrawn || 0;
    const remainingLimit = effectiveDailyLimit - totalWithdrawnToday;

    // Check if current request exceeds remaining limit
    if (amount > remainingLimit) {
      if (remainingLimit <= 0) {
        return res.status(422).send({ 
          status: 422, 
          error: `Daily withdrawal limit of ${effectiveDailyLimit} reached. Please try again tomorrow.` 
        });
      }
      
      return res.status(422).send({ 
        status: 422, 
        error: `Daily limit exceeded. You can only withdraw ${remainingLimit} more today.` 
      });
    }

    // 5. Proceed with Payment
    const data = await sendPayment(
      _id,
      {
        amount,
        phoneNumber,
      },
      req.db
    );
    return res.status(200).send({ status: 200, data });

  } catch (error) {
    console.error("Withdrawal Error:", error);
    return res
      .status(422)
      .send({ status: 422, error: error.message || 'Unable to process your transaction' });
  }
};

export const checkBalance = async (req, res) => {
  try {
    const { amount } = req.body;

    // ✅ Pass req.db models
    const data = await sendPayment(
      req.user._id,
      {
        amount,
      },
      req.db
    );
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    return res
      .status(422)
      .send({ status: 422, error: 'Unable to process your transaction' });
  }
};

// Reward configuration
const REWARD_CONFIG = {
  minDeposit: 500, // Minimum deposit amount to trigger referral reward
  referrerReward: 1000, // Amount referrer receives
  refereeBonus: 200, // Bonus amount for the new user (referee)
};

export const handlePaymentWebhook = async (req, res) => {
  // ✅ Check for database context
  if (!req.db) {
    console.error("❌ Critical: req.db missing in webhook handler");
    return res.status(500).send('Database Context Error');
  }
  const { User, Transaction } = req.db;

  const {
    status,
    message,
    customer_reference,
    internal_reference,
    amount,
    provider,
  } = req.body;

  try {
    // First, determine transaction type by checking the transaction record
    const transaction = await Transaction.findOne({
      transactionId: customer_reference,
    });

    if (!transaction) {
      console.error('Transaction not found:', customer_reference);
      return res.status(404).send('Transaction not found');
    }

    // CHECK IF ALREADY PROCESSED - Prevent duplicate webhook processing
    if (transaction.status === 'SUCCESS' || transaction.status === 'FAILED') {
      return res.status(200).send('Transaction already processed');
    }

    const transactionType = transaction.type; // 'BUY' or 'SELL'
    const userID = transaction.userID;

    if (status.toLowerCase() === 'success') {
      let result;
      let wsMessage;
      let fbMessage;

      // Handle based on transaction type
      if (transactionType === 'SELL') {
        // Process withdrawal
        result = await withdrawalApi({
          amount,
          provider,
          transactionId: customer_reference,
        }, req.db);

        // If already processed by another webhook, skip notifications
        if (result.alreadyProcessed) {
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for withdrawal success
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          transactionType: 'SELL',
          amount,
          transactionId: customer_reference,
          timestamp: new Date().toISOString(),
          message: `Withdrawal of UGX ${amount.toLocaleString()} completed successfully`,
          title: 'Withdrawal Successful',
          data: {
            type: 'withdrawal',
            transactionId: customer_reference,
            newBalance: result.newBalance,
          },
        };

        // Firebase notification for withdrawal
        fbMessage = {
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          amount,
          transactionId: customer_reference,
          timestamp: new Date().toISOString(),
          message: `Your withdrawal of UGX ${amount.toLocaleString()} was successful`,
          title: 'Money Sent!',
        };
      } else {
        // Process deposit (default)
        result = await depositApi({
          amount,
          infoMessage: message,
          provider,
          transactionId: customer_reference,
        }, req.db);

        // If already processed by another webhook, skip notifications
        if (result.alreadyProcessed) {
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for deposit success
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          transactionType: 'BUY',
          amount,
          transactionId: customer_reference,
          timestamp: new Date().toISOString(),
          message: `You have added UGX ${amount.toLocaleString()} to your Matatu Wallet`,
          title: "You've got money!",
          data: {
            type: 'buy',
            transactionId: customer_reference,
            newBalance: result.newBalance,
            pointsEarned: result.pointsEarned,
          },
        };

        // Firebase notification for deposit
        fbMessage = {
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          amount,
          transactionId: customer_reference,
          timestamp: new Date().toISOString(),
          message: `You have added UGX ${amount.toLocaleString()} to your Matatu Wallet`,
          title: "You've got money!",
        };
      }
      
      // Send WebSocket notification
      const client = clients.get(String(userID));
      if (client) {
          sendToClient(client, wsMessage);
      }

      // Always send Firebase notification (for push notifications)
      await sendTransactionNotification(userID, fbMessage, User);
    } else {
      // Handle failed transactions
      let failureResult;
      let wsMessage;
      let fbMessage;

      if (transactionType === 'SELL') {
        failureResult = await withdrawalFailed({
          transactionId: customer_reference,
          message,
          provider,
        }, req.db);

        // If already processed by another webhook, skip notifications
        if (failureResult.alreadyProcessed) {
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for withdrawal failure
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionType: 'SELL',
          transactionId: customer_reference,
          reason: message,
          timestamp: new Date().toISOString(),
          message: 'Your withdrawal could not be completed. Please try again.',
          title: 'Withdrawal Failed',
          data: {
            type: 'withdrawal',
            transactionId: customer_reference,
            reason: message,
          },
        };

        // Firebase notification for withdrawal failure
        fbMessage = {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionId: customer_reference,
          reason: message,
          timestamp: new Date().toISOString(),
          message: 'Your withdrawal could not be completed. Please try again.',
          title: 'Withdrawal Failed',
          data: {
            type: 'withdrawal',
            transactionId: customer_reference,
            reason: message,
          },
        };
      } else {
        failureResult = await depositFailed({
          transactionId: customer_reference,
          message,
          provider,
        }, req.db);

        // If already processed by another webhook, skip notifications
        if (failureResult.alreadyProcessed) {
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for deposit failure
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionType: 'BUY',
          transactionId: customer_reference,
          reason: message,
          timestamp: new Date().toISOString(),
          message: 'Your payment didnt go through. Try again.',
          title: 'Deposit Failed!',
          data: {
            type: 'buy',
            transactionId: customer_reference,
            reason: message,
          },
        };

        // Firebase notification for deposit failure
        fbMessage = {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionId: customer_reference,
          reason: message,
          timestamp: new Date().toISOString(),
          message: 'Your payment didnt go through. Try again.',
          title: 'Deposit Failed!',
          data: {
            type: 'transaction',
            transactionId: customer_reference,
            reason: message,
          },
        };
      }

      // Send WebSocket notification
      const client = clients.get(String(userID));
      if (client) {
          sendToClient(client, wsMessage);
      }

      // Always send Firebase notification
      await sendTransactionNotification(userID, fbMessage, User);
    }

    res.status(200).send('OK');
  } catch (error) {
    console.error('Error processing webhook:', error);

    if (customer_reference) {
      const errorMessage = {
        type: WebSocketMessageType.TRANSACTION_FAILED,
        transactionId: customer_reference,
        reason: 'Internal server error processing transaction',
        timestamp: new Date().toISOString(),
        message: 'Internal server error processing your transaction',
        title: 'Transaction Error',
      };

      // Try to send WebSocket notification for error
      try {
        const transaction = await Transaction.findOne({
          transactionId: customer_reference,
        });

        if (transaction?.userID) {
          // Send WS
          const client = clients.get(String(transaction.userID));
          if (client) sendToClient(client, errorMessage);

          // Send Firebase
          await sendTransactionNotification(transaction.userID, errorMessage, User);
        }
      } catch (notificationError) {
        console.error('Error sending error notification:', notificationError);
      }
    }

    res.status(500).send('Internal Server Error');
  }
};
