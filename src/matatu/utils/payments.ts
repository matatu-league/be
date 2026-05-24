// @ts-nocheck
/**
 * payments.js — Dynamic Payment Gateway
 * Supports Relworx, Flutterwave, MoMo Agent, and Yo! Payments (v3.48)
 * for both Deposits and Withdrawals.
 * Uses strict uppercase constants to ensure 100% consistency across DB and Code.
 */

import axios from 'axios';
import crypto from 'crypto';
import { handleNearbyPlayers, DataScope } from '@matatu/websocket/handlers/handleNearbyPlayers';
import { clients } from '@matatu/websocket/state';
import { WebSocketMessageType } from '@common/types/messageTypes';

// ============================================================================
// CONSTANTS & CONFIGURATION
// ============================================================================

export const PAYMENT_PROVIDERS = {
  RELWORX: 'RELWORX',
  FLUTTERWAVE: 'FLUTTERWAVE',
  MOMO_AGENT: 'MOMO_AGENT',
  YO: 'YO',
};

// Relworx Config
const RELWORX_API_KEY = process.env.RELWORX_API_KEY || 'a6d10c136873fd.e0jfX4fshl9u_YyDvkiiXA';
const RELWORX_BASE_URL = 'https://payments.relworx.com/api';
const RELWORX_ACCOUNT_NO = process.env.RELWORX_ACCOUNT_NO || 'REL30D14C8768';

// Flutterwave Config
const FLW_BASE_URL = 'https://f4bexperience.flutterwave.com';
const FLW_TOKEN_URL = 'https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token';
const FLW_CLIENT_ID = process.env.FLW_CLIENT_ID || 'b9b3acb6-9895-42a4-881e-b71e8c355d6e';
const FLW_CLIENT_SECRET = process.env.FLW_CLIENT_SECRET || '0WzbGqEgYdj71wozHhWND6BBBMgizrks';

// Yo! Payments Config
const YO_API_USERNAME = process.env.YO_API_USERNAME || '100961527834';
const YO_API_PASSWORD = process.env.YO_API_PASSWORD || 'ZmKd-cRz0-Rj68-6nq7-HYX9-c9DP-QFBP-8u7W';
const YO_ENVIRONMENT = process.env.YO_ENVIRONMENT || 'production'; // 'sandbox' or 'production'
const YO_PRIVATE_KEY = process.env.YO_PRIVATE_KEY; // Used for Withdrawal RSA-SHA1 Auth

const getYoEndpoint = (env) => {
  return env === 'production'
    ? 'https://paymentsapi1.yo.co.ug/ybs/task.php'
    : 'https://sandbox.yo.co.ug/services/yopaymentsdev/task.php';
};

// Global Webhook URL for Callbacks/IPNs
const WEBHOOK_URL = process.env.WEBHOOK_URL || 'https://simple-maggot-expert.ngrok-free.app/api/payments/webhook';

const CURRENCY = 'UGX';

export const MAX_DAILY_WITHDRAWAL = 150000;

export const WITHDRAWAL_TIERS = [
  { min: 3000, max: 25000, fee: 800 },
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
// SYSTEM CONFIGURATION (DYNAMIC PROCESSOR ROUTING)
// ============================================================================

export const getPaymentConfigModel = (models) => {
  let { PaymentConfig, User } = models || {};
  if (!PaymentConfig && User?.db) {
    try { PaymentConfig = User.db.model('PaymentConfig'); } catch (_) { }
  }
  return PaymentConfig;
};

export const getActiveProcessors = async (models) => {
  const PaymentConfig = getPaymentConfigModel(models);
  const defaults = { deposit: PAYMENT_PROVIDERS.RELWORX, withdrawal: PAYMENT_PROVIDERS.RELWORX };
  
  if (!PaymentConfig) return defaults;

  try {
    const config = await PaymentConfig.findOne({});
    if (!config) return defaults;
    return {
      deposit: (config.depositProcessor || PAYMENT_PROVIDERS.RELWORX).toUpperCase(),
      withdrawal: (config.withdrawalProcessor || PAYMENT_PROVIDERS.RELWORX).toUpperCase()
    };
  } catch (error) {
    console.error('Failed to fetch payment config, using defaults.', error.message);
    return defaults;
  }
};

// ============================================================================
// UTILITIES
// ============================================================================

const generateId = (length = 16) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
};

