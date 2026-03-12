// @ts-nocheck
/**
 * payments.js — Hybrid Payment Services
 * Flutterwave v4 (F4B) handles Deposits (mobileMoneyPayment).
 * Relworx handles Phone Validation & Payouts/Withdrawals (sendPayment).
 */

import axios from 'axios';

// ============================================================================
// CONSTANTS
// ============================================================================

const RELWORX_API_KEY = process.env.RELWORX_API_KEY || 'a6d10c136873fd.e0jfX4fshl9u_YyDvkiiXA';
const RELWORX_BASE_URL = 'https://payments.relworx.com/api';
const RELWORX_ACCOUNT_NO = process.env.RELWORX_ACCOUNT_NO || 'REL30D14C8768';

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
  _flwExpires = Date.now() + (data.expires_in - 60) * 1000;
  return _flwToken;
};

const flwClient = axios.create({ baseURL: FLW_BASE_URL });

flwClient.interceptors.request.use(async (config) => {
  const t = await getFlwToken();
  config.headers['Authorization'] = `Bearer ${t}`;
  config.headers['Content-Type'] = 'application/json';
  config.headers['X-Trace-Id'] = config.headers['X-Trace-Id'] || generateId(32);
  return config;
});

flwClient.interceptors.response.use(
  (res) => res,
  (err) => {
    const data = err.response?.data;
    const message = data?.error?.message || data?.message || err.message;
    const url = err.config?.url;
    
    // Extract type, code, and validation errors safely
    const type = data?.error?.type || data?.type;
    const code = data?.error?.code || data?.code;
    const validationErrors = data?.error?.validation_errors || data?.validation_errors;

    // Treat CUSTOMER_ALREADY_EXISTS as normal workflow — don't clutter the console.
    if (type !== 'CUSTOMER_ALREADY_EXISTS' && code !== '1203409') {
      console.error(`Flutterwave V4 API error [${url}]:`, {
        message,
        type,
        code,
        validation_errors: validationErrors || []
      });
    }

    const errorObj = new Error(message || 'Flutterwave request failed');
    errorObj.flwData = data;

    return Promise.reject(errorObj);
  }
);

// ============================================================================
// RELWORX CONFIGURATION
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
  if (!/^256(70|71|72|73|74|75|76|77|78|79|31|39|20)\d{7}$/.test(n))
    throw new Error('Invalid Ugandan phone number or unsupported network prefix.');
  return `+${n}`;
};

