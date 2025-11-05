import {
  getAccessToken,
  mobileMoneyPayment,
  sendPayment,
} from '../utils/payments';
import { depositApi, depositFailed } from '../utils/depositApi';
import { WebSocketMessageType } from '../types/messageTypes';
import User from '../models/User';
import { sendTransactionNotification } from '../firebase/notifications';
import axios from 'axios';
import { log } from 'console';
import Transaction from '../models/Transaction';

export const processDeposit = async (req, res) => {
  try {
    const { amount, type, themeId } = req.body;

    // Build payment options dynamically
    const paymentOptions = {
      amount,
      type: themeId ? 'THEME_PURCHASE' : type,
      ...(themeId && { meta: { themeId } })
    };

    const data = await mobileMoneyPayment(req.user.uid, paymentOptions);
    
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    console.error('Payment processing error:', error);

    return res.status(422).send({ 
      status: 422, 
      error: 'Unable to process your transaction' 
    });
  }
};

export const withdrawMoney = async (req, res) => {
  try {
    const { amount } = req.body;

    const data = await sendPayment(req.user.uid, {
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

    const data = await sendPayment(req.user.uid, {
      amount,
    });
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    return res
      .status(422)
      .send({ status: 422, error: 'Unable to process your transaction' });
  }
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
    if (status.toLowerCase() === 'success') {
      
      const depositResult = await depositApi({
        amount,
        infoMessage: message,
        provider,
        transactionId: customer_reference,
      });

      if (depositResult?.userUID) {
        // Check if this is a theme purchase
        const isThemePurchase = depositResult.type === 'THEME_PURCHASE';

        if (isThemePurchase) {
          // Send theme purchase notification
          await sendTransactionNotification(depositResult.userUID, {
            type: WebSocketMessageType.TRANSACTION_COMPLETED,
            accountId: depositResult.userUID,
            amount,
            transactionId: customer_reference,
            timestamp: new Date().toISOString(),
            message: `Theme purchased successfully for UGX ${amount.toLocaleString()}`,
            title: 'Theme Unlocked!',
          });
        } else {
          // Send regular deposit notification
          await sendTransactionNotification(depositResult.userUID, {
            type: WebSocketMessageType.TRANSACTION_COMPLETED,
            accountId: depositResult.userUID,
            amount,
            transactionId: customer_reference,
            timestamp: new Date().toISOString(),
            message: `You have added UGX ${amount.toLocaleString()} to your Matatu Wallet`,
            title: `You've got money!`,
          });
        }
      }
    } else {
      const failureResult = await depositFailed({
        transactionId: customer_reference,
        message,
        provider,
      });

      if (failureResult?.userUID) {
        await sendTransactionNotification(failureResult.userUID, {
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
        });
      }
    }

    res.status(200).send('OK');
  } catch (error) {
    console.error('Error processing webhook:', error);

    if (customer_reference) {
      await sendTransactionNotification(customer_reference, {
        type: WebSocketMessageType.TRANSACTION_FAILED,
        transactionId: customer_reference,
        reason: 'Internal server error processing transaction',
        timestamp: new Date().toISOString(),
        message: 'Internal server error processing your transaction',
        title: 'Transaction Error',
      });
    }

    res.status(500).send('Internal Server Error');
  }
};
/**
 * @desc Initiate mobile money transfer via Flutterwave
 * @route POST /api/transfers
 */
export const createTransfer = async (req, res) => {
  try {
    const { amount, email, msisdn } = req.body;

    const user = await User.findOne({ email });
    if (!user) {
      return res
        .status(404)
        .json({ status: 'error', message: 'User not found' });
    }

    const token = await getAccessToken();

    const payload = {
      action: 'instant',
      payment_instruction: {
        source_currency: 'NGN',
        amount: {
          applies_to: 'destination_currency',
          value: amount,
        },
        recipient: {
          name: {
            first: user.username,
            last: user.username,
          },
          mobile_money: {
            network: 'MPS',
            msisdn,
          },
        },
        destination_currency: 'UGX',
      },
      type: 'mobile_money',
      narration: 'UGX MOMO TRANSFER',
      reference: `REF-${Date.now()}`,
    };

    const traceId = `trace-${Date.now()}`;
    const idempotencyKey = `idem-${Date.now()}`;

    // Make API request
    const response = await axios.post(
      `${process.env.FLW_BASE_URL}/direct-transfers`,
      payload,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Trace-Id': traceId,
          'X-Idempotency-Key': idempotencyKey,
        },
      },
    );

    const flutterwaveData = response.data?.data;

    // Create transaction record
    const transaction = new Transaction({
      transactionId: flutterwaveData?.id,
      userUID: user._id.toString(),
      msisdn,
      amount,
      currency: flutterwaveData?.destination_currency || 'UGX',
      provider: flutterwaveData?.recipient?.mobile_money?.network || 'MPS',
      status:
        flutterwaveData?.status === 'NEW' ? 'PENDING' : flutterwaveData?.status,
      type: 'TRANSFER',
      description: payload.narration,
      user: user._id,
    });

    await transaction.save();

    return res.status(200).json({
      status: 'success',
      message: 'Transfer initiated',
      data: flutterwaveData,
      transaction,
    });
  } catch (error) {
    console.error('Transfer Error:', error?.response?.data || error.message);

    return res.status(error?.response?.status || 500).json({
      status: 'error',
      message: error?.response?.data?.message || 'Something went wrong',
      error: error?.response?.data,
    });
  }
};