export const sanitizeUgPhone = (phone) => {
  if (!phone) return null;
  
  // Strip out all non-digit characters
  let n = String(phone).replace(/\D/g, '');
  
  // Format to standard 256 format
  if (n.startsWith('0')) {
    n = '256' + n.slice(1);
  } else if (n.length === 9 && /^[7329]/.test(n)) {
    n = '256' + n;
  }
  
  // Validate against known Ugandan telecom prefixes
  // (MTN: 77, 78, 76, 39; Airtel: 70, 75, 74; UTL: 71, 72; Lyca: 73; Sure: 79; Smile: 20)
  if (!/^256(70|71|72|73|74|75|76|77|78|79|31|39|20)\d{7}$/.test(n)) {
    return null; // Return null instead of throwing an error
  }
  
  return `+${n}`;
};

export const formatMsisdn = (phone) => {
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
  if (/^(256)?(75|70|74|20)\d{7}$/.test(n)) return 'AIRTEL';
  return 'MTN';
};

const formatFlwName = (fullName, fallbackFirst = 'Customer', fallbackLast = 'User') => {
  if (!fullName || typeof fullName !== 'string') return { first: fallbackFirst, last: fallbackLast };
  const cleanName = fullName.replace(/[^a-zA-Z\s,\.\-']/g, '').trim();
  const parts = cleanName.split(/\s+/);
  
  let first = parts[0] || fallbackFirst;
  let last = parts.slice(1).join(' ');
  
  if (first.length < 2) first = fallbackFirst;
  if (last.length < 2) last = fallbackLast;
  
  return { 
    first: first.substring(0, 50), 
    last: last.substring(0, 50) 
  };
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

export const pushBalanceUpdate = async (userId, dbModels) => {
  try {
    const { User, Tournament, Prize, Theme } = dbModels;
    const userData = await handleNearbyPlayers(
      String(userId),
      null,
      { User, Tournament, Prize, Theme },
      DataScope.BALANCE,
    );

    const client = clients.get(String(userId));
    if (client) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.IDENTIFY,
          data: { user: userData },
        }),
      );
    }
  } catch (err) {
    console.error('[pushBalanceUpdate] Failed to push balance update:', err);
  }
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
// RELWORX CLIENT & HELPERS
// ============================================================================

const relworxHeaders = () => ({
  'Content-Type': 'application/json',
  Accept: 'application/vnd.relworx.v2',
  Authorization: `Bearer ${RELWORX_API_KEY}`,
});

export const validatePhone = async (msisdn) => {
  // Hardcoded test bypass
  if (msisdn === '+256712345678') return { valid: true, network: 'Test Network' };
  
  const formatted = sanitizeUgPhone(msisdn);
  
  // If sanitizeUgPhone returns null, it's not a valid UG number. 
  // Return early to bypass the API call completely.
  if (!formatted) {
    return { 
      valid: false, 
      message: 'Invalid Ugandan phone number or unsupported network prefix.' 
    }; 
    // Alternatively, you can just return null here if your app expects null on failure.
  }

  try {
    const { data } = await axios.post(
      `${RELWORX_BASE_URL}/mobile-money/validate`,
      { msisdn: formatted },
      { headers: relworxHeaders() }
    );
    return data;
  } catch (error) {
    console.error('Phone validation error:', error.response?.data?.message || error.message);
    return null;
  }
};

