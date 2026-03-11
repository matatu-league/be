// @ts-nocheck
/**
 * paymentController.js — Deposit, Withdrawal, Balance Check & Webhook
 * Fully integrated with Flutterwave v4 Webhook Payloads and Signature Validation.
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
import { handleNearbyPlayers, DataScope } from '@matatu/websocket/handlers/handleNearbyPlayers';
import { sendToClient } from '@matatu/websocket/wsUtil';
import { clients } from '@matatu/websocket/state';
import { log } from 'console';

// ============================================================================
// HELPERS
// ============================================================================

const notify = (userId, payload) => sendTransactionNotification(userId, payload);

const pushBalanceUpdate = async (userID, dbModels) => {
  try {
    const { User, Tournament, Prize, AppVersion, Theme } = dbModels;
    const userData = await handleNearbyPlayers(
      userID, null,
      { User, Tournament, Prize, AppVersion, Theme },
      DataScope.BALANCE,
    );
    const client = clients.get(userID);
    if (client) sendToClient({ ws: client.ws, message: { type: WebSocketMessageType.IDENTIFY, data: { user: userData } } });
  } catch (err) {
    console.error('Failed to push balance update:', err);
  }
};

/**
 * Validate the Flutterwave webhook signature.
 */
const isValidSignature = (payload, signature) => {
  const secret = process.env.FLW_WEBHOOK_SECRET;
  if (!secret) {
    console.warn('[Webhook] FLW_WEBHOOK_SECRET not set — skipping signature validation!');
    return true; // allow in dev but NEVER do this in production
  }
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  
  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(signature || '');
  
  if (expectedBuffer.length !== signatureBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, signatureBuffer);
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

    const data = await mobileMoneyPayment({ _id, phoneNumber: phone, names }, { amount }, req.db);

    await notify(_id, {
      title:     'Deposit Initiated',
      message:   'Please check your phone to confirm the transaction.',
      type:      'TRANSACTION_PENDING',
      accountId: _id,
      data:      { type: 'deposit_initiated', amount, info: 'Check phone for PIN prompt' },
    });

    return res.status(200).send({ status: 'success', message: 'Deposit initiated', data });

  } catch (error) {
    console.error('DEPOSIT ERROR:', error);
    const message = safeError(error);
    if (_id) {
      await notify(_id, {
        title:     'Deposit Failed',
        message,
        type:      WebSocketMessageType.TRANSACTION_FAILED,
        accountId: _id,
        data:      { type: 'deposit_failed', reason: message },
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
    // 1. Fetch user
    const user = await User.findById(_id);
    if (!user) return res.status(404).send({ status: 'failed', message: 'User not found' });
    if (user.isBlocked) return res.status(403).send({ status: 'failed', message: 'Account blocked.' });

    // 2. Blocked phone check
    const blockedPhone = await User.findOne({ phoneNumber, isBlocked: true });
    if (blockedPhone) {
      const message = 'This phone number is associated with a blocked account.';
      await notify(_id, { title: 'Withdrawal Failed', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'withdrawal_failed', reason: 'Blocked Phone Number' } });
      return res.status(403).send({ status: 'failed', message });
    }

    // 3. Identity verification (Relworx — name lookup only)
    let realName = '';
    try {
      const validation = await validatePhone(phoneNumber);
      if (!validation || (!validation.success && !validation.valid)) {
        return res.status(422).send({ status: 'failed', message: 'Identity verification failed. Please check the number.' });
      }

      realName = (validation.customer_name || validation.name || '').trim();
      if (!realName && validation.network === 'Test Network') realName = 'Test User';
      if (!realName) {
        return res.status(422).send({ status: 'failed', message: 'Identity verification failed. Name not found.' });
      }

      const nameRegex = new RegExp(`^${realName}$`, 'i');

      // 3a. Blocked user by name in our DB
      const blockedByName = await User.findOne({ names: nameRegex, isBlocked: true });
      if (blockedByName) {
        const message = 'Transaction rejected. Identity associated with a blocked account.';
        await notify(_id, { title: 'Withdrawal Failed', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'withdrawal_failed', reason: 'Identity Blocked' } });
        return res.status(403).send({ status: 'failed', message });
      }

      // 3b. Manual blacklist
      if (BlockedName) {
        const manualBlock = await BlockedName.findOne({ name: nameRegex });
        if (manualBlock) {
          console.warn(`SECURITY: Blocking user ${_id} — blacklisted name: ${realName}`);
          await User.findByIdAndUpdate(_id, { isBlocked: true });
          const message = 'Account suspended due to security violation.';
          await notify(_id, { title: 'Account Suspended', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'account_blocked', reason: 'Identity Blacklisted' } });
          return res.status(403).send({ status: 'failed', message });
        }
      }
    } catch (err) {
      console.error('Identity Verification Error:', err.message);
      return res.status(422).send({ status: 'failed', message: 'Identity verification service unavailable.' });
    }

    // 4. Amount breakdown & range validation
    const { isValid, principal, fee, total } = calcWithdrawalBreakdown(amount);
    if (!isValid) {
      const message = 'Invalid withdrawal amount. Minimum withdrawal is UGX 3000 (excluding charges).';
      await notify(_id, { title: 'Withdrawal Failed', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'withdrawal_failed', reason: 'Invalid amount range' } });
      return res.status(422).send({ status: 'failed', message });
    }

    // 5. Balance check
    if (user.balance < total) {
      const message = `Insufficient balance. Your balance is UGX ${user.balance}.`;
      await notify(_id, { title: 'Withdrawal Failed', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'withdrawal_failed', reason: 'Insufficient balance' } });
      return res.status(422).send({ status: 'failed', message });
    }

    // 6. Scam detection
    const lastTxs = await Transaction.find({ userID: _id, type: 'SELL' }).sort({ createdAt: -1 }).limit(2);
    if (lastTxs.length === 2 && lastTxs[1].amount > lastTxs[0].amount && lastTxs[0].amount > total) {
      await User.findByIdAndUpdate(_id, { isBlocked: true });
      await notify(_id, { title: 'Account Blocked', message: 'Suspicious activity detected. Withdrawal failed.', type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'account_blocked' } });
      return res.status(403).send({ status: 'failed', message: 'Suspicious activity detected.' });
    }

    // 7. Daily limit check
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
      } catch (err) { console.error('Prize config error:', err.message); }
    }

    const [dailyStats] = await Transaction.aggregate([
      { $match: { msisdn: phoneNumber, type: 'SELL', status: 'SUCCESS', createdAt: { $gte: startOfDay } } },
      { $group: { _id: null, totalWithdrawn: { $sum: '$amount' } } },
    ]);
    const remaining = dailyLimit - (dailyStats?.totalWithdrawn || 0);

    if (total > remaining) {
      const message = `Daily limit exceeded for this phone number. Remaining: ${Math.max(0, remaining)}.`;
      await notify(_id, { title: 'Withdrawal Failed', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'limit_exceeded' } });
      return res.status(422).send({ status: 'failed', message });
    }

    // 8. Execute via Flutterwave
    const data = await sendPayment(_id, { amount: principal, fee, totalDeduction: total, phoneNumber }, req.db);

    await notify(_id, {
      title:     'Withdrawal Initiated',
      message:   `Your withdrawal of UGX ${principal.toLocaleString()} (Charge: UGX ${fee.toLocaleString()}) is being processed.`,
      type:      'TRANSACTION_PENDING',
      accountId: _id,
      data:      { type: 'withdrawal_initiated', amount: principal, fee, total },
    });

    return res.status(200).send({ status: 'success', message: 'Withdrawal initiated', data });

  } catch (error) {
    console.error('WITHDRAWAL ERROR:', error.message);
    const message = safeError(error);
    if (_id) {
      await notify(_id, { title: 'Withdrawal Failed', message, type: WebSocketMessageType.TRANSACTION_FAILED, accountId: _id, data: { type: 'withdrawal_failed', reason: message } });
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
// WEBHOOK (FLUTTERWAVE V4)
// ============================================================================

export const handlePaymentWebhook = async (req, res) => {
  if (!req.db) {
    console.error('Critical: req.db missing in webhook handler');
    return res.status(500).send('Database Context Error');
  }

  // 1. Validate Signature
  const signature = req.headers['flutterwave-signature'] || req.headers['verif-hash'];
  const rawBody = JSON.stringify(req.body); // Ideally use raw body parser, but this works if strictly JSON
  
  if (!isValidSignature(rawBody, signature)) {
    console.warn('[Webhook] Invalid signature — rejecting request.');
    return res.status(401).send('Invalid webhook signature');
  }

  // 2. Extract Data from V4 Payload
  const { type, data } = req.body;
  if (!data || !data.reference) {
    return res.status(200).send('No transactional data provided');
  }

  const { User, Transaction, Tournament, Prize, AppVersion, Theme } = req.db;
  
  // Extract identifiers and statuses
  const flwId         = data.id;                 // e.g. "chg_y8VryQh6aL"
  const transactionId = data.reference;          // e.g. "rzBKHFNUmSay69OqVcnpuJNU5hePG57v"
  const amount        = data.amount;             
  const status        = data.status?.toLowerCase(); // "succeeded", "failed"
  const processorMsg  = data.processor_response?.message || data.status;

  console.log(`[Webhook] Processing ${type} for ref: ${transactionId} | status: ${status}`);

  try {
    // 3. Find Transaction in Database
    const transaction = await Transaction.findOne({ transactionId });
    if (!transaction) {
      console.warn('Webhook: Transaction not found for ref:', transactionId);
      return res.status(200).send('Transaction not found'); // Always return 200 so FLW stops retrying
    }

    if (['SUCCESS', 'FAILED'].includes(transaction.status)) {
      return res.status(200).send('Transaction already processed');
    }

    // Differentiate between Deposit and Withdrawal via DB type
    const isSell = transaction.type === 'SELL' || transaction.type === 'WITHDRAWAL';
    const userID = String(transaction.userID);
    const displayAmt = transaction.amount ?? amount;

    // 4. Handle Succeeded Transactions
    if (/^(succeeded|successful)$/i.test(status)) {
      
      const result = isSell
        ? await withdrawalApi({ transactionId, provider: 'flutterwave' }, req.db)
        : await depositApi({ flwId, transactionId, provider: 'flutterwave' }, req.db); // Passes flwId for double-check

      if (result.alreadyProcessed) return res.status(200).send('Already processed');
      if (result.failedVerification) return res.status(200).send('Verification failed');

      await pushBalanceUpdate(userID, { User, Tournament, Prize, AppVersion, Theme });

      await notify(userID, {
        title:     isSell ? 'Withdrawal Successful' : "You've got money!",
        message:   isSell
          ? `Your withdrawal of UGX ${displayAmt.toLocaleString()} was successful.`
          : `You have added UGX ${displayAmt.toLocaleString()} to your Matatu Wallet.`,
        type:      WebSocketMessageType.TRANSACTION_COMPLETED,
        accountId: userID,
        data:      { type: isSell ? 'withdrawal' : 'buy', transactionId, newBalance: result.newBalance },
      });

    // 5. Handle Failed Transactions
    } else if (status === 'failed') {
      
      const failResult = isSell
        ? await withdrawalFailed({ transactionId, message: processorMsg, provider: 'flutterwave' }, req.db)
        : await depositFailed({ transactionId, message: processorMsg, provider: 'flutterwave' }, req.db);

      if (failResult.alreadyProcessed) return res.status(200).send('Already processed');

      await notify(userID, {
        title:     `${isSell ? 'Withdrawal' : 'Deposit'} Failed`,
        message:   `Your ${isSell ? 'withdrawal' : 'deposit'} of UGX ${displayAmt.toLocaleString()} failed. Reason: ${processorMsg || 'Network error'}`,
        type:      WebSocketMessageType.TRANSACTION_FAILED,
        accountId: userID,
        data:      { type: isSell ? 'withdrawal_failed' : 'deposit_failed', transactionId, reason: processorMsg },
      });
      
    // 6. Handle Pending/Transfer Reversals
    } else if (type === 'transfer.reversal') {
      await withdrawalFailed({ transactionId, message: 'Transfer reversed by network', provider: 'flutterwave' }, req.db);
      await notify(userID, {
        title: 'Withdrawal Reversed',
        message: `Your withdrawal of UGX ${displayAmt.toLocaleString()} was reversed and refunded to your wallet.`,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: userID,
        data: { type: 'withdrawal_failed', transactionId, reason: 'Reversed' },
      });
      await pushBalanceUpdate(userID, { User, Tournament, Prize, AppVersion, Theme });
    }

    return res.status(200).send('OK');

  } catch (error) {
    console.error('WEBHOOK ERROR:', error.message);
    if (transactionId) {
      try {
        const tx = await Transaction.findOne({ transactionId });
        if (tx?.userID) {
          await notify(String(tx.userID), {
            title:     'Transaction Error',
            message:   'Service Error processing payment confirmation.',
            type:      WebSocketMessageType.TRANSACTION_FAILED,
            accountId: String(tx.userID),
            data:      { transactionId },
          });
        }
      } catch (e) { console.error('Crash notification failed:', e.message); }
    }
    // Still return 200 so Flutterwave doesn't retry indefinitely for a DB error on our end
    return res.status(200).send('Server Error Captured');
  }
};