import {
  getAccessToken,
  mobileMoneyPayment,
  sendPayment,
} from '../utils/payments';
import { WebSocketMessageType } from '../types/messageTypes';
import User from '../models/User';
import Referral from '../models/Referral';
import { sendTransactionNotification } from '../firebase/notifications';
import axios from 'axios';
import Transaction from '../models/Transaction';
import {
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
} from '../utils/transactionHooks';
import { sendToClient, clients } from '../websocket/wsUtil';

export const processDeposit = async (req, res) => {
  try {
    const { _id, amount, phoneNumber } = req.body;

    // Build payment options dynamically
    const paymentOptions = {
      amount,
    };

    const data = await mobileMoneyPayment(
      {
        _id,
        phoneNumber,
      },
      paymentOptions,
    );

    return res.status(200).send({ status: 200, data });
  } catch (error) {
    console.warn('Payment processing error:', error.message);

    return res.status(422).send({
      status: 422,
      error: 'Unable to process your transaction',
    });
  }
};

export const withdrawMoney = async (req, res) => {
  try {
    const { amount } = req.body;

    const data = await sendPayment(req.user._id, {
      amount,
    });
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    return res
      .status(422)
      .send({ status: 422, error: 'Unable to process your transaction' });
  }
};

export const checkBalance = async (req, res) => {
  try {
    const { amount } = req.body;

    const data = await sendPayment(req.user._id, {
      amount,
    });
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
      console.log(`⚠️ Webhook received for already processed transaction ${customer_reference} - Status: ${transaction.status}`);
      return res.status(200).send('Transaction already processed');
    }

    const transactionType = transaction.type; // 'DEPOSIT' or 'WITHDRAW'
    const userID = transaction.userID;

    if (status.toLowerCase() === 'success') {
      let result;
      let wsMessage;
      let fbMessage;

      // Handle based on transaction type
      if (transactionType === 'WITHDRAW') {
        // Process withdrawal
        result = await withdrawalApi({
          amount,
          provider,
          transactionId: customer_reference,
        });

        // If already processed by another webhook, skip notifications
        if (result.alreadyProcessed) {
          console.log(`⚠️ Withdrawal ${customer_reference} already processed, skipping notifications`);
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for withdrawal success
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          transactionType: 'WITHDRAW',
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
        });

        // If already processed by another webhook, skip notifications
        if (result.alreadyProcessed) {
          console.log(`⚠️ Deposit ${customer_reference} already processed, skipping notifications`);
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for deposit success
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          transactionType: 'DEPOSIT',
          amount,
          transactionId: customer_reference,
          timestamp: new Date().toISOString(),
          message: `You have added UGX ${amount.toLocaleString()} to your Matatu Wallet`,
          title: "You've got money!",
          data: {
            type: 'deposit',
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

      console.log('======ccc', userID, fbMessage);

      // Always send Firebase notification (for push notifications)
      await sendTransactionNotification(userID, fbMessage);
    } else {
      // Handle failed transactions
      let failureResult;
      let wsMessage;
      let fbMessage;

      if (transactionType === 'WITHDRAW') {
        failureResult = await withdrawalFailed({
          transactionId: customer_reference,
          message,
          provider,
        });

        // If already processed by another webhook, skip notifications
        if (failureResult.alreadyProcessed) {
          console.log(`⚠️ Withdrawal failure ${customer_reference} already processed, skipping notifications`);
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for withdrawal failure
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionType: 'WITHDRAW',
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
        });

        // If already processed by another webhook, skip notifications
        if (failureResult.alreadyProcessed) {
          console.log(`⚠️ Deposit failure ${customer_reference} already processed, skipping notifications`);
          return res.status(200).send('Transaction already processed');
        }

        // WebSocket message for deposit failure
        wsMessage = {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionType: 'DEPOSIT',
          transactionId: customer_reference,
          reason: message,
          timestamp: new Date().toISOString(),
          message: 'Your payment didnt go through. Try again.',
          title: 'Deposit Failed!',
          data: {
            type: 'deposit',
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

      // Always send Firebase notification
      await sendTransactionNotification(userID, fbMessage);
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
          await sendTransactionNotification(transaction.userID, errorMessage);
        }
      } catch (notificationError) {
        console.error('Error sending error notification:', notificationError);
      }
    }

    res.status(500).send('Internal Server Error');
  }
};