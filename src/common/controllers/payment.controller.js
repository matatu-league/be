// @ts-nocheck
/**
 * paymentController.js — Deposit, Withdrawal, Balance Check & Webhook
 * Hybrid Integration: Flutterwave v4 (Deposits) + Relworx (Withdrawals/Payouts)
 * Unified Webhook Manager for both providers.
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
} from '@matatu/utils/payments';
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
    const { User, Tournament, Prize, AppVersion, Theme } = dbModels;
    // handleNearbyPlayers queries the DB directly, guaranteeing it pulls the LATEST balance
    const userData = await handleNearbyPlayers(
      userId,
      null,
      { User, Tournament, Prize, AppVersion, Theme },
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

const isValidRelworxSignature = (req) => {
  // Add Relworx specific HMAC validation if required by your account settings.
  // For basic integrations, Relworx whitelists IPs and may pass custom headers.
  const relworxSig = req.headers['x-relworx-signature'];
  const genericSig = req.headers['x-signature'];
  return !!(relworxSig || genericSig || req.body?.reference);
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

    // Flutterwave Deposit
    const data = await mobileMoneyPayment({ _id, phoneNumber: phone, names }, { amount }, req.db);

    await notify(_id, {
      title: 'Deposit Initiated',
      message: 'Please check your phone to confirm the transaction.',
      type: 'TRANSACTION_PENDING',
      accountId: _id,
      data: { type: 'deposit_initiated', amount, info: 'Check phone for PIN prompt' },
    });

    return res.status(200).send({ status: 'success', message: 'Deposit initiated', data });
  } catch (error) {
    console.error('DEPOSIT ERROR:', error);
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

    // Relworx Send Payment (Synchronous refunds handled within sendPayment if API fails instantly)
    const data = await sendPayment(
      _id,
      { amount: principal, fee, totalDeduction: total, phoneNumber },
      req.db,
    );

    // Push successful deduction update immediately
    await pushBalanceUpdate(_id, req.db);

    await notify(_id, {
      title: 'Withdrawal Initiated',
      message: `Your withdrawal of UGX ${principal.toLocaleString()} (Charge: UGX ${fee.toLocaleString()}) is being processed.`,
      type: 'TRANSACTION_PENDING',
      accountId: _id,
      data: { type: 'withdrawal_initiated', amount: principal, fee, total },
    });

    return res.status(200).send({ status: 'success', message: 'Withdrawal initiated', data });
  } catch (error) {
    console.error('WITHDRAWAL ERROR:', error.message);
    const message = safeError(error);
    
    // We also push a balance update here in case sendPayment failed synchronously 
    // and restored the balance inside the utility.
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
    // Note: If you want true network checking, map this to an actual API balance endpoint.
    const data = await sendPayment(req.user._id, { amount: req.body.amount }, req.db);
    return res.status(200).send({ status: 'success', data });
  } catch (error) {
    return res.status(422).send({ status: 'failed', message: 'Service Error.' });
  }
};

// ============================================================================
// UNIFIED WEBHOOK MANAGER (FLUTTERWAVE v4 & RELWORX)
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

  // 1. Parser Engine: Identify Provider and Normalize Data
  if (flwSignature) {
    if (!isValidFlwSignature(req.rawBody, flwSignature)) {
      return res.status(401).send('Invalid Flutterwave signature');
    }
    provider = 'flutterwave';
    const { type, data } = req.body;
    if (!data || !data.reference) return res.status(200).send('No transactional data');
    
    transactionId = data.reference;
    amount = data.amount;
    status = data.status?.toLowerCase();
    processorMsg = data.processor_response?.message || data.status;
    flwId = data.id;

    isSuccess = /^(succeeded|successful)$/i.test(status);
    isFailed = status === 'failed';
    isReversed = type === 'transfer.reversal';

  } else if (isRelworx) {
    provider = 'relworx';
    const data = req.body.data || req.body; 
    if (!data || !data.reference) return res.status(200).send('No transactional data');
    
    transactionId = data.reference;
    amount = data.amount;
    status = data.status?.toLowerCase() || data.transaction_status?.toLowerCase();
    processorMsg = data.message || data.status_message || status;

    // Relworx specific status mappings
    isSuccess = /^(successful|success|completed)$/i.test(status);
    isFailed = /^(failed|cancelled|rejected)$/i.test(status);
    isReversed = /^(reversed|refunded)$/i.test(status);
  }

  // 2. Locate Transaction
  const { User, Transaction, Tournament, Prize, AppVersion, Theme } = req.db;

  try {
    const transaction = await Transaction.findOne({ transactionId });
    if (!transaction) return res.status(200).send('Transaction not found');

    if (['SUCCESS', 'FAILED'].includes(transaction.status)) {
      return res.status(200).send('Transaction already processed');
    }

    const isSell = transaction.type === 'SELL' || transaction.type === 'WITHDRAWAL';
    const userId = String(transaction.userId);
    const displayAmt = transaction.amount ?? amount;

    // 3. Handle Succeeded Transactions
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

    // 4. Handle Failed Transactions (Triggers Asynchronous Refunds)
    } else if (isFailed) {
      const failResult = isSell
        ? await withdrawalFailed({ transactionId, message: processorMsg, provider }, req.db)
        : await depositFailed({ transactionId, message: processorMsg, provider }, req.db);

      if (failResult.alreadyProcessed) return res.status(200).send('Already processed');

      // Update UI state to reflect refunded balance back to wallet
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

    // 5. Handle Transfer Reversals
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