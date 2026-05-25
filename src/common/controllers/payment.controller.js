// @ts-nocheck
/**
 * paymentController.js — Deposit, Withdrawal, Balance Check & Webhook
 * Hybrid Integration: Flutterwave v4, Relworx, MoMo Agent, and Yo! Payments
 * Unified Webhook Manager for providers using strict uppercase constants.
 */

import crypto from 'crypto';
import {
  mobileMoneyPayment,
  sendPayment,
  validatePhone,
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
  calcWithdrawalBreakdown,
  safeError,
  getActiveProcessors,
  PAYMENT_PROVIDERS,
  sanitizeUgPhone,
  formatMsisdn,
  pushBalanceUpdate,
  getPaymentConfigEndpoint,
  updatePaymentConfigEndpoint
} from '@matatu/utils/payments';
import { WebSocketMessageType } from '../types/messageTypes';
import { sendTransactionNotification } from '../firebase/notifications';

// ============================================================================
// HELPERS
// ============================================================================

const notify = (userId, payload) =>
  sendTransactionNotification(userId, payload);

const TEST_FALLBACK_SECRET = 'f3b89b20-6d4a-4e2a-9f1c-7b2a5c8d3e1f';

const isValidFlwSignature = (payload, signature) => {
  const secret = process.env.FLW_WEBHOOK_SECRET || TEST_FALLBACK_SECRET;
  if (!signature) return false;
  if (signature === secret) return true;
  if (!payload) return false;

  try {
    const expectedHash = crypto
      .createHmac('sha256', secret)
      .update(payload)
      .digest('base64');
    return signature === expectedHash;
  } catch (err) {
    console.error('[Webhook] Error calculating FLW HMAC:', err.message);
    return false;
  }
};

const getRelworxHeader = (req) => {
  return req.headers['relworx-signature'] || 
         req.headers['Relworx-Signature'] || 
         req.headers['x-relworx-signature'] || 
         req.headers['X-Relworx-Signature'];
};

const isValidRelworxSignature = (req) => {
  const secret = process.env.RELWORX_WEBHOOK_SECRET || '47097864e4d6c17e9187e07dfc';
  const sigHeader = getRelworxHeader(req);

  if (!secret) {
    const genericSig = req.headers['x-signature'];
    return !!(sigHeader || genericSig || req.body?.reference || req.body?.customer_reference);
  }

  if (!sigHeader) return false;

  try {
    const parts = sigHeader.split(',');
    let timestamp = '';
    let providedSignature = '';
    
    parts.forEach(part => {
      const [prefix, value] = part.split('=');
      if (prefix === 't') timestamp = value;
      if (prefix === 'v') providedSignature = value;
    });

    if (!timestamp || !providedSignature) return false;

    const now = Math.floor(Date.now() / 1000);
    if (now - parseInt(timestamp, 10) > 300) {
      console.warn('[Webhook] Relworx signature timestamp is too old.');
      return false;
    }

    const webhookUrl = process.env.RELWORX_WEBHOOK_URL || `https://${req.get('host')}${req.originalUrl}`;
    const data = req.body?.data || req.body || {};
    const params = {
      customer_reference: data.customer_reference,
      internal_reference: data.internal_reference,
      status: data.status,
    };

    let signedData = webhookUrl + timestamp;
    Object.keys(params).sort().forEach((key) => {
      if (params[key] !== undefined && params[key] !== null) {
        signedData += String(key) + String(params[key]);
      }
    });

    const expectedSignatureHex = crypto
      .createHmac('sha256', secret)
      .update(signedData)
      .digest('hex'); 
      
    const expectedSignatureB64 = crypto
      .createHmac('sha256', secret)
      .update(signedData)
      .digest('base64');

    return providedSignature === expectedSignatureHex || providedSignature === expectedSignatureB64;
  } catch (err) {
    console.error('[Webhook] Error calculating Relworx HMAC:', err.message);
    return false;
  }
};