// ============================================================================
// FLUTTERWAVE V4 CLIENT & HELPERS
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
    const type = data?.error?.type || data?.type;
    const code = data?.error?.code || data?.code;

    if (type !== 'CUSTOMER_ALREADY_EXISTS' && code !== '1203409') {
      console.error(`Flutterwave API error:`, message, data?.error?.validation_errors || []);
    }
    const errorObj = new Error(message || 'Flutterwave request failed');
    errorObj.flwData = data;
    return Promise.reject(errorObj);
  }
);

export const flwCreateCustomer = async (customerData) => {
  try {
    const response = await flwClient.post('/customers', customerData);
    return response.data.data;
  } catch (error) {
    const isAlreadyExists = error.flwData?.error?.type === 'CUSTOMER_ALREADY_EXISTS' || error.flwData?.code === '1203409' || error.message?.includes('already exists');
    if (isAlreadyExists) {
      try {
        const res = await flwClient.get('/customers', { params: { size: 50 } });
        const existing = (res.data?.data || []).find(c => c.email === customerData.email || c.phone?.number === customerData.phone.number);
        if (existing && existing.id) return existing;
      } catch (_) { }
      const randomStr = Math.floor(Math.random() * 1000000);
      const proxyRes = await flwClient.post('/customers', {
        ...customerData,
        email: `proxy.${randomStr}@user.com`,
        phone: { country_code: "256", number: `999${randomStr}` }
      });
      return proxyRes.data.data;
    }
    throw error;
  }
};

// ============================================================================
// YO! PAYMENTS CLIENT HELPERS
// ============================================================================

/**
 * Generate RSA-SHA1 signature for secure Yo! Withdrawals (v3.48 Section 4.1)
 */
const generateYoWithdrawalSignature = (params, privateKey) => {
  if (!privateKey) return { nonce: '', signature: '' };

  const nonce = crypto.randomBytes(16).toString('hex');
  const { username, amount, account, narrative, externalRef } = params;

  // Concatenate strictly as required by the API
  const payload = `${username}${amount}${account}${narrative.substring(0, 255)}${(externalRef || '').substring(0, 255)}${nonce}`;
  
  const signer = crypto.createSign('RSA-SHA1');
  signer.update(payload);
  const signature = signer.sign(privateKey, 'base64');

  return { nonce, signature };
};

const parseYoResponse = (xml) => {
  const xmlStr = typeof xml === 'string' ? xml : String(xml);
  const getTag = (tag) => {
    // [\s\S]*? handles potential newlines, and 'i' makes tag matching case-insensitive
    const match = xmlStr.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
    return match ? match[1].trim() : null;
  };
  return {
    status: getTag('Status'),
    statusCode: getTag('StatusCode'),
    statusMessage: getTag('StatusMessage'), 
    transactionReference: getTag('TransactionReference'),
    errorMessage: getTag('ErrorMessage'),
    transactionStatus: getTag('TransactionStatus'),
  };
};

// ============================================================================
// DEPOSIT — Dynamically Routed
// ============================================================================

