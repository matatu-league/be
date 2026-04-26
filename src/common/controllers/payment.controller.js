// @ts-nocheck
/**
 * paymentController.js — Deposit, Withdrawal, Balance Check & Webhook
 * Hybrid Integration: Flutterwave v4, Relworx, and Momo Agent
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
  MAX_DAILY_WITHDRAWAL,
  getActiveProcessors,
  PAYMENT_PROVIDERS, // <-- Imported strict constants
} from '../../matatu/utils/payments';
import { WebSocketMessageType } from '../types/messageTypes';
import { sendTransactionNotification } from '../firebase/notifications';
import {
  handleNearbyPlayers,
  DataScope,
} from '@matatu/websocket/handlers/handleNearbyPlayers';
import { clients } from '@matatu/websocket/state';

// ============================================================================
// HELPERS
// ============================================================================

const notify = (userId, payload) =>
  sendTransactionNotification(userId, payload);

const pushBalanceUpdate = async (userId, dbModels) => {
  try {
    const { User, Tournament, Prize, Theme } = dbModels;
    const userData = await handleNearbyPlayers(
      userId,
      null,
      { User, Tournament, Prize, Theme },
      DataScope.BALANCE,
    );

    const client = clients.get(userId);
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
  // Check all possible casing variations depending on the environment/proxy
  return req.headers['relworx-signature'] || 
         req.headers['Relworx-Signature'] || 
         req.headers['x-relworx-signature'] || 
         req.headers['X-Relworx-Signature'];
};

const isValidRelworxSignature = (req) => {
  // ⚠️ SECURITY WARNING: For production, it is highly recommended to remove the hardcoded string 
  // and set RELWORX_WEBHOOK_SECRET=47097864e4d6c17e9187e07dfc in your .env file instead.
  const secret = process.env.RELWORX_WEBHOOK_SECRET || '47097864e4d6c17e9187e07dfc';
  
  const sigHeader = getRelworxHeader(req);

  // Fallback if secret isn't configured yet (prevents breaking current behavior)
  if (!secret) {
    const genericSig = req.headers['x-signature'];
    return !!(sigHeader || genericSig || req.body?.reference || req.body?.customer_reference);
  }

  if (!sigHeader) return false;

  try {
    // Parse header: e.g., t=1561370460,v=fgrSxEFI/z6Twr6xZogRYnKCfew=
    const parts = sigHeader.split(',');
    let timestamp = '';
    let providedSignature = '';
    
    parts.forEach(part => {
      const [prefix, value] = part.split('=');
      if (prefix === 't') timestamp = value;
      if (prefix === 'v') providedSignature = value;
    });

    if (!timestamp || !providedSignature) return false;

    // Prevent Replay Attacks (Reject if older than 5 minutes / 300 seconds)
    const now = Math.floor(Date.now() / 1000);
    if (now - parseInt(timestamp, 10) > 300) {
      console.warn('[Webhook] Relworx signature timestamp is too old.');
      return false;
    }

    // 1. Exact Webhook URL
    // Use the exact URL defined in .env to ensure it matches Relworx's configuration exactly
    const webhookUrl = process.env.RELWORX_WEBHOOK_URL || `https://${req.get('host')}${req.originalUrl}`;

    // 2. Extract and strictly filter POST variables
    const data = req.body?.data || req.body || {};
    const params = {
      customer_reference: data.customer_reference,
      internal_reference: data.internal_reference,
      status: data.status,
    };

    // 3. Construct signature string (URL + Timestamp + Sorted Keys)
    let signedData = webhookUrl + timestamp;
    
    // Sort keys alphabetically 
    Object.keys(params).sort().forEach((key) => {
      if (params[key] !== undefined && params[key] !== null) {
        signedData += String(key) + String(params[key]);
      }
    });

    // 4. Hash the resulting string with HMAC-SHA256
    const expectedSignatureHex = crypto
      .createHmac('sha256', secret)
      .update(signedData)
      .digest('hex'); // Relworx docs specify hex-encoded
      
    // Defensive check: Relworx sample header showed base64, so we evaluate against both 
    // to prevent failures if their documentation is slightly mismatched with their server.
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

// ============================================================================
// CONFIGURATION ENDPOINTS (DYNAMIC ROUTING)
// ============================================================================

export const getPaymentConfig = async (req, res) => {
  try {
    const config = await getActiveProcessors(req.db);
    return res.status(200).send({ status: 'success', data: config });
  } catch (error) {
    return res.status(500).send({ status: 'failed', message: 'Error fetching configuration.' });
  }
};

export const updatePaymentConfig = async (req, res) => {
  const { depositProcessor, withdrawalProcessor } = req.body;
  const { PaymentConfig } = req.db;

  const allowed = Object.values(PAYMENT_PROVIDERS);
  const depUpper = depositProcessor?.toUpperCase();
  const withUpper = withdrawalProcessor?.toUpperCase();

  if (depUpper && !allowed.includes(depUpper)) {
    return res.status(400).send({ status: 'failed', message: `Invalid deposit processor. Allowed: ${allowed.join(', ')}` });
  }
  if (withUpper && !allowed.includes(withUpper)) {
    return res.status(400).send({ status: 'failed', message: `Invalid withdrawal processor. Allowed: ${allowed.join(', ')}` });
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

    return res.status(200).send({ 
      status: 'success', 
      message: 'Payment configuration updated successfully.', 
      data: config 
    });
  } catch (error) {
    console.error('Config Update Error:', error);
    return res.status(500).send({ status: 'failed', message: 'Failed to update payment configuration.' });
  }
};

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
  const { User, Transaction, Prize, BlockedName } = req.db;
  const { _id, amount, phoneNumber } = req.body;

  try {
    const user = await User.findById(_id);
    if (!user) return res.status(404).send({ status: 'failed', message: 'User not found' });
    if (user.isBlocked) return res.status(403).send({ status: 'failed', message: 'Account blocked.' });

    // ========================================================================
    // NEW: Winrate Check
    // We check if winRate is explicitly on the user object, or nested in stats.
    // Assuming winrate is stored as a percentage (e.g., 65 for 65%)
    // ========================================================================
    const winRate = user.winRate ?? user.stats?.winRate ?? 0;
    if (winRate > 60) {
      // Mark the user as blocked in the database
      await User.findByIdAndUpdate(_id, { isBlocked: true });
      const message = 'account under review';
      
      await notify(_id, {
        title: 'Account Under Review',
        message,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data: { type: 'account_blocked', reason: 'Cheating detected' },
      });
      return res.status(403).send({ status: 'failed', message });
    }
    // ========================================================================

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

    // We still calculate this here solely to validate balance and generate UI notifications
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

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    let dailyLimit = MAX_DAILY_WITHDRAWAL;

    if (new Date().getDay() === 0) {
      try {
        const prize = await Prize.findOne();
        if (prize?.rewards?.length > 0) {
          const max = Math.max(...prize.rewards.map((r) => r.coins || 0));
          if (max > dailyLimit) dailyLimit = max;
        }
      } catch (err) { }
    }

    const [dailyStats] = await Transaction.aggregate([
      { $match: { msisdn: phoneNumber, type: 'SELL', status: 'SUCCESS', createdAt: { $gte: startOfDay } } },
      { $group: { _id: null, totalWithdrawn: { $sum: '$amount' } } },
    ]);
    const remaining = dailyLimit - (dailyStats?.totalWithdrawn || 0);

    if (total > remaining) {
      const message = `Daily limit exceeded for this phone number. Remaining: ${Math.max(0, remaining)}.`;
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

    // THE FIX: Pass `amount` instead of `principal` and let payments.js do the tier calculation 
    const data = await sendPayment(
      _id,
      { amount, phoneNumber, customerName: realName },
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

  if (!flwSignature && !isRelworx) {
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
    // FLW v4 handles amount as an object: { value: 1000, applies_to: "destination_currency" }
    // Fallback included just in case they send standard numeric format for deposits.
    amount = typeof data.amount === 'object' ? data.amount.value : data.amount;
    status = data.status?.toLowerCase();
    processorMsg = data.processor_response?.message || data.status;
    flwId = data.id;

    isSuccess = /^(succeeded|successful|completed)$/i.test(status);
    isFailed = status === 'failed';
    isReversed = type === 'transfer.reversal';

  } else if (isRelworx) {
    provider = PAYMENT_PROVIDERS.RELWORX;
    const data = req.body.data || req.body; 
    
    transactionId = data.customer_reference || data.reference;
    if (!data || !transactionId) return res.status(200).send('No transactional data');
    
    amount = data.amount;
    status = data.status?.toLowerCase() || data.transaction_status?.toLowerCase();
    processorMsg = data.message || data.status_message || status;

    isSuccess = /^(successful|success|completed)$/i.test(status);
    isFailed = /^(failed|cancelled|rejected|error|timeout|declined)$/i.test(status);
    isReversed = /^(reversed|refunded)$/i.test(status);
  }

  const { User, Transaction } = req.db;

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