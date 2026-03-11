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
    console.log(`[pushBalanceUpdate] Initiating live balance update for user: ${userId}`);
    const { User, Tournament, Prize, AppVersion, Theme } = dbModels;
    // handleNearbyPlayers queries the DB directly, guaranteeing it pulls the LATEST balance
    const userData = await handleNearbyPlayers(
      userId,
      null,
      { User, Tournament, Prize, AppVersion, Theme },
      DataScope.BALANCE,
    );

    console.log(`[pushBalanceUpdate] DB fetch complete for ${userId}. Extracted balance: ${userData?.balance}`);

    const client = clients.get(userId);
    if (client) {
      console.log(`[WebSocket] Sending fresh balance update to user: ${userId}. Payload size:`, JSON.stringify(userData).length);
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.IDENTIFY,
          data: { user: userData },
        }),
      );
    } else {
      console.log(`[WebSocket] WARNING: No active WebSocket connection found for user: ${userId}. Update not sent.`);
    }
  } catch (err) {
    console.error('[pushBalanceUpdate] Failed to push balance update:', err);
  }
};

const TEST_FALLBACK_SECRET = 'f3b89b20-6d4a-4e2a-9f1c-7b2a5c8d3e1f';

const isValidSignature = (payload, signature) => {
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
    console.error('[Webhook] Error calculating HMAC:', err.message);
    return false;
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

    // This successfully deducts the user's balance immediately from the database
    const data = await sendPayment(
      _id,
      { amount: principal, fee, totalDeduction: total, phoneNumber },
      req.db,
    );

    // FIX 1: The user's balance was just deducted by `sendPayment`, so we MUST push an update immediately.
    // Without this, the UI would hang onto the old balance until the webhook returned.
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
    if (_id) {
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
// WEBHOOK (FLUTTERWAVE V4)
// ============================================================================

export const handlePaymentWebhook = async (req, res) => {
  if (!req.db) return res.status(500).send('Database Context Error');

  const signature = req.headers['flutterwave-signature'] || req.headers['verif-hash'];

  if (!req.rawBody) {
    return res.status(500).send('Server Configuration Error: rawBody missing');
  }

  if (!isValidSignature(req.rawBody, signature)) {
    return res.status(401).send('Invalid webhook signature');
  }

  const { type, data } = req.body;
  if (!data || !data.reference) return res.status(200).send('No transactional data provided');

  const { User, Transaction, Tournament, Prize, AppVersion, Theme } = req.db;

  const flwId = data.id; 
  const transactionId = data.reference;
  const amount = data.amount;
  const status = data.status?.toLowerCase();
  const processorMsg = data.processor_response?.message || data.status;

  try {
    const transaction = await Transaction.findOne({ transactionId });
    if (!transaction) return res.status(200).send('Transaction not found');

    if (['SUCCESS', 'FAILED'].includes(transaction.status)) {
      return res.status(200).send('Transaction already processed');
    }

    const isSell = transaction.type === 'SELL' || transaction.type === 'WITHDRAWAL';
    const userId = String(transaction.userId);
    const displayAmt = transaction.amount ?? amount;

    // 4. Handle Succeeded Transactions
    if (/^(succeeded|successful)$/i.test(status)) {
      console.log(`[Webhook] Processing SUCCESS for tx: ${transactionId} | isSell: ${isSell} | user: ${userId}`);
      
      // depositApi and withdrawalApi update the db records sequentially
      const result = isSell
        ? await withdrawalApi({ transactionId, provider: 'flutterwave' }, req.db)
        : await depositApi({ flwId, transactionId, provider: 'flutterwave' }, req.db);

      console.log(`[Webhook] DB API Result for ${transactionId}:`, result);

      console.log(`[Webhook] Database updated successfully for ${transactionId}. Calling pushBalanceUpdate...`);

      // 100% guarantee database is updated *before* we execute pushBalanceUpdate
      await pushBalanceUpdate(userId, req.db);

      console.log(`[Webhook] Sending Firebase notification to user ${userId}...`);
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

    // 5. Handle Failed Transactions
    } else if (status === 'failed') {
      console.log(`[Webhook] Processing FAILED for tx: ${transactionId}`);
      const failResult = isSell
        ? await withdrawalFailed({ transactionId, message: processorMsg, provider: 'flutterwave' }, req.db)
        : await depositFailed({ transactionId, message: processorMsg, provider: 'flutterwave' }, req.db);

      if (failResult.alreadyProcessed) return res.status(200).send('Already processed');

      // FIX 3: Push Balance Update is needed here because failed withdrawals actually refund the user's balance!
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

    // 6. Handle Pending/Transfer Reversals
    } else if (type === 'transfer.reversal') {
      await withdrawalFailed({ transactionId, message: 'Transfer reversed by network', provider: 'flutterwave' }, req.db);
      
      // FIX 4: Update the client UI since the reversed transfer refunded their money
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
    console.error('WEBHOOK ERROR:', error.message);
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