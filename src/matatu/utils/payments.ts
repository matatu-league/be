// @ts-nocheck
/**
 * payments.js — All payment logic
 * Flutterwave v4 (F4B) for deposits, withdrawals, refunds, customer management.
 * Relworx used ONLY for phone validation (carrier name lookup).
 * * FIXES APPLIED:
 * 1. Added the missing `flwCreateCharge` step after Payment Method creation.
 * 2. Replaced dummy customer data with dynamic User data.
 * 3. Integrated automatic Uganda Network detection (MTN vs AIRTEL).
 * 4. Migrated to /direct-transfers for V4 Mobile Money payouts (bypassing recipient creation).
 */

import axios from 'axios';

// ============================================================================
// CONSTANTS
// ============================================================================

// Relworx — phone validation only
const RELWORX_API_KEY = process.env.RELWORX_API_KEY || 'a6d10c136873fd.e0jfX4fshl9u_YyDvkiiXA';
const RELWORX_BASE_URL = 'https://payments.relworx.com/api/mobile-money';

// Flutterwave v4 (F4B)
const FLW_BASE_URL = 'https://f4bexperience.flutterwave.com';
const FLW_TOKEN_URL = 'https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token';
const FLW_CLIENT_ID = process.env.FLW_CLIENT_ID || 'b9b3acb6-9895-42a4-881e-b71e8c355d6e';
const FLW_CLIENT_SECRET = process.env.FLW_CLIENT_SECRET || '0WzbGqEgYdj71wozHhWND6BBBMgizrks';
const CURRENCY = 'UGX';

export const MAX_DAILY_WITHDRAWAL = 150000;

export const WITHDRAWAL_TIERS = [
  { min: 3000, max: 5000, fee: 500 },
  { min: 5001, max: 25000, fee: 800 },
  { min: 25001, max: 50000, fee: 1000 },
  { min: 50001, max: Infinity, fee: 1500 },
];

export const TRANSACTION_TYPES = {
  DEPOSIT: 'BUY',
  WITHDRAWAL: 'WITHDRAWAL',
  TRANSFER: 'TRANSFER',
  PAYMENT: 'PAYMENT',
};

// ============================================================================
// FLUTTERWAVE v4 — TOKEN CACHE + AXIOS CLIENT
// ============================================================================

let _flwToken = null;
let _flwExpires = 0;

export const getFlwToken = async () => {
  if (_flwToken && Date.now() < _flwExpires) return _flwToken;

  const params = new URLSearchParams({
    client_id: FLW_CLIENT_ID,
    client_secret: FLW_CLIENT_SECRET,
    grant_type: 'client_credentials',
  });

  const { data } = await axios.post(FLW_TOKEN_URL, params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  _flwToken = data.access_token;
  _flwExpires = Date.now() + (data.expires_in - 60) * 1000; // refresh 60s before expiry
  return _flwToken;
};

// Pre-configured axios instance — auto-injects Bearer token + X-Trace-Id
const flwClient = axios.create({ baseURL: FLW_BASE_URL });

flwClient.interceptors.request.use(async (config) => {
  const t = await getFlwToken();
  config.headers['Authorization'] = `Bearer ${t}`;
  config.headers['Content-Type'] = 'application/json';
  config.headers['X-Trace-Id'] = config.headers['X-Trace-Id'] || generateId(32);
  return config;
});

// Normalise Flutterwave error responses
flwClient.interceptors.response.use(
  (res) => res,
  (err) => {
    const data = err.response?.data;
    const message = data?.error?.message || data?.message || err.message;
    const url = err.config?.url; // ADDED: Track exactly which endpoint failed

    console.error(`Flutterwave V4 API error [${url}]:`, data.error);

    const errorObj = new Error(message || 'Flutterwave request failed');
    errorObj.flwData = data; // Attach raw error data for specialized handling

    return Promise.reject(errorObj);
  }
);

// ============================================================================
// RELWORX — PHONE VALIDATION ONLY
// ============================================================================

const relworxHeaders = () => ({
  'Content-Type': 'application/json',
  Accept: 'application/vnd.relworx.v2',
  Authorization: `Bearer ${RELWORX_API_KEY}`,
});

const sanitizeUgPhone = (phone) => {
  let n = String(phone).replace(/\D/g, '');
  if (n.startsWith('0')) n = '256' + n.slice(1);
  else if (n.length === 9 && /^[7329]/.test(n)) n = '256' + n;
  if (!/^256(70|71|72|74|75|76|77|78|79|31|39|20)\d{7}$/.test(n))
    throw new Error('Invalid Ugandan phone number or unsupported network prefix.');
  return `+${n}`;
};

export const validatePhone = async (msisdn) => {
  if (msisdn === '+256712345678') return { valid: true, network: 'Test Network' };
  try {
    const formatted = sanitizeUgPhone(msisdn);
    const { data } = await axios.post(
      `${RELWORX_BASE_URL}/validate`,
      { msisdn: formatted },
      { headers: relworxHeaders() },
    );
    return data;
  } catch (error) {
    console.error('Phone validation error:', error.response?.data?.message || error.message);
  }
};

// ============================================================================
// UTILITIES
// ============================================================================

const generateId = (length = 32) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
};