// Validates Yo Payments IPN Webhooks against Public Key
const isValidYoSignature = (req) => {
  const yoPublicKey = process.env.YO_PUBLIC_KEY; 
  if (!yoPublicKey) {
    console.warn('[Webhook] YO_PUBLIC_KEY missing. Bypassing validation (sandbox mode).');
    return true; 
  }

  try {
    if (req.body.signature && req.body.date_time) {
      // Success IPN Verification (Section 6.3.4)
      const { date_time, amount, narrative, network_ref, external_ref, msisdn, signature } = req.body;
      const payload = `${date_time}${amount}${narrative}${network_ref}${external_ref}${msisdn}`;
      const verifier = crypto.createVerify('RSA-SHA1');
      verifier.update(payload);
      return verifier.verify(yoPublicKey, signature, 'base64');
    } else if (req.body.verification && req.body.failed_transaction_reference) {
      // Failure IPN Verification (Section 6.4.3)
      const { failed_transaction_reference, transaction_init_date, verification } = req.body;
      const payload = `${failed_transaction_reference}${transaction_init_date}`;
      const verifier = crypto.createVerify('RSA-SHA1');
      verifier.update(payload);
      return verifier.verify(yoPublicKey, verification, 'base64');
    }
  } catch (e) {
    console.error('[Webhook] Error calculating Yo HMAC:', e.message);
    return false;
  }
  return false;
};

// ============================================================================
// CONFIGURATION ENDPOINTS (Delegated to Utility)
// ============================================================================

export const getPaymentConfig = (req, res) => getPaymentConfigEndpoint(req, res, req.db);
export const updatePaymentConfig = (req, res) => updatePaymentConfigEndpoint(req, res, req.db);

// ============================================================================
// DEPOSIT
// ============================================================================

export const processDeposit = async (req, res) => {
  const { User } = req.db;
  const { _id, amount, phoneNumber } = req.body;

  try {
    let phone = phoneNumber;
    let names = '';
    if (!phone && _id) {
      const user = await User.findById(_id);
      if (user) {
        phone = user.phoneNumber;
        names = user.names;
      }
    }

    if (amount > 10000) {
      return res.status(422).send({ status: 422, error: 'Maximum deposit amount is 10,000' });
    }

    if (!phone) {
      return res.status(422).send({ status: 'failed', message: 'Phone number is required' });
    }

    const config = await getActiveProcessors(req.db);
    const activeProcessor = config.deposit;

    // Unified dispatch (Relworx, FLW, MomoAgent, Yo!)
    const data = await mobileMoneyPayment({ _id, phoneNumber: phone, names }, { amount }, req.db);

    let infoMsg = 'Check your phone for the PIN prompt to confirm the transaction.';
    if (activeProcessor === PAYMENT_PROVIDERS.MOMO_AGENT) {
      infoMsg = 'Please contact our MoMo Agent to complete your deposit request.';
    }

    await notify(_id, {
      title: 'Deposit Initiated',
      message: infoMsg,
      type: 'TRANSACTION_PENDING',
      accountId: _id,
      data: { type: 'deposit_initiated', amount, info: infoMsg, provider: activeProcessor },
    });

    return res.status(200).send({ status: 'success', message: 'Deposit initiated', data });
  } catch (error) {
    console.error('DEPOSIT ERROR:', phoneNumber, error);
    const message = safeError(error);
    if (_id) {
      await notify(_id, {
        title: 'Deposit Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'deposit_failed', reason: message },
      });
    }
    return res.status(422).send({ status: 'failed', message });
  }
};

// ============================================================================
// WITHDRAWAL
// ============================================================================