export const mobileMoneyPayment = async (user, { amount, description = 'Account Deposit', meta = {} }, models) => {
  const transactionId = generateId(16);
  const Transaction = getTransactionModel(models);

  if (!user?.phoneNumber) throw new Error('Invalid user data: Missing phone number');

  const msisdn = formatMsisdn(user.phoneNumber);
  if (!msisdn) throw new Error('Invalid phone number format');

  const validation = await validatePhone(msisdn);
  if (!validation || (!validation.success && !validation.valid)) {
    throw new Error('Identity verification failed. Please check the number.');
  }

  const msisdn256 = sanitizeUgPhone(msisdn);
  const localPhoneNumber = msisdn.replace('+256', '').replace(/^0+/, '');
  const amountWithFee = Number(amount);
  
  const config = await getActiveProcessors(models);
  const processor = config.deposit;

  await createPendingTx(
    {
      transactionId,
      userId: String(user._id),
      msisdn: msisdn256,
      amount,
      meta: { ...meta, totalBilled: amountWithFee, customerName: validation?.customer_name, provider: processor },
      type: 'BUY',
    },
    Transaction,
  );

  try {
    if (processor === PAYMENT_PROVIDERS.FLUTTERWAVE) {
      const network = getUgandaNetwork(msisdn256);
      const validName = validation?.customer_name || validation?.name || user.names || '';
      const { first, last } = formatFlwName(validName);

      const customer = await flwCreateCustomer({
        name: { first, last },
        phone: { country_code: "256", number: localPhoneNumber },
        email: `${localPhoneNumber}.${user._id}@user.com`
      });

      const paymentMethodRes = await flwClient.post('/payment-methods', {
        type: "mobile_money", mobile_money: { country_code: "256", network, phone_number: localPhoneNumber }
      });

      const chargePayload = {
        amount: amountWithFee,
        currency: CURRENCY,
        payment_method_id: paymentMethodRes.data.data.id,
        customer_id: customer.id,
        reference: transactionId,
        redirect_url: process.env.PAYMENT_CALLBACK_URL || 'https://your-callback.com',
        meta: { ...meta, totalBilled: amountWithFee }
      };

      const charge = await flwClient.post('/charges', chargePayload);
      return { ...charge.data.data, transactionId, provider: PAYMENT_PROVIDERS.FLUTTERWAVE };

    } else if (processor === PAYMENT_PROVIDERS.YO) {
      
      const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
        <AutoCreate>
          <Request>
            <APIUsername>${YO_API_USERNAME}</APIUsername>
            <APIPassword>${YO_API_PASSWORD}</APIPassword>
            <Method>acdepositfunds</Method>
            <NonBlocking>TRUE</NonBlocking>
            <Amount>${amountWithFee}</Amount>
            <Account>${msisdn256.replace('+', '')}</Account>
            <Narrative>${description || 'Account Deposit'}</Narrative>
            <ExternalReference>${transactionId}</ExternalReference>
            <InstantNotificationUrl>${WEBHOOK_URL}</InstantNotificationUrl>
            <FailureNotificationUrl>${WEBHOOK_URL}</FailureNotificationUrl>
          </Request>
        </AutoCreate>`;

      const { data } = await axios.post(getYoEndpoint(YO_ENVIRONMENT), xmlPayload, {
        headers: { 
          'Content-Type': 'text/xml',
          'Content-transfer-encoding': 'text' // Mandatory for Yo! API
        },
        responseType: 'text' // Guarantee Axios passes the raw XML string
      });


      const response = parseYoResponse(data);
      if (response.status !== 'OK') {
         throw new Error(response.statusMessage || response.errorMessage || `Yo! deposit failed with code ${response.statusCode}`);
      }

      // Check synchronous resolution
      if (response.transactionStatus === 'SUCCEEDED') {
        await depositApi({ transactionId, provider: PAYMENT_PROVIDERS.YO }, models);
        await pushBalanceUpdate(user._id, models); 
        return { status: 'success', transactionId, provider: PAYMENT_PROVIDERS.YO, reference: response.transactionReference };
      } else if (response.transactionStatus === 'FAILED') {
        await depositFailed({ transactionId, message: response.errorMessage, provider: PAYMENT_PROVIDERS.YO }, models);
        await pushBalanceUpdate(user._id, models); 
        throw new Error(response.errorMessage || 'Yo! deposit transaction failed');
      }

      // Status was Pending / Indeterminate
      await updateTxStatus(transactionId, 'PENDING', {
        provider: PAYMENT_PROVIDERS.YO,
        yoTransactionReference: response.transactionReference
      }, Transaction);

      return { status: 'pending', transactionId, provider: PAYMENT_PROVIDERS.YO, reference: response.transactionReference };

    } else if (processor === PAYMENT_PROVIDERS.MOMO_AGENT) {
      return { status: 'pending', message: 'Manual processing', transactionId, provider: PAYMENT_PROVIDERS.MOMO_AGENT };

    } else {
      const payload = {
        account_no: RELWORX_ACCOUNT_NO,
        reference: transactionId,
        msisdn: msisdn256,
        currency: CURRENCY,
        amount: amountWithFee,
        description: description || 'Account Deposit'
      };

      const { data } = await axios.post(`${RELWORX_BASE_URL}/mobile-money/request-payment`, payload, {
        headers: relworxHeaders()
      });

      return { ...data, transactionId, provider: PAYMENT_PROVIDERS.RELWORX };
    }

  } catch (error) {
    console.error(`[${processor}] Mobile Money Request Error:`, error.response?.data || error.message);
    await updateTxStatus(transactionId, 'FAILED', { 
      provider: processor, 
      failureReason: error.response?.data?.message || error.message 
    }, Transaction).catch(() => { });

    throw new Error(error.response?.data?.message || error.message || 'Payment request failed');
  }
};

// ============================================================================
// WITHDRAWAL — Dynamically Routed Payout
// ============================================================================

export const sendPayment = async (userId, { amount, phoneNumber, description = 'Withdrawal', meta = {}, customerName }, models) => {
  const { User } = models || {};
  const transactionId = generateId(16);
  const Transaction = getTransactionModel(models);

  if (!User) throw new Error('User model not provided');

  const user = await User.findOne({ _id: userId });
  if (!user) throw new Error('User not found');
  
  const deductionAmount = meta.totalDeduction || amount; 
  if ((user.balance || 0) < deductionAmount) throw new Error('Insufficient balance');

  const initialMsisdn = formatMsisdn(phoneNumber || user.phoneNumber);
  if (!initialMsisdn) throw new Error('Invalid phone number');

  const msisdn256 = sanitizeUgPhone(initialMsisdn);
  
  const config = await getActiveProcessors(models);
  const processor = config.withdrawal;

  try {
    await createPendingTx(
      {
        transactionId,
        userId: String(user._id),
        msisdn: msisdn256,
        amount: deductionAmount,
        meta: { ...meta, description, principal: amount, provider: processor },
        type: 'WITHDRAWAL',
      },
      Transaction,
    );

    // Deduct immediately on initiation
    await User.findOneAndUpdate({ _id: userId }, { $inc: { balance: -deductionAmount } }, { new: true });
    
    if (processor === PAYMENT_PROVIDERS.FLUTTERWAVE) {
      const network = getUgandaNetwork(msisdn256);
      const rawPhone = msisdn256.replace('+', ''); 
      const validName = customerName || user.names || `${user.firstName || ''} ${user.lastName || ''}`;
      const { first, last } = formatFlwName(validName);

      const payload = {
        action: "instant",
        type: "mobile_money",
        narration: description || 'Withdrawal',
        reference: transactionId,
        payment_instruction: {
          source_currency: CURRENCY,
          destination_currency: CURRENCY, 
          amount: { applies_to: "destination_currency", value: Number(amount) },
          recipient: {
            name: { first: first, last: last },
            mobile_money: { network: network, msisdn: rawPhone }
          }
        }
      };

      const { data } = await flwClient.post('/direct-transfers', payload, {
        headers: { 'X-Idempotency-Key': transactionId }
      });
      
      await updateTxStatus(transactionId, 'PENDING', { provider: PAYMENT_PROVIDERS.FLUTTERWAVE }, Transaction);
      return { ...data.data, transactionId, provider: PAYMENT_PROVIDERS.FLUTTERWAVE };

    } else if (processor === PAYMENT_PROVIDERS.YO) {
      
      // Generate RSA-SHA1 Authentication Signature (if private key is present)
      console.log('==========YO_PRIVATE_KEY==========',YO_PRIVATE_KEY);
      
      const { nonce, signature } = generateYoWithdrawalSignature({
        username: YO_API_USERNAME,
        amount: Number(amount),
        account: msisdn256.replace('+', ''),
        narrative: description || 'Withdrawal',
        externalRef: transactionId
      }, YO_PRIVATE_KEY);

      const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
        <AutoCreate>
          <Request>
            <APIUsername>${YO_API_USERNAME}</APIUsername>
            <APIPassword>${YO_API_PASSWORD}</APIPassword>
            <Method>acwithdrawfunds</Method>
            <NonBlocking>TRUE</NonBlocking>
            <Amount>${Number(amount)}</Amount>
            <Account>${msisdn256.replace('+', '')}</Account>
            <Narrative>${description || 'Withdrawal'}</Narrative>
            <ExternalReference>${transactionId}</ExternalReference>
            ${nonce ? `<PublicKeyAuthenticationNonce>${nonce}</PublicKeyAuthenticationNonce>` : ''}
            ${signature ? `<PublicKeyAuthenticationSignatureBase64>${signature}</PublicKeyAuthenticationSignatureBase64>` : ''}
          </Request>
        </AutoCreate>`;

      console.log(xmlPayload);
      

      const { data } = await axios.post(getYoEndpoint(YO_ENVIRONMENT), xmlPayload, {
        headers: { 
          'Content-Type': 'text/xml',
          'Content-transfer-encoding': 'text' // Mandatory for Yo! API
        },
        responseType: 'text' // Guarantee Axios passes the raw XML string
      });

      const response = parseYoResponse(data);
      if (response.status !== 'OK') {
         throw new Error(response.statusMessage || response.errorMessage || `Yo! withdrawal failed with code ${response.statusCode}`);
      }

      // Check synchronous resolution
      if (response.transactionStatus === 'SUCCEEDED') {
        await withdrawalApi({ transactionId, provider: PAYMENT_PROVIDERS.YO }, models);
        await pushBalanceUpdate(userId, models); 
        return { status: 'success', transactionId, provider: PAYMENT_PROVIDERS.YO, reference: response.transactionReference };
      } else if (response.transactionStatus === 'FAILED') {
        await withdrawalFailed({ transactionId, message: response.errorMessage, provider: PAYMENT_PROVIDERS.YO }, models);
        await pushBalanceUpdate(userId, models); 
        throw new Error(response.errorMessage || 'Yo! withdrawal transaction failed');
      }

      // Status was Pending / Indeterminate
      await updateTxStatus(transactionId, 'PENDING', { 
        provider: PAYMENT_PROVIDERS.YO,
        yoTransactionReference: response.transactionReference 
      }, Transaction);
      
      return { status: 'pending', transactionId, provider: PAYMENT_PROVIDERS.YO, reference: response.transactionReference };

    } else if (processor === PAYMENT_PROVIDERS.MOMO_AGENT) {
      await updateTxStatus(transactionId, 'PENDING', { provider: PAYMENT_PROVIDERS.MOMO_AGENT }, Transaction);
      return { status: 'pending', message: 'Agent will process', transactionId, provider: PAYMENT_PROVIDERS.MOMO_AGENT };

    } else {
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

      await updateTxStatus(transactionId, 'PENDING', { provider: PAYMENT_PROVIDERS.RELWORX }, Transaction);
      return { ...data, transactionId, provider: PAYMENT_PROVIDERS.RELWORX };
    }

  } catch (error) {
    console.error(`[${processor}] Payout Initialization Failed:`, error.response?.data || error.message);

    await updateTxStatus(transactionId, 'FAILED', { 
      provider: processor, 
      failureReason: error.response?.data?.message || error.message 
    }, Transaction).catch(() => { });

    // Refund user balance on failure
    await User.findOneAndUpdate({ _id: userId }, { $inc: { balance: deductionAmount } });

    throw new Error(error.response?.data?.message || error.message || 'Transfer initiation failed');
  }
};