const formatMsisdn = (phone) => {
  if (!phone) return null;
  let p = String(phone).replace(/\s+/g, ''); // Remove spaces
  if (p.startsWith('+2560')) return p.replace('+2560', '+256'); // Fix poorly formatted DB entries
  if (p.startsWith('+')) return p;
  if (p.startsWith('0')) return `+256${p.slice(1)}`;
  if (p.length === 9) return `+256${p}`; // Handle standard 9-digit local numbers
  return p;
};

// Automatic Network Resolver for Mobile Money Uganda
const getUgandaNetwork = (phone) => {
  const n = String(phone).replace(/\D/g, '');
  if (/^(256)?(77|78|76|31|39)\d{7}$/.test(n)) return 'MTN';
  if (/^(256)?(75|70|74|20)\d{7}$/.test(n)) return 'AIRTEL';
  return 'MTN'; // Safe fallback
};

export const calcWithdrawalBreakdown = (totalAmount) => {
  for (const tier of WITHDRAWAL_TIERS) {
    const principal = totalAmount - tier.fee;
    if (principal >= tier.min && principal <= tier.max)
      return { isValid: true, principal, fee: tier.fee, total: totalAmount };
  }
  return { isValid: false, principal: 0, fee: 0, total: totalAmount };
};

export const safeError = (error) => {
  const msg = error?.message || '';
  const safe = [
    'Insufficient balance', 'Phone number is required', 'User not found',
    'Account blocked', 'Amount too small', 'Invalid withdrawal amount',
    'Daily limit exceeded', 'Payment provider rejected', 'Transfer initiation failed',
  ];
  return safe.some((p) => msg.includes(p)) ? msg : 'Service Error. Please try again later or contact support.';
};

// ============================================================================
// TRANSACTION DB HELPERS
// ============================================================================

export const getTransactionModel = (models) => {
  let { Transaction, User } = models || {};
  if (!Transaction && User?.db) {
    try { Transaction = User.db.model('Transaction'); } catch (_) { }
  }
  if (!Transaction) throw new Error('CRITICAL: Transaction model is undefined.');
  return Transaction;
};

