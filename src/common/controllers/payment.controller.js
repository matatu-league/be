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

export const processDeposit = async (req, res) => {
  // ✅ FIX: Use req.db models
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
  try {
    const { _id, amount, phoneNumber } = req.body;

    // ✅ Pass req.db models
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
  // ✅ FIX: Extract models from request context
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
    // ✅ Use injected Transaction model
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
        // ✅ Pass req.db models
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
        // ✅ Pass req.db models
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
      // ✅ Pass User model to notification service
      await sendTransactionNotification(userID, fbMessage, User);
    } else {
      // Handle failed transactions
      let failureResult;
      let wsMessage;
      let fbMessage;

      if (transactionType === 'SELL') {
        // ✅ Pass req.db models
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
        // ✅ Pass req.db models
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
      // ✅ Pass User model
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
        // ✅ Use injected Transaction model
        const transaction = await Transaction.findOne({
          transactionId: customer_reference,
        });

        if (transaction?.userID) {
          // Send WS
          const client = clients.get(String(transaction.userID));
          if (client) sendToClient(client, errorMessage);

          // ✅ Pass User model
          await sendTransactionNotification(transaction.userID, errorMessage, User);
        }
      } catch (notificationError) {
        console.error('Error sending error notification:', notificationError);
      }
    }

    res.status(500).send('Internal Server Error');
  }
};