// @ts-nocheck
import axios from 'axios';
import { Model } from 'mongoose';

// ============================================================================
// CONSTANTS
// ============================================================================

const API_KEY = 'a6d10c136873fd.e0jfX4fshl9u_YyDvkiiXA';
const ACCOUNT_NO = 'REL30D14C8768';
const BASE_URL = 'https://payments.relworx.com/api/mobile-money';
const CURRENCY = 'UGX';

export const TRANSACTION_TYPES = {
  DEPOSIT: 'BUY',
  WITHDRAWAL: 'WITHDRAWAL',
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

const formatMsisdn = (phone) => {
  if (!phone) return null;
  if (phone.startsWith('+')) return phone;
  if (phone.startsWith('0')) return `+256${phone.slice(1)}`;
  return phone;
};

const generateTransactionId = (length = 32) => {
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
};

const getApiHeaders = () => ({
  'Content-Type': 'application/json',
  Accept: 'application/vnd.relworx.v2',
  Authorization: `Bearer ${API_KEY}`,
});

const getTransactionModel = (models: PaymentModels) => {
  let { Transaction, User } = models || {};
  
  // Fallback: If Transaction is missing but User exists, try to grab it from User's connection
  if (!Transaction && User && User.db) {
    try {
      Transaction = User.db.model('Transaction');
    } catch (e) {
      console.error('❌ Failed to recover Transaction model');
    }
  }
  
  if (!Transaction) throw new Error('CRITICAL: Transaction model is undefined.');
  return Transaction;
};

const createPendingTransaction = async (data, TransactionModel) => {
  if (!TransactionModel) throw new Error("TransactionModel is missing");
  return await TransactionModel.create({
    transactionId: data.transactionId,
    userID: String(data.userID),
    msisdn: data.msisdn,
    amount: data.amount,
    meta: data.meta || {},
    currency: CURRENCY,
    status: 'PENDING',
    type: data.type,
    user: String(data.userID),
  });
};

const updateTransactionStatus = async (transactionId, status, additionalData = {}, TransactionModel) => {
  if (!TransactionModel) throw new Error("TransactionModel is missing");
  return await TransactionModel.findOneAndUpdate(
    { transactionId },
    { status, ...additionalData },
    { new: true },
  );
};

// ============================================================================
// PUBLIC API OPERATIONS
// ============================================================================
const sanitizeUgandanPhoneNumber = (phoneNumber) => {
  // 1. Remove all non-numeric characters
  let cleanNumber = String(phoneNumber).replace(/\D/g, '');

  // 2. Normalize to 256 format
  if (cleanNumber.startsWith('0')) {
    // Convert 07... to 2567...
    cleanNumber = '256' + cleanNumber.substring(1);
  } else if (cleanNumber.length === 9 && (cleanNumber.startsWith('7') || cleanNumber.startsWith('3') || cleanNumber.startsWith('2'))) {
    // Convert 7... to 2567... (handles cases where user omits the 0 or 256)
    cleanNumber = '256' + cleanNumber;
  }
  // If it already starts with 256, we leave it as is for the regex to validate length.

  // 3. Define the Regex
  // Matches 256 followed by valid network codes and exactly 7 digits
  const ugandaRegex = /^256(70|71|72|74|75|76|77|78|79|31|39|20)\d{7}$/;

  console.log('===== Final Clean Number:', cleanNumber);

  // 4. Validate
  if (!ugandaRegex.test(cleanNumber)) {
    throw new Error('Invalid Ugandan phone number or unsupported network prefix.');
  }

  console.log('========', `+${cleanNumber}`);
  

  // 5. Return formatted with '+'
  return `+${cleanNumber}`;
};

export const validatePhone = async (msisdn) => {
  if('+256712345678' === msisdn) return { valid: true, network: 'Test Network' };
  try {
    // Sanitize input BEFORE the API call
    const formattedMsisdn = sanitizeUgandanPhoneNumber(msisdn);

    console.log(`Validating formatted number: ${formattedMsisdn}`);

    const response = await axios.post(
      `${BASE_URL}/validate`, 
      { msisdn: formattedMsisdn }, 
      { headers: getApiHeaders() }
    );
    
    return response.data;

  } catch (error) {
    // Handle validation errors vs API errors
    const errorMessage = error.response?.data?.message || error.message || 'Phone validation failed';
    console.error('Validation Error:', errorMessage);
    // throw new Error(errorMessage);
  }
};

export const mobileMoneyPayment = async (user, { amount, type = TRANSACTION_TYPES.DEPOSIT, meta = {} }, models: PaymentModels) => {
  const transactionId = generateTransactionId();
  let Transaction;
  
  try {
    Transaction = getTransactionModel(models);
    
    // Validate user
    if (!user || !user.phoneNumber) {
      throw new Error('Invalid user data: Missing phone number');
    }

    const msisdn = formatMsisdn(user.phoneNumber);
    if (!msisdn) {
      throw new Error('Invalid phone number format');
    }

    // Calculate the total amount including a 3% charge. 
    // toFixed(2) prevents floating-point precision errors (e.g., 10.030000000001)
    const amountWithCharge = Number((amount * 1.03).toFixed(2));
    const feeApplied = Number((amountWithCharge - amount).toFixed(2));

    await createPendingTransaction({
      transactionId,
      userID: String(user._id),
      msisdn,
      // You may want to change this to `amount: amountWithCharge` depending on 
      // whether your webhook verification expects the DB amount to match the API amount exactly.
      amount: amount, 
      meta: {
        ...meta,
        fee: feeApplied,
        totalBilled: amountWithCharge
      },
      type: 'BUY',
    }, Transaction);

    const response = await axios.post(`${BASE_URL}/request-payment`, {
      account_no: ACCOUNT_NO,
      reference: transactionId,
      msisdn,
      currency: CURRENCY,
      amount: amountWithCharge, // <--- 3% charged amount sent to API
      description: meta.description || 'Payment Request',
    }, { headers: getApiHeaders() });

    return { 
      ...response.data, 
      transactionId, 
      user: { 
        _id: String(user._id), 
        accountId: user.accountId 
      } 
    };
  } catch (error) {
    // Attempt to update status to FAILED if we have a transaction ID and model
    if (transactionId && Transaction) {
      try {
        await updateTransactionStatus(transactionId, 'FAILED', {}, Transaction);
      } catch (e) {
        console.error('Failed to mark transaction as failed:', e);
      }
    }
    throw new Error(error.response?.data?.message || error.message || 'Payment request failed');
  }
};

export const sendPayment = async (userID, { amount, phoneNumber, description = 'Send Payment', type = TRANSACTION_TYPES.WITHDRAWAL, meta = {} }, models: PaymentModels) => {
  const { User } = models || {}; 
  const transactionId = generateTransactionId();
  let Transaction;



  try {
    Transaction = getTransactionModel(models);
    if (!User) throw new Error('User model not provided');

    const user = await User.findOne({ _id: userID });
    if (!user) throw new Error('User not found');
    if ((user.balance || 0) < amount) throw new Error('Insufficient balance');

    const msisdn = formatMsisdn(phoneNumber || user.phoneNumber || '0766389284');
    if (!msisdn) throw new Error('Invalid phone number');

    await createPendingTransaction({
      transactionId,
      userID: String(user._id),
      msisdn,
      amount,
      meta: { ...meta, description },
      type: 'WITHDRAWAL',
    }, Transaction);

    console.log('===Amount===', amount);
    

    const response = await axios.post(`${BASE_URL}/send-payment`, {
      account_no: ACCOUNT_NO,
      reference: transactionId,
      msisdn,
      currency: CURRENCY,
      amount,
      description,
    }, { headers: getApiHeaders() });

    // Deduct balance immediately
    await User.findOneAndUpdate({ _id: userID }, { $inc: { balance: -amount } }, { new: true });

    // Set to PENDING initially (wait for webhook to confirm)
    await updateTransactionStatus(transactionId, 'PENDING', {}, Transaction);

    console.log('Send payment successful:', response.data);
    return { ...response.data, transactionId };
  } catch (error) {
    if (transactionId && Transaction) {
      try {
        await updateTransactionStatus(transactionId, 'FAILED', {}, Transaction);
      } catch (e) { console.error('Failed to mark transaction as failed:', e); }
    }
    throw new Error(error.response?.data?.message || error.message || 'Send payment failed');
  }
};

// ============================================================================
// TRANSACTION HOOKS (Webhooks Logic)
// ============================================================================

export const depositApi = async ({ amount, transactionId, infoMessage, provider }, models: PaymentModels) => {
  const { User, Transaction } = models;
  
  const transaction = await Transaction.findOne({ transactionId });
  if (transaction && transaction.status === 'SUCCESS') {
    return { alreadyProcessed: true };
  }

  // Update Transaction
  await updateTransactionStatus(transactionId, 'SUCCESS', { provider, failureReason: null }, Transaction);

  // Update User Balance
  const updatedUser = await User.findOneAndUpdate(
    { _id: transaction.userID },
    { $inc: { balance: amount } },
    { new: true }
  );

  return {
    alreadyProcessed: false,
    newBalance: updatedUser.balance,
    pointsEarned: 0 // Implement reward logic here if needed
  };
};

export const depositFailed = async ({ transactionId, message, provider }, models: PaymentModels) => {
  const { Transaction } = models;
  
  const transaction = await Transaction.findOne({ transactionId });
  if (transaction && (transaction.status === 'FAILED' || transaction.status === 'SUCCESS')) {
    return { alreadyProcessed: true };
  }

  await updateTransactionStatus(transactionId, 'FAILED', { failureReason: message, provider }, Transaction);
  return { alreadyProcessed: false };
};

export const withdrawalApi = async ({ amount, transactionId, provider }, models: PaymentModels) => {
  const { User, Transaction } = models;

  const transaction = await Transaction.findOne({ transactionId });
  if (transaction && transaction.status === 'SUCCESS') {
    return { alreadyProcessed: true };
  }

  // Transaction successful, money is gone. Balance was already deducted in sendPayment.
  // Just update status.
  await updateTransactionStatus(transactionId, 'SUCCESS', { provider, failureReason: null }, Transaction);
  
  const user = await User.findById(transaction.userID);
  return {
    alreadyProcessed: false,
    newBalance: user ? user.balance : 0
  };
};

export const withdrawalFailed = async ({ transactionId, message, provider }, models: PaymentModels) => {
  const { User, Transaction } = models;

  const transaction = await Transaction.findOne({ transactionId });
  if (transaction && transaction.status === 'FAILED') {
    return { alreadyProcessed: true };
  }

  // Mark as failed
  await updateTransactionStatus(transactionId, 'FAILED', { failureReason: message, provider }, Transaction);

  // CRITICAL: REFUND USER (Since we deducted balance in sendPayment)
  if (transaction && transaction.amount) {
    await User.findOneAndUpdate(
      { _id: transaction.userID },
      { $inc: { balance: transaction.amount } }
    );
    console.log(`Refunded ${transaction.amount} to user ${transaction.userID} due to failed withdrawal`);
  }

  return { alreadyProcessed: false };
};

// ============================================================================
// TOKEN MANAGEMENT
// ============================================================================

let cachedToken = null;
let tokenExpiry = null;

export const getAccessToken = async () => {
  if (cachedToken && tokenExpiry && Date.now() < tokenExpiry) return cachedToken;
  try {
    const response = await axios.post(
      process.env.FLW_IDP_URL,
      new URLSearchParams({
        client_id: process.env.FLW_CLIENT_ID,
        client_secret: process.env.FLW_CLIENT_SECRET,
        grant_type: 'client_credentials',
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
    );
    const { access_token, expires_in } = response.data;
    cachedToken = access_token;
    tokenExpiry = Date.now() + expires_in * 1000 - 5000;
    return cachedToken;
  } catch (error) {
    throw new Error('Could not fetch access token');
  }
};

export default {
  validatePhone,
  mobileMoneyPayment,
  sendPayment,
  getAccessToken,
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
  TRANSACTION_TYPES,
};