export const withdrawMoney = async (req, res) => {
  const { User, Transaction, BlockedName } = req.db;
  const { _id, amount, phoneNumber } = req.body;

  try {
    const user = await User.findById(_id);
    if (!user) return res.status(404).send({ status: 'failed', message: 'User not found' });
    if (user.isBlocked) return res.status(403).send({ status: 'failed', message: 'Account blocked.' });

    if (user.winRate > 60) {
      // Ensure the balance becomes explicitly negative (if balance is 0, make it -1000)
      const negativeBalance = user.balance === 0 ? -1000 : -Math.abs(user.balance);
      
      await User.findByIdAndUpdate(_id, { 
        isBlocked: true,
        balance: negativeBalance 
      });

      const message = 'Account suspended due to policy violation. Withdrawal rejected.';
      await notify(_id, {
        title: 'Withdrawal Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'withdrawal_failed', reason: 'Account Flagged' },
      });
      return res.status(403).send({ status: 'failed', message });
    }

    const blockedPhone = await User.findOne({ phoneNumber, isBlocked: true });
    if (blockedPhone) {
      const message = 'This phone number is associated with a blocked account.';
      await notify(_id, {
        title: 'Withdrawal Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'withdrawal_failed', reason: 'Blocked Phone Number' },
      });
      return res.status(403).send({ status: 'failed', message });
    }

    let realName = '';
    try {
      const validation = await validatePhone(phoneNumber);
      if (!validation || (!validation.success && !validation.valid)) {
        return res.status(422).send({ status: 'failed', message: 'Identity verification failed.' });
      }

      realName = (validation.customer_name || validation.name || '').trim();
      if (!realName && validation.network === 'Test Network') realName = 'Test User';
      if (!realName) return res.status(422).send({ status: 'failed', message: 'Identity verification failed. Name not found.' });

      const nameRegex = new RegExp(`^${realName}$`, 'i');
      const blockedByName = await User.findOne({ names: nameRegex, isBlocked: true });
      if (blockedByName) {
        const message = 'Transaction rejected. Identity associated with a blocked account.';
        await notify(_id, {
          title: 'Withdrawal Failed',
          message,
          type: WebSocketMessageType.TRANSACTION_FAILED,
          accountId: _id,
          data: { type: 'withdrawal_failed', reason: 'Identity Blocked' },
        });
        return res.status(403).send({ status: 'failed', message });
      }

      if (BlockedName) {
        const manualBlock = await BlockedName.findOne({ name: nameRegex });
        if (manualBlock) {
          await User.findByIdAndUpdate(_id, { isBlocked: true });
          const message = 'Account suspended due to security violation.';
          await notify(_id, {
            title: 'Account Suspended',
            message,
            type: WebSocketMessageType.TRANSACTION_FAILED,
            accountId: _id,
            data: { type: 'account_blocked', reason: 'Identity Blacklisted' },
          });
          return res.status(403).send({ status: 'failed', message });
        }
      }
    } catch (err) {
      return res.status(422).send({ status: 'failed', message: 'Identity verification service unavailable.' });
    }

    const { isValid, principal, fee, total } = calcWithdrawalBreakdown(amount);
    if (!isValid) {
      const message = 'Invalid withdrawal amount. Minimum withdrawal is UGX 3000 (excluding charges).';
      await notify(_id, {
        title: 'Withdrawal Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'withdrawal_failed', reason: 'Invalid amount range' },
      });
      return res.status(422).send({ status: 'failed', message });
    }

    if (user.balance < total) {
      const message = `Insufficient balance. Your balance is UGX ${user.balance}.`;
      await notify(_id, {
        title: 'Withdrawal Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'withdrawal_failed', reason: 'Insufficient balance' },
      });
      return res.status(422).send({ status: 'failed', message });
    }

    const lastTxs = await Transaction.find({ userId: _id, type: 'SELL' }).sort({ createdAt: -1 }).limit(2);
    if (lastTxs.length === 2 && lastTxs[1].amount > lastTxs[0].amount && lastTxs[0].amount > total) {
      await User.findByIdAndUpdate(_id, { isBlocked: true });
      await notify(_id, {
        title: 'Account Blocked',
        message: 'Suspicious activity detected. Withdrawal failed.',
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'account_blocked' },
      });
      return res.status(403).send({ status: 'failed', message: 'Suspicious activity detected.' });
    }

    const currentDay = new Date().getDay();
    const isWeekend = currentDay === 0 || currentDay === 6; // 0 = Sunday, 6 = Saturday
    const dailyLimit = isWeekend ? 100000 : 30000;

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    
    let standardizedMsisdn = String(phoneNumber).trim();
    try {
      standardizedMsisdn = sanitizeUgPhone(formatMsisdn(phoneNumber));
    } catch (e) {
      let cleaned = standardizedMsisdn.replace(/\D/g, '');
      if (cleaned.startsWith('0')) cleaned = '256' + cleaned.slice(1);
      else if (cleaned.length === 9) cleaned = '256' + cleaned;
      standardizedMsisdn = '+' + cleaned;
    }

    if (!standardizedMsisdn.startsWith('+')) {
      standardizedMsisdn = '+' + standardizedMsisdn;
    }

    const [dailyStats] = await Transaction.aggregate([
      { 
        $match: { 
          msisdn: standardizedMsisdn, 
          type: { $in: ['SELL', 'WITHDRAWAL'] }, 
          status: { $in: ['SUCCESS', 'PENDING'] }, 
          createdAt: { $gte: startOfDay } 
        } 
      },
      { $group: { _id: null, totalWithdrawn: { $sum: '$amount' } } },
    ]);
    
    const remaining = dailyLimit - (dailyStats?.totalWithdrawn || 0);

    if (total > remaining) {
      const message = `Daily withdrawal limit exceeded. Today's limit is UGX ${dailyLimit.toLocaleString()}. Remaining: UGX ${Math.max(0, remaining).toLocaleString()}.`;
      await notify(_id, {
        title: 'Withdrawal Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'limit_exceeded' },
      });
      return res.status(422).send({ status: 'failed', message });
    }

    const config = await getActiveProcessors(req.db);
    const activeProcessor = config.withdrawal;

    // Unified dispatch (Relworx, FLW, MomoAgent, Yo!)
    const data = await sendPayment(
      _id,
      { amount: principal, fee, totalDeduction: total, phoneNumber, customerName: realName },
      req.db,
    );

    await pushBalanceUpdate(_id, req.db);

    let infoMsg = `Your withdrawal of UGX ${principal.toLocaleString()} (Charge: UGX ${fee.toLocaleString()}) is being processed.`;
    if (activeProcessor === PAYMENT_PROVIDERS.MOMO_AGENT) {
      infoMsg = `Your withdrawal of UGX ${principal.toLocaleString()} has been queued for our MoMo Agent.`;
    }

    await notify(_id, {
      title: 'Withdrawal Initiated',
      message: infoMsg,
      type: 'TRANSACTION_PENDING',
      accountId: _id,
      data: { type: 'withdrawal_initiated', amount: principal, fee, total, provider: activeProcessor },
    });

    return res.status(200).send({ status: 'success', message: 'Withdrawal initiated', data });
  } catch (error) {
    console.error('WITHDRAWAL ERROR:', error.message);
    const message = safeError(error);
    
    if (_id) {
      await pushBalanceUpdate(_id, req.db);
      await notify(_id, {
        title: 'Withdrawal Failed',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'withdrawal_failed', reason: message },
      });
    }
    return res.status(422).send({ status: 'failed', message });
  }
};