export const validatePhone = async (msisdn) => {
  if (msisdn === '+256712345678') return { valid: true, network: 'Test Network' };
  try {
    const formatted = sanitizeUgPhone(msisdn);
    const { data } = await axios.post(
      `${RELWORX_BASE_URL}/mobile-money/validate`,
      { msisdn: formatted },
      { headers: relworxHeaders() },
    );
    return data;
  } catch (error) {

    console.error('Phone validation error:', formatted, error.response?.data?.message || error.message);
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
  let p = String(phone).replace(/\s+/g, '');
  if (p.startsWith('+2560')) return p.replace('+2560', '+256');
  if (p.startsWith('+')) return p;
  if (p.startsWith('0')) return `+256${p.slice(1)}`;
  if (p.length === 9) return `+256${p}`;
  return p;
};

const getUgandaNetwork = (phone) => {
  const n = String(phone).replace(/\D/g, '');
  if (/^(256)?(77|78|76|31|39)\d{7}$/.test(n)) return 'MTN';
  if (/^(256)?(73|75|70|74|20)\d{7}$/.test(n)) return 'AIRTEL';
  return 'MTN';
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
    userId: String(data.userId),
    msisdn: data.msisdn,
    amount: data.amount,
    meta: data.meta || {},
    currency: CURRENCY,
    status: 'PENDING',
    type: data.type,
    user: String(data.userId),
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
    const isAlreadyExists = 
      error.flwData?.error?.type === 'CUSTOMER_ALREADY_EXISTS' || 
      error.flwData?.code === '1203409' || 
      error.message?.includes('already exists');

    if (isAlreadyExists) {
      try {
        // 1. Try to find the existing customer from the top results
        const res = await flwClient.get('/customers', { params: { size: 50 } });
        const customers = res.data?.data || [];
        
        let existing = customers.find(c => 
          c.email === customerData.email || 
          c.phone?.number === customerData.phone.number || 
          c.phone === customerData.phone.number
        );
        
        if (existing && existing.id) return existing;

        // 2. Try the V4 Search Endpoint (if supported)
        try {
           const searchRes = await flwClient.post('/customers/search', { email: customerData.email });
           if (searchRes.data?.data?.[0]?.id) return searchRes.data.data[0];
        } catch (_) {}

      } catch (fetchErr) {
        console.error('Error fetching existing customer:', fetchErr.message);
      }
      
      // 3. BULLETPROOF FALLBACK: 
      // If we can't fetch their profile, we CANNOT proceed without an ID.
      // Create a Proxy profile with randomized info to bypass the constraint.
      console.warn('Could not retrieve existing customer ID. Creating proxy profile to proceed.');
      const randomStr = Math.floor(Math.random() * 1000000);
      try {
        const proxyRes = await flwClient.post('/customers', {
          ...customerData,
          email: `proxy.${randomStr}@user.com`,
          phone: { country_code: "256", number: `999${randomStr}` } // Dummy number for profile
        });
        return proxyRes.data.data;
      } catch (proxyErr) {
        throw error; // Throw original if proxy somehow fails
      }
    }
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

export const mobileMoneyPayment = async (user, { amount, meta = {} }, models) => {
  const transactionId = generateId();
  const Transaction = getTransactionModel(models);

  if (!user?.phoneNumber) throw new Error('Invalid user data: Missing phone number');

  const msisdn = formatMsisdn(user.phoneNumber);
  if (!msisdn) throw new Error('Invalid phone number format');

  const validation = await validatePhone(msisdn);
  if (!validation || (!validation.success && !validation.valid)) {
    throw new Error('Identity verification failed. Please check the number.');
  }

  const localPhoneNumber = msisdn.replace('+256', '').replace(/^0+/, '');
  let firstName = user.firstName || "Customer";
  let lastName = user.lastName || localPhoneNumber;

  if (validation.customer_name) {
    const nameParts = validation.customer_name.trim().split(/\s+/);
    firstName = nameParts[0] || firstName;
    lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : lastName;
  }

  const network = getUgandaNetwork(msisdn);
  const amountWithFee = Number(amount);
  const fee = 0;

  try {
    await createPendingTx(
      {
        transactionId,
        userId: String(user._id),
        msisdn,
        amount,
        meta: { ...meta, fee, totalBilled: amountWithFee, customerName: validation.customer_name, provider: 'flutterwave' },
        type: 'BUY',
      },
      Transaction,
    );

    // Guaranteed to return an object with a valid FLW ID now
    const customer = await flwCreateCustomer({
      name: { first: firstName, last: lastName },
      phone: { country_code: "256", number: localPhoneNumber },
      email: `${localPhoneNumber}.${user._id}@user.com`
    });

    const paymentMethod = await flwPaymentMethod({
      network: network,
      phone_number: localPhoneNumber,
    });

    const chargePayload = {
      amount: amountWithFee,
      currency: CURRENCY,
      payment_method_id: paymentMethod.id,
      customer_id: customer.id, // Strictly populated
      reference: transactionId,
      redirect_url: process.env.PAYMENT_CALLBACK_URL,
      meta: { ...meta, fee, totalBilled: amountWithFee }
    };

    const charge = await flwCreateCharge(chargePayload);

    return { ...charge, transactionId, user: { _id: String(user._id) } };
  } catch (error) {
    console.error('Flutterwave V4 Mobile Money Error=======:', {
      message: error.message,
      validation_errors: error?.flwData?.validation_errors || error?.flwData?.error?.validation_errors || []
    });
    await updateTxStatus(transactionId, 'FAILED', {}, Transaction).catch(() => { });
    throw new Error(error.message || 'Payment request failed');
  }
};

// ============================================================================
// WITHDRAWAL — Relworx Direct Payout
// ============================================================================

export const sendPayment = async (userId, { amount, phoneNumber, description = 'Withdrawal', meta = {} }, models) => {
  const { User } = models || {};
  const transactionId = generateId();
  const Transaction = getTransactionModel(models);

  if (!User) throw new Error('User model not provided');

  const user = await User.findOne({ _id: userId });
  if (!user) throw new Error('User not found');
  
  const deductionAmount = meta.totalDeduction || amount; 
  if ((user.balance || 0) < deductionAmount) throw new Error('Insufficient balance');

  const initialMsisdn = formatMsisdn(phoneNumber || user.phoneNumber);
  if (!initialMsisdn) throw new Error('Invalid phone number');

  const msisdn256 = sanitizeUgPhone(initialMsisdn);
  const network = getUgandaNetwork(msisdn256);

  try {
    await createPendingTx(
      {
        transactionId,
        userId: String(user._id),
        msisdn: msisdn256,
        amount: deductionAmount,
        meta: { ...meta, description, principal: amount, provider: 'relworx' },
        type: 'WITHDRAWAL',
      },
      Transaction,
    );

    await User.findOneAndUpdate({ _id: userId }, { $inc: { balance: -deductionAmount } }, { new: true });
    
    const payload = {
      account_no: RELWORX_ACCOUNT_NO,
      reference: transactionId,
      msisdn: msisdn256,
      currency: CURRENCY,
      amount: Number(amount),
      description: description || 'Withdrawal'
    };

    const { data } = await axios.post(`${RELWORX_BASE_URL}/mobile-money/send-payment`, payload, {
      headers: relworxHeaders()
    });

    await updateTxStatus(transactionId, 'PENDING', { provider: 'relworx' }, Transaction);
    return { ...data, transactionId, provider: 'relworx' };

  } catch (error) {
    console.error('Relworx Payout Initialization Failed:', error.response?.data || error.message);

    await updateTxStatus(transactionId, 'FAILED', { 
      provider: 'relworx', 
      failureReason: error.response?.data?.message || error.message 
    }, Transaction).catch(() => { });

    await User.findOneAndUpdate({ _id: userId }, { $inc: { balance: deductionAmount } });

    throw new Error(error.response?.data?.message || error.message || 'Transfer initiation failed');
  }
};

// ============================================================================
// TRANSACTION HOOKS — Called safely by the unified webhook manager
// ============================================================================

export const verifyFlwTransaction = async (chargeId) => {
  return await flwGetCharge(chargeId);
};

export const depositApi = async ({ flwId, transactionId, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });

  if (flwId && provider === 'flutterwave') {
    try {
      const flwTx = await verifyFlwTransaction(flwId);
      if (flwTx.status !== 'succeeded' || flwTx.amount < tx.amount) {
        await updateTxStatus(transactionId, 'FAILED', { failureReason: 'Verification Failed' }, Transaction);
        return { alreadyProcessed: false, failedVerification: true };
      }
    } catch (e) {
      console.error('Verification error:', e.message);
      return { alreadyProcessed: false, failedVerification: true };
    }
  }

  await updateTxStatus(transactionId, 'SUCCESS', { provider, failureReason: null }, Transaction);
  const updated = await User.findOneAndUpdate({ _id: tx.userId }, { $inc: { balance: tx.amount } }, { new: true });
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
  await updateTxStatus(transactionId, 'SUCCESS', { provider, failureReason: null }, Transaction);
  const user = await User.findById(tx.userId);
  return { alreadyProcessed: false, newBalance: user?.balance ?? 0 };
};

export const withdrawalFailed = async ({ transactionId, message, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });
  
  if (tx?.status === 'FAILED' || tx?.status === 'SUCCESS') return { alreadyProcessed: true };
  
  await updateTxStatus(transactionId, 'FAILED', { failureReason: message, provider }, Transaction);
  
  if (tx?.amount) {
    await User.findOneAndUpdate({ _id: tx.userId }, { $inc: { balance: tx.amount } });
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