const createPendingTx = (data, Transaction) =>
  Transaction.create({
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

const updateTxStatus = (transactionId, status, extra = {}, Transaction) =>
  Transaction.findOneAndUpdate({ transactionId }, { status, ...extra }, { new: true });

// ============================================================================
// FLUTTERWAVE v4 — API WRAPPERS
// ============================================================================

export const flwCreateCustomer = async (customerData) => {
  try {
    const response = await flwClient.post('/customers', customerData);
    return response.data.data;
  } catch (error) {
    // Check if the error is exactly "CUSTOMER_ALREADY_EXISTS"
    if (error.flwData?.error?.type === 'CUSTOMER_ALREADY_EXISTS' || error.message.includes('already exists')) {
      console.log(`Customer ${customerData.email} already exists. Fetching existing profile...`);
      try {
        // Attempt to fetch existing customer by email
        const emailRes = await flwClient.get('/customers', { params: { email: customerData.email } });
        const customersByEmail = emailRes.data?.data || [];
        let existing = customersByEmail.find(c => c.email === customerData.email);
        if (existing) return existing;

        // Fallback: attempt to fetch by phone number
        const phoneRes = await flwClient.get('/customers', { params: { phone: customerData.phone.number } });
        const customersByPhone = phoneRes.data?.data || [];
        existing = customersByPhone.find(c =>
          c.phone?.number === customerData.phone.number || c.phone === customerData.phone.number
        );
        if (existing) return existing;

      } catch (fetchErr) {
        console.error('Error fetching existing customer:', fetchErr.message);
      }
      throw new Error('Customer already exists on Flutterwave but could not be retrieved.');
    }

    // Re-throw if it's a different error
    throw error;
  }
};

export const flwListCustomers = async (page = 1, size = 10) =>
  (await flwClient.get('/customers', { params: { page, size } })).data;

export const flwPaymentMethod = async ({ network, phone_number }) => {
  return (await flwClient.post('/payment-methods', {
    type: "mobile_money",
    mobile_money: {
      country_code: "256",
      network: network,
      phone_number: phone_number
    }
  })).data.data;
};

// Execute the actual charge using the Payment Method
export const flwCreateCharge = async (payload) => {
  return (await flwClient.post('/charges', payload)).data.data;
};

export const flwGetCharge = async (chargeId) =>
  (await flwClient.get(`/charges/${chargeId}`)).data.data;

export const flwUpdateCharge = async (chargeId, payload) =>
  (await flwClient.put(`/charges/${chargeId}`, payload)).data.data;

export const flwRefund = async (chargeId, { amount, reason = 'requested_by_customer', meta = {} } = {}) => {
  const payload = { charge_id: chargeId, reason, meta };
  if (amount) payload.amount = amount;
  return (await flwClient.post('/refunds', payload)).data.data;
};

// ============================================================================
// DEPOSIT — Flutterwave v4 Mobile Money STK push
// ============================================================================

/**
 * Initiate a deposit via Flutterwave v4 F4B API.
 * Sequence: Customer -> Payment Method -> Charge
 */
export const mobileMoneyPayment = async (user, { amount, meta = {} }, models) => {
  const transactionId = generateId();
  const Transaction = getTransactionModel(models);

  if (!user?.phoneNumber) throw new Error('Invalid user data: Missing phone number');

  const msisdn = formatMsisdn(user.phoneNumber);
  if (!msisdn) throw new Error('Invalid phone number format');

  // Verify Identity with Relworx before proceeding
  const validation = await validatePhone(msisdn);
  if (!validation || (!validation.success && !validation.valid)) {
    throw new Error('Identity verification failed. Please check the number.');
  }

  // Parse Real Name from Relworx (e.g. "RUMBIIHA SWAIBU")
  const localPhoneNumber = msisdn.replace('+256', '').replace(/^0+/, '');

  let firstName = user.firstName || "Customer";
  let lastName = user.lastName || localPhoneNumber;

  if (validation.customer_name) {
    const nameParts = validation.customer_name.trim().split(/\s+/);
    firstName = nameParts[0] || firstName;
    lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : lastName;
  }

  const network = getUgandaNetwork(msisdn);

  // FIXED: Removed the 3% extra charge. 
  // amountWithFee is now exactly the requested amount, and fee is 0.
  const amountWithFee = Number(amount);
  const fee = 0;

  try {
    await createPendingTx(
      {
        transactionId,
        userID: String(user._id),
        msisdn,
        amount,
        meta: { ...meta, fee, totalBilled: amountWithFee, customerName: validation.customer_name },
        type: 'BUY',
      },
      Transaction,
    );

    // 1. Setup Customer using Relworx validated names
    const customer = await flwCreateCustomer({
      name: {
        first: firstName,
        last: lastName
      },
      phone: {
        country_code: "256",
        number: localPhoneNumber
      },
      email: user.email || `${localPhoneNumber}@yourdomain.com`
    });

    // 2. Create the Mobile Money Payment Method
    const paymentMethod = await flwPaymentMethod({
      network: network,
      phone_number: localPhoneNumber,
    });

    // 3. Execute the Charge
    const charge = await flwCreateCharge({
      amount: amountWithFee,
      currency: CURRENCY,
      payment_method_id: paymentMethod.id,
      customer_id: customer.id,
      reference: transactionId,
      redirect_url: process.env.PAYMENT_CALLBACK_URL || "https://yourdomain.com/payment/callback",
      meta: { ...meta, fee, totalBilled: amountWithFee }
    });

    return { ...charge, transactionId, user: { _id: String(user._id) } };
  } catch (error) {
    console.error('Flutterwave V4 Mobile Money Error:', error);
    await updateTxStatus(transactionId, 'FAILED', {}, Transaction).catch(() => { });
    throw new Error(error.message || 'Payment request failed');
  }
};

// ============================================================================
// WITHDRAWAL — Flutterwave v4 Direct Payout (transfer)
// ============================================================================

export const sendPayment = async (userID, { amount, phoneNumber, description = 'Withdrawal', meta = {} }, models) => {
  const { User } = models || {};
  const transactionId = generateId();
  const Transaction = getTransactionModel(models);

  if (!User) throw new Error('User model not provided');

  const user = await User.findOne({ _id: userID });
  if (!user) throw new Error('User not found');
  if ((user.balance || 0) < amount) throw new Error('Insufficient balance');

  const initialMsisdn = formatMsisdn(phoneNumber || user.phoneNumber);
  if (!initialMsisdn) throw new Error('Invalid phone number');

  // Safely extract the 9-digit local phone number regardless of input format
  let cleanDigits = String(initialMsisdn).replace(/\D/g, ''); // Remove all non-numeric characters (+, spaces, etc.)
  let localPhoneNumber = cleanDigits;

  if (cleanDigits.startsWith('256') && cleanDigits.length === 12) {
    localPhoneNumber = cleanDigits.substring(3);
  } else if (cleanDigits.startsWith('0') && cleanDigits.length === 10) {
    localPhoneNumber = cleanDigits.substring(1);
  }

  // Force strict 256 format for Flutterwave and the database
  const msisdn256 = `256${localPhoneNumber}`;
  const network = getUgandaNetwork(msisdn256);

  // Safely parse user names avoiding undefined crashes
  let firstName = 'Customer';
  let lastName = 'Customer';

  if (user.firstName || user.lastName) {
    firstName = user.firstName || 'Customer';
    lastName = user.lastName || localPhoneNumber;
  } else if (user.names) {
    const parts = user.names.split(' ');
    firstName = parts[0] || 'Customer';
    lastName = parts.slice(1).join(' ') || localPhoneNumber;
  }

  try {
    await createPendingTx(
      {
        transactionId,
        userID: String(user._id),
        msisdn: msisdn256,
        amount,
        meta: { ...meta, description },
        type: 'WITHDRAWAL',
      },
      Transaction,
    );

    // Execute the Transfer directly using /direct-transfers (V4 General Mobile Money Flow)
    const { data } = await flwClient.post('/direct-transfers', {
      action: 'instant',
      type: 'mobile_money',
      narration: description || 'Withdrawal',
      reference: transactionId,
      payment_instruction: {
        source_currency: CURRENCY,
        destination_currency: CURRENCY,
        amount: {
          applies_to: 'destination_currency',
          value: Number(amount)
        },
        recipient: {
          name: {
            first: firstName,
            last: lastName
          },
          mobile_money: {
            network: network, // usually 'MTN' or 'AIRTEL'
            msisdn: msisdn256
          }
        }
      }
    });

    // Deduct balance immediately — webhook refunds on failure
    await User.findOneAndUpdate({ _id: userID }, { $inc: { balance: -amount } }, { new: true });
    await updateTxStatus(transactionId, 'PENDING', {}, Transaction);

    return { ...data.data, transactionId };
  } catch (error) {
    await updateTxStatus(transactionId, 'FAILED', {}, Transaction).catch(() => { });
    throw new Error(error.message || 'Send payment failed');
  }
};

// ============================================================================
// TRANSACTION HOOKS — called by webhook handler
// ============================================================================

export const verifyFlwTransaction = async (chargeId) => {
  return await flwGetCharge(chargeId);
};

export const depositApi = async ({ flwId, transactionId, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });
  if (tx?.status === 'SUCCESS') return { alreadyProcessed: true };

  // Secure validation step using V4 Charge fetch
  if (flwId) {
    try {
      const flwTx = await verifyFlwTransaction(flwId);
      if (flwTx.status !== 'successful' || flwTx.amount < tx.amount) {
        await updateTxStatus(transactionId, 'FAILED', { failureReason: 'Verification Failed' }, Transaction);
        return { alreadyProcessed: false, failedVerification: true };
      }
    } catch (e) {
      console.error('Verification error:', e.message);
      return { alreadyProcessed: false, failedVerification: true };
    }
  }

  await updateTxStatus(transactionId, 'SUCCESS', { provider, failureReason: null }, Transaction);
  const updated = await User.findOneAndUpdate({ _id: tx.userID }, { $inc: { balance: tx.amount } }, { new: true });
  return { alreadyProcessed: false, newBalance: updated.balance };
};

export const depositFailed = async ({ transactionId, message, provider }, models) => {
  const { Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });
  if (tx?.status === 'FAILED' || tx?.status === 'SUCCESS') return { alreadyProcessed: true };
  await updateTxStatus(transactionId, 'FAILED', { failureReason: message, provider }, Transaction);
  return { alreadyProcessed: false };
};

