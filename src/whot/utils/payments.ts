// @ts-nocheck
import axios from 'axios';
import { Model } from 'mongoose';

// ============================================================================
// CONSTANTS
// ============================================================================

const BASE_URL = 'https://payments.relworx.com/api/mobile-money';
const CURRENCY = 'UGX';

const TRANSACTION_TYPES = {
  DEPOSIT: 'BUY',
  SELL: 'SELL',       // ✅ UPDATED
  TRANSFER: 'TRANSFER',
  PAYMENT: 'PAYMENT',
};

// Interface for models
interface PaymentModels {
  User: Model<any>;
  Transaction: Model<any>;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Format phone number to international format
 */
const formatMsisdn = (phone) => {
  if (!phone) return null;
  if (phone.startsWith('+')) return phone;
  if (phone.startsWith('0')) return `+256${phone.slice(1)}`;
  return phone;
};

/**
 * Generate random transaction ID
 */
const generateTransactionId = (length = 32) => {
  const characters =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
};

/**
 * Create API headers
 * ✅ Access env var inside function to ensure it is loaded
 */
const getApiHeaders = () => {
  const apiKey = process.env.REL_API_KEY;
  if (!apiKey) {
    console.warn('⚠️ REL_API_KEY is missing from environment variables');
  }

  return {
    'Content-Type': 'application/json',
    Accept: 'application/vnd.relworx.v2',
    Authorization: `Bearer ${apiKey}`,
  };
};

/**
 * Create pending transaction record
 */
const createPendingTransaction = async (data, TransactionModel) => {
  return await TransactionModel.create({
    transactionId: data.transactionId,
    userID: data.userID,
    msisdn: data.msisdn,
    amount: data.amount,
    meta: data.meta || {},
    currency: CURRENCY,
    status: 'PENDING',
    type: data.type,
    user: data.userID,
  });
};

/**
 * Update transaction status
 */
const updateTransactionStatus = async (
  transactionId,
  status,
  additionalData = {},
  TransactionModel
) => {
  return await TransactionModel.findOneAndUpdate(
    { transactionId },
    { status, ...additionalData },
    { new: true },
  );
};

// ============================================================================
// VALIDATION
// ============================================================================

/**
 * Validate phone number with payment provider
 */
export const validatePhone = async (msisdn) => {
  try {
    const response = await axios.post(
      `${BASE_URL}/validate`,
      { msisdn },
      { headers: getApiHeaders() },
    );
    return response.data;
  } catch (error) {
    console.error('Phone validation error:', error.message);
    throw new Error(error.response?.data?.message || 'Phone validation failed');
  }
};

// ============================================================================
// PAYMENT OPERATIONS
// ============================================================================

/**
 * Request payment from user (Mobile Money Deposit)
 * User pays money into the system
 */
export const mobileMoneyPayment = async (
  user,
  { amount, type = TRANSACTION_TYPES.DEPOSIT, meta = {} },
  models: PaymentModels 
) => {
  const { Transaction } = models;
  const transactionId = generateTransactionId();

  // ✅ Access env var here
  const accountNo = process.env.REL_ACCOUNT_NO;
  if (!accountNo) throw new Error("REL_ACCOUNT_NO is not defined in env");

  try {
    // Validate user
    if (!user || !user.phoneNumber) {
      throw new Error('Invalid user data');
    }

    const msisdn = formatMsisdn(user.phoneNumber);
    if (!msisdn) {
      throw new Error('Invalid phone number');
    }

    // Create pending transaction
    await createPendingTransaction({
      transactionId,
      userID: user._id?.toString(),
      msisdn,
      amount,
      meta,
      type: 'BUY',
    }, Transaction);

    // Request payment from mobile money
    const response = await axios.post(
      `${BASE_URL}/request-payment`,
      {
        account_no: accountNo, // Use the local variable
        reference: transactionId,
        msisdn,
        currency: CURRENCY,
        amount,
        description: meta.description || 'Payment Request',
      },
      { headers: getApiHeaders() },
    );

    return {
      ...response.data,
      transactionId,
      user: {
        _id: user._id,
        accountId: user.accountId,
      },
    };
  } catch (error) {
    console.error(
      'Mobile money payment error:',
      error.response?.data || error.message,
    );

    // Mark transaction as failed
    if (transactionId) {
      await updateTransactionStatus(transactionId, 'FAILED', {}, Transaction);
    }

    throw new Error(error.response?.data?.message || 'Payment request failed');
  }
};

/**
 * Send payment to user (Mobile Money Withdrawal/Sell)
 * System sends money to user's mobile money account
 */
export const sendPayment = async (
  userID,
  {
    amount,
    phoneNumber,
    description = 'Send Payment',
    type = TRANSACTION_TYPES.SELL, // ✅ UPDATED DEFAULT
    meta = {},
  },
  models: PaymentModels
) => {
  const { User, Transaction } = models;
  const transactionId = generateTransactionId();

  // ✅ Access env var here
  const accountNo = process.env.REL_ACCOUNT_NO;
  if (!accountNo) throw new Error("REL_ACCOUNT_NO is not defined in env");

  try {
    // Fetch user using injected model
    const user = await User.findOne({ _id: userID });
    if (!user) {
      throw new Error('User not found');
    }

    // Check sufficient balance
    if ((user.balance || 0) < amount) {
      throw new Error('Insufficient balance');
    }

    // Format phone number
    const msisdn = formatMsisdn(
      phoneNumber || user.phoneNumber || '0766389284',
    );
    if (!msisdn) {
      throw new Error('Invalid phone number');
    }

    // Create pending transaction
    await createPendingTransaction({
      transactionId,
      userID: user._id?.toString(),
      msisdn,
      amount,
      meta: { ...meta, description },
      type: 'SELL', // ✅ UPDATED TYPE
    }, Transaction);

    // Send payment via mobile money
    const response = await axios.post(
      `${BASE_URL}/send-payment`,
      {
        account_no: accountNo, // Use the local variable
        reference: transactionId,
        msisdn,
        currency: CURRENCY,
        amount,
        description,
      },
      { headers: getApiHeaders() },
    );

    // Deduct balance after successful payment using injected model
    await User.findOneAndUpdate(
      { _id: userID },
      { $inc: { balance: -amount } },
      { new: true },
    );

    // Update transaction status
    await updateTransactionStatus(transactionId, 'COMPLETED', {}, Transaction);

    return {
      ...response.data,
      transactionId,
    };
  } catch (error) {
    console.error('Send payment error:', error.response?.data || error.message);

    // Mark transaction as failed
    if (transactionId) {
      await updateTransactionStatus(transactionId, 'FAILED', {}, Transaction);
    }

    throw new Error(error.response?.data?.message || 'Send payment failed');
  }
};

// ============================================================================
// FLUTTERWAVE TOKEN MANAGEMENT
// ============================================================================

let cachedToken = null;
let tokenExpiry = null;

/**
 * Get Flutterwave access token with caching
 */
export const getAccessToken = async () => {
  // Return cached token if still valid
  if (cachedToken && tokenExpiry && Date.now() < tokenExpiry) {
    return cachedToken;
  }

  // ✅ Env vars are accessed here at runtime, so they will be defined
  const flwUrl = process.env.FLW_IDP_URL;
  const flwClientId = process.env.FLW_CLIENT_ID;
  const flwClientSecret = process.env.FLW_CLIENT_SECRET;

  if (!flwUrl || !flwClientId || !flwClientSecret) {
    throw new Error("Missing Flutterwave Environment Variables");
  }

  try {
    const response = await axios.post(
      flwUrl,
      new URLSearchParams({
        client_id: flwClientId,
        client_secret: flwClientSecret,
        grant_type: 'client_credentials',
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
    );

    const { access_token, expires_in } = response.data;

    // Cache token with 5 second buffer before expiry
    cachedToken = access_token;
    tokenExpiry = Date.now() + expires_in * 1000 - 5000;

    return cachedToken;
  } catch (error) {
    console.error(
      'Flutterwave token error:',
      error.response?.data || error.message,
    );
    throw new Error('Could not fetch access token');
  }
};

// ============================================================================
// EXPORTS
// ============================================================================

export default {
  validatePhone,
  mobileMoneyPayment,
  sendPayment,
  getAccessToken,
  TRANSACTION_TYPES,
};