// ============================================================================
// TRANSACTION HOOKS
// ============================================================================

export const depositApi = async ({ transactionId, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });

  if (!tx || tx.status === 'SUCCESS') return { alreadyProcessed: true };

  await updateTxStatus(transactionId, 'SUCCESS', { provider: provider || tx.meta?.provider, failureReason: null }, Transaction);
  const updated = await User.findOneAndUpdate({ _id: tx.userId }, { $inc: { balance: tx.amount } }, { new: true });
  return { alreadyProcessed: false, newBalance: updated.balance };
};

export const depositFailed = async ({ transactionId, message, provider }, models) => {
  const { Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });

  if (tx?.status === 'FAILED' || tx?.status === 'SUCCESS') return { alreadyProcessed: true };

  await updateTxStatus(transactionId, 'FAILED', { failureReason: message, provider: provider || tx.meta?.provider }, Transaction);
  return { alreadyProcessed: false };
};

export const withdrawalApi = async ({ transactionId, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });

  if (!tx || tx.status === 'SUCCESS') return { alreadyProcessed: true };

  await updateTxStatus(transactionId, 'SUCCESS', { provider: provider || tx.meta?.provider, failureReason: null }, Transaction);
  const user = await User.findById(tx.userId);
  return { alreadyProcessed: false, newBalance: user?.balance ?? 0 };
};