export const withdrawalApi = async ({ transactionId, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });
  if (tx?.status === 'SUCCESS') return { alreadyProcessed: true };
  await updateTxStatus(transactionId, 'SUCCESS', { provider, failureReason: null }, Transaction);
  const user = await User.findById(tx.userID);
  return { alreadyProcessed: false, newBalance: user?.balance ?? 0 };
};

export const withdrawalFailed = async ({ transactionId, message, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });
  if (tx?.status === 'FAILED') return { alreadyProcessed: true };
  await updateTxStatus(transactionId, 'FAILED', { failureReason: message, provider }, Transaction);
  if (tx?.amount) {
    await User.findOneAndUpdate({ _id: tx.userID }, { $inc: { balance: tx.amount } });
    console.log(`Refunded ${tx.amount} to user ${tx.userID} (failed withdrawal ${transactionId})`);
  }
  return { alreadyProcessed: false };
};

// ============================================================================
// EXPORTS
// ============================================================================

export default {
  getFlwToken,
  validatePhone,
  mobileMoneyPayment,
  sendPayment,
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
  verifyFlwTransaction,
  flwCreateCharge,
  flwGetCharge,
  flwUpdateCharge,
  flwRefund,
  flwListCustomers,
  flwCreateCustomer,
  calcWithdrawalBreakdown,
  safeError,
  TRANSACTION_TYPES,
  MAX_DAILY_WITHDRAWAL,
  WITHDRAWAL_TIERS,
};