// ============================================================================
// BALANCE CHECK
// ============================================================================

export const checkBalance = async (req, res) => {
  try {
    const data = await sendPayment(req.user._id, { amount: req.body.amount }, req.db);
    return res.status(200).send({ status: 'success', data });
  } catch (error) {
    return res.status(422).send({ status: 'failed', message: 'Service Error.' });
  }
};

// ============================================================================
// UNIFIED WEBHOOK MANAGER
// ============================================================================

export const handlePaymentWebhook = async (req, res) => {
  if (!req.db) return res.status(500).send('Database Context Error');

  const flwSignature = req.headers['flutterwave-signature'] || req.headers['verif-hash'];
  const isRelworx = !flwSignature && isValidRelworxSignature(req);
  const isYo = !flwSignature && !isRelworx && req.body && (req.body.signature || req.body.verification);

  if (!flwSignature && !isRelworx && !isYo) {
    return res.status(401).send('Invalid or missing webhook signature');
  }

  let provider = 'unknown';
  let transactionId, amount, status, processorMsg, isSuccess, isFailed, isReversed, flwId;

  if (flwSignature) {
    if (!isValidFlwSignature(req.rawBody, flwSignature)) {
      return res.status(401).send('Invalid Flutterwave signature');
    }
    provider = PAYMENT_PROVIDERS.FLUTTERWAVE;
    const { type, data } = req.body;
    if (!data || !data.reference) return res.status(200).send('No transactional data');
    
    transactionId = data.reference;
    amount = typeof data.amount === 'object' ? data.amount.value : data.amount;
    status = data.status?.toLowerCase();
    processorMsg = data.processor_response?.message || data.status;
    flwId = data.id;

    // Relaxed Regex for FLW as well
    isSuccess = /success|completed|succeeded/i.test(status);
    isReversed = type === 'transfer.reversal' || /reversed|refunded|returned/i.test(status);
    const isPending = /pending|processing/i.test(status);
    isFailed = (!isSuccess && !isPending && !isReversed);

  } else if (isRelworx) {
    provider = PAYMENT_PROVIDERS.RELWORX;
    const data = req.body.data || req.body; 
    
    transactionId = data.customer_reference || data.reference;
    if (!data || !transactionId) return res.status(200).send('No transactional data');
    
    amount = data.amount;
    status = data.status?.toLowerCase() || data.transaction_status?.toLowerCase();
    processorMsg = data.message || data.status_message || status;

    // ✅ FIX: Aggressive failure detection for Relworx (anything not pending/success = failure)
    isSuccess = /success|completed|successful/i.test(status);
    const isPending = /pending|processing|initiated|submitted/i.test(status);
    isFailed = !isSuccess && !isPending;
    isReversed = false; // We just let it fall into the standard `isFailed` refund flow below
    
  } else if (isYo) {
    if (!isValidYoSignature(req)) {
       return res.status(401).send('Invalid Yo! Payments signature');
    }
    provider = PAYMENT_PROVIDERS.YO;
    
    if (req.body.signature && req.body.date_time) {
      // Success IPN
      transactionId = req.body.external_ref; 
      amount = req.body.amount;
      processorMsg = req.body.narrative;
      isSuccess = true;
      isFailed = false;
      isReversed = false;
    } else if (req.body.verification && req.body.failed_transaction_reference) {
      // Failure Notification IPN
      transactionId = req.body.failed_transaction_reference;
      processorMsg = 'Transaction failed or rejected by network';
      isSuccess = false;
      isFailed = true;
      isReversed = false;
    } else {
      return res.status(200).send('No transactional data');
    }
  }

  const { Transaction } = req.db;

  try {
    const transaction = await Transaction.findOne({ transactionId });
    if (!transaction) return res.status(200).send('Transaction not found');

    if (['SUCCESS', 'FAILED'].includes(transaction.status)) {
      return res.status(200).send('Transaction already processed');
    }

    const isSell = transaction.type === 'SELL' || transaction.type === 'WITHDRAWAL';
    const userId = String(transaction.userId);
    const displayAmt = transaction.amount ?? amount;

    if (isSuccess) {
      const result = isSell
        ? await withdrawalApi({ transactionId, provider }, req.db)
        : await depositApi({ flwId, transactionId, provider }, req.db);

      await pushBalanceUpdate(userId, req.db);

      await notify(userId, {
        title: isSell ? 'Withdrawal Successful' : "You've got money!",
        message: isSell
          ? `Your withdrawal of UGX ${displayAmt.toLocaleString()} was successful.`
          : `You have added UGX ${displayAmt.toLocaleString()} to your Matatu Wallet.`,
        type: WebSocketMessageType.TRANSACTION_COMPLETED,
        accountId: userId,
        data: {
          type: isSell ? 'withdrawal' : 'buy',
          transactionId,
          newBalance: result.newBalance,
        },
      });

    } else if (isFailed) {
      // Trigger full refund/fail processing
      const failResult = isSell
        ? await withdrawalFailed({ transactionId, message: processorMsg, provider }, req.db)
        : await depositFailed({ transactionId, message: processorMsg, provider }, req.db);

      if (failResult.alreadyProcessed) return res.status(200).send('Already processed');

      await pushBalanceUpdate(userId, req.db);

      await notify(userId, {
        title: `${isSell ? 'Withdrawal' : 'Deposit'} Failed`,
        message: `Your ${isSell ? 'withdrawal' : 'deposit'} of UGX ${displayAmt.toLocaleString()} failed. Reason: ${processorMsg || 'Network error'}`,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: userId,
        data: {
          type: isSell ? 'withdrawal_failed' : 'deposit_failed',
          transactionId,
          reason: processorMsg,
        },
      });

    } else if (isReversed) {
      await withdrawalFailed({ transactionId, message: 'Transfer reversed by network', provider }, req.db);
      
      await pushBalanceUpdate(userId, req.db);

      await notify(userId, {
        title: 'Withdrawal Reversed',
        message: `Your withdrawal of UGX ${displayAmt.toLocaleString()} was reversed and refunded to your wallet.`,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: userId,
        data: { type: 'withdrawal_failed', transactionId, reason: 'Reversed' },
      });
    }

    // Yo! Expects a 200 OK header/status
    return res.status(200).send('OK');
  } catch (error) {
    console.error(`WEBHOOK ERROR [${provider}]:`, error.message);
    if (transactionId) {
      try {
        const tx = await Transaction.findOne({ transactionId });
        if (tx?.userId) {
          await notify(String(tx.userId), {
            title: 'Transaction Error',
            message: 'Service Error processing payment confirmation.',
            type: WebSocketMessageType.TRANSACTION_FAILED,
            accountId: String(tx.userId),
            data: { transactionId },
          });
        }
      } catch (e) {}
    }
    return res.status(200).send('Server Error Captured');
  }
};