export const withdrawalFailed = async ({ transactionId, message, provider }, models) => {
  const { User, Transaction } = models;
  const tx = await Transaction.findOne({ transactionId });
  
  if (tx?.status === 'FAILED' || tx?.status === 'SUCCESS') return { alreadyProcessed: true };
  
  await updateTxStatus(transactionId, 'FAILED', { failureReason: message, provider: provider || tx.meta?.provider }, Transaction);
  
  if (tx?.amount) {
    await User.findOneAndUpdate({ _id: tx.userId }, { $inc: { balance: tx.amount } });
  }
  return { alreadyProcessed: false };
};

// ============================================================================
// ADMIN EXPRESS CONTROLLERS
// ============================================================================

export const getPaymentConfigEndpoint = async (req, res, models) => {
  try {
    const config = await getActiveProcessors(models);
    return res.status(200).json({ success: true, config });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Failed to fetch configuration' });
  }
};

export const updatePaymentConfigEndpoint = async (req, res, models) => {
  const { depositProcessor, withdrawalProcessor } = req.body;
  const PaymentConfig = getPaymentConfigModel(models);

  if (!PaymentConfig) {
    return res.status(500).json({ success: false, message: 'PaymentConfig model not found in DB.' });
  }

  const allowed = Object.values(PAYMENT_PROVIDERS);
  const depUpper = depositProcessor?.toUpperCase();
  const withUpper = withdrawalProcessor?.toUpperCase();

  if ((depUpper && !allowed.includes(depUpper)) || (withUpper && !allowed.includes(withUpper))) {
    return res.status(400).json({ success: false, message: `Invalid processor name. Must be one of: ${allowed.join(', ')}` });
  }

  try {
    let config = await PaymentConfig.findOne({});
    if (!config) {
      config = new PaymentConfig({
        depositProcessor: depUpper || PAYMENT_PROVIDERS.RELWORX,
        withdrawalProcessor: withUpper || PAYMENT_PROVIDERS.RELWORX
      });
    } else {
      if (depUpper) config.depositProcessor = depUpper;
      if (withUpper) config.withdrawalProcessor = withUpper;
    }
    await config.save();
    
    return res.status(200).json({ success: true, message: 'Payment processors updated successfully', config });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Failed to update configuration' });
  }
};

// ============================================================================
// EXPORTS
// ============================================================================

export default {
  PAYMENT_PROVIDERS,
  validatePhone,
  mobileMoneyPayment,
  sendPayment,
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
  getActiveProcessors,
  getPaymentConfigEndpoint,
  updatePaymentConfigEndpoint,
  calcWithdrawalBreakdown,
  safeError,
  TRANSACTION_TYPES,
  MAX_DAILY_WITHDRAWAL,
  WITHDRAWAL_TIERS,
  sanitizeUgPhone,
  formatMsisdn,
  pushBalanceUpdate,
};