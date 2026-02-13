// @ts-nocheck
import {
  mobileMoneyPayment,
  sendPayment,
} from '@matatu/utils/payments';
import { WebSocketMessageType } from '../types/messageTypes';
import { sendTransactionNotification } from '../firebase/notifications';
import {
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
} from '@matatu/utils/transactionHooks';
import { sendToClient, clients } from '@matatu/websocket/wsUtil';

// ==========================================
// CONFIGURATION & HELPERS
// ==========================================

const MAX_DAILY_WITHDRAWAL = 150000;

// Ranges apply to the PRINCIPAL (Amount received by user)
const WITHDRAWAL_CHARGES = [
  { min: 3000, max: 5000, fee: 500 },
  { min: 5001, max: 25000, fee: 800 },
  { min: 25001, max: 50000, fee: 1000 },
  { min: 50001, max: Infinity, fee: 1500 },
];

/**
 * ✅ REVERSE FEE CALCULATOR
 * Since frontend sends TOTAL (Principal + Fee), we must work backwards
 * to find the Principal and ensure it matches the range.
 */
const calculateWithdrawalBreakdown = (totalAmount) => {
  // Iterate through all defined ranges
  for (const tier of WITHDRAWAL_CHARGES) {
    // Hypothetical Principal if this tier applies
    const possiblePrincipal = totalAmount - tier.fee;

    // Check if this Principal is valid for this tier
    if (possiblePrincipal >= tier.min && possiblePrincipal <= tier.max) {
      return {
        isValid: true,
        principal: possiblePrincipal, // Amount to send to phone
        fee: tier.fee,                // Amount kept by system
        total: totalAmount            // Amount deducted from wallet
      };
    }
  }

  // If no match found (e.g. amount is too low or falls in a gap)
  return { isValid: false, principal: 0, fee: 0, total: totalAmount };
};

/**
 * ✅ ERROR SANITIZER
 */
const getSafeErrorMessage = (error) => {
  const msg = error.message || '';
  
  const safeErrorPatterns = [
    'Insufficient balance',
    'Phone number is required',
    'User not found',
    'Account blocked',
    'Amount too small',
    'Invalid withdrawal amount', // New safe error
    'Daily limit exceeded',
    'Payment provider rejected',
    'Transfer initiation failed'
  ];

  const isSafe = safeErrorPatterns.some(pattern => msg.includes(pattern));
  return isSafe ? msg : 'Service Error. Please try again later or contact support.';
};

// ==========================================
// CONTROLLERS
// ==========================================

export const processDeposit = async (req, res) => {
  const { User } = req.db;

  try {
    const { _id, amount, phoneNumber } = req.body;

    let targetPhoneNumber = phoneNumber;
    if (!targetPhoneNumber && _id) {
      const userDoc = await User.findById(_id);
      if (userDoc) targetPhoneNumber = userDoc.phoneNumber;
    }

    if (!targetPhoneNumber) {
      return res.status(422).send({ status: 422, error: 'Phone number is required' });
    }

    const data = await mobileMoneyPayment(
      { _id, phoneNumber: targetPhoneNumber },
      { amount },
      req.db
    );

    // Send "Processing" Notification
    await sendTransactionNotification(_id, {
        title: 'Deposit Initiated',
        message: 'Please check your phone to confirm the transaction.',
        type: 'TRANSACTION_PENDING',
        accountId: _id,
        data: { type: 'deposit_initiated', amount, info: 'Check phone for PIN prompt' }
    });

    return res.status(200).send({ status: 200, data });

  } catch (error) {
    console.error('❌ DEPOSIT ERROR:', error.message || 'Unknown');
    const safeMessage = getSafeErrorMessage(error);

    if (req.body._id) {
       await sendTransactionNotification(req.body._id, {
          title: 'Deposit Failed',
          message: safeMessage,
          type: WebSocketMessageType.TRANSACTION_FAILED,
          accountId: req.body._id,
          data: { type: 'deposit_failed', reason: safeMessage }
       });
    }

    return res.status(422).send({ status: 422, error: safeMessage });
  }
};

export const withdrawMoney = async (req, res) => {
  const { User, Transaction, Prize } = req.db;

  try {
    const { _id, amount, phoneNumber } = req.body; // 'amount' is TOTAL (Principal + Fee)

    // 1. Fetch User & Validation
    const user = await User.findById(_id);
    if (!user) return res.status(404).send({ status: 404, error: 'User not found' });
    if (user.isBlocked) return res.status(403).send({ status: 403, error: 'Account blocked.' });

    // 2. BREAKDOWN & RANGE VALIDATION
    // Calculate the principal (amount user receives) and fee from the total
    const { isValid, principal, fee, total } = calculateWithdrawalBreakdown(amount);

    if (!isValid) {
      // It's invalid if the calculated principal is < 3000 OR falls in a fee gap
      const errMsg = `Invalid withdrawal amount. Minimum withdrawal is UGX 3000 (excluding charges).`;
      
      await sendTransactionNotification(_id, {
          title: 'Withdrawal Failed',
          message: errMsg,
          type: WebSocketMessageType.TRANSACTION_FAILED,
          accountId: _id,
          data: { type: 'withdrawal_failed', reason: 'Invalid amount range' }
      });

      return res.status(422).send({ status: 422, error: errMsg });
    }

    // 3. Wallet Balance Check - check against TOTAL amount (principal + fee)
    if (user.balance < total) {
      const errMsg = `Insufficient balance. Your balance is UGX ${user.balance}.`;
      
      await sendTransactionNotification(_id, {
          title: 'Withdrawal Failed',
          message: errMsg,
          type: WebSocketMessageType.TRANSACTION_FAILED,
          accountId: _id,
          data: { type: 'withdrawal_failed', reason: 'Insufficient balance' }
      });

      return res.status(422).send({ status: 422, error: errMsg });
    }

    // 4. Scam Detection - check against TOTAL amount
    const lastTransactions = await Transaction.find({ userID: _id, type: 'SELL' })
      .sort({ createdAt: -1 }).limit(2);

    if (lastTransactions.length === 2) {
      if (lastTransactions[1].amount > lastTransactions[0].amount && lastTransactions[0].amount > total) {
        await User.findByIdAndUpdate(_id, { isBlocked: true });
        
        await sendTransactionNotification(_id, {
            title: 'Account Blocked',
            message: 'Suspicious activity detected. Withdrawal failed.',
            type: WebSocketMessageType.TRANSACTION_FAILED,
            accountId: _id,
            data: { type: 'account_blocked' }
        });

        return res.status(403).send({ status: 403, error: 'Suspicious activity detected.' });
      }
    }

    // 5. Daily Limit Check - check against TOTAL amount
    const now = new Date();
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    let effectiveDailyLimit = MAX_DAILY_WITHDRAWAL;

    if (now.getDay() === 0) { 
      try {
        const prizeConfig = await Prize.findOne();
        if (prizeConfig?.rewards?.length > 0) {
          const maxPrizeCoin = Math.max(...prizeConfig.rewards.map((r) => r.coins || 0));
          if (maxPrizeCoin > effectiveDailyLimit) effectiveDailyLimit = maxPrizeCoin;
        }
      } catch (err) { console.error('Error fetching Prize config:', err.message); }
    }

    const dailyStats = await Transaction.aggregate([
      { $match: { userID: user._id, type: 'SELL', status: 'SUCCESS', createdAt: { $gte: startOfDay } } },
      { $group: { _id: null, totalWithdrawn: { $sum: '$amount' } } },
    ]);
    const remainingLimit = effectiveDailyLimit - (dailyStats[0]?.totalWithdrawn || 0);

    if (total > remainingLimit) {
        const limitMsg = `Daily limit exceeded. Remaining: ${Math.max(0, remainingLimit)}.`;
        
        await sendTransactionNotification(_id, {
            title: 'Withdrawal Failed',
            message: limitMsg,
            type: WebSocketMessageType.TRANSACTION_FAILED,
            accountId: _id,
            data: { type: 'limit_exceeded' }
        });
        
        return res.status(422).send({ status: 422, error: limitMsg });
    }

    // 6. Execute Payment
    const data = await sendPayment(
      _id,
      { 
        amount: principal,      // ✅ Send ONLY the principal to user's phone (e.g., 3000)
        fee,                    // ✅ Fee amount (e.g., 500)
        totalDeduction: total,  // ✅ Total deducted from wallet (e.g., 3500)
        phoneNumber 
      },
      req.db
    );

    // Send "Processing" Notification with breakdown
    await sendTransactionNotification(_id, {
        title: 'Withdrawal Initiated',
        message: `Your withdrawal of UGX ${principal.toLocaleString()} (Charge: UGX ${fee.toLocaleString()}) is being processed.`,
        type: 'TRANSACTION_PENDING',
        accountId: _id,
        data: { type: 'withdrawal_initiated', amount: principal, fee, total }
    });

    return res.status(200).send({ status: 200, data });

  } catch (error) {
    console.error('❌ WITHDRAWAL ERROR:', error.message || 'Unknown');
    const safeMessage = getSafeErrorMessage(error);

    if (req.body._id) {
       await sendTransactionNotification(req.body._id, {
          title: 'Withdrawal Failed',
          message: safeMessage,
          type: WebSocketMessageType.TRANSACTION_FAILED,
          accountId: req.body._id,
          data: { type: 'withdrawal_failed', reason: safeMessage }
       });
    }

    return res.status(422).send({ status: 422, error: safeMessage });
  }
};

export const checkBalance = async (req, res) => {
  try {
    const { amount } = req.body;
    const data = await sendPayment(req.user._id, { amount }, req.db);
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    return res.status(422).send({ status: 422, error: 'Service Error.' });
  }
};

// ==========================================
// WEBHOOK HANDLER
// ==========================================

export const handlePaymentWebhook = async (req, res) => {
  if (!req.db) {
    console.error('❌ Critical: req.db missing in webhook handler');
    return res.status(500).send('Database Context Error');
  }
  const { User, Transaction } = req.db;
  const { status, message, customer_reference, amount, provider } = req.body;

  try {
    const transaction = await Transaction.findOne({ transactionId: customer_reference });

    if (!transaction) {
      console.warn('Webhook: Transaction not found for ref:', customer_reference);
      return res.status(404).send('Transaction not found');
    }

    if (transaction.status === 'SUCCESS' || transaction.status === 'FAILED') {
      return res.status(200).send('Transaction already processed');
    }

    const transactionType = transaction.type;
    const userID = String(transaction.userID);
    const displayAmount = transaction.amount ? transaction.amount : amount;

    if (status.toLowerCase() === 'success') {
      let result;
      let fbMessage;

      if (transactionType === 'SELL') {
        result = await withdrawalApi({ amount, provider, transactionId: customer_reference }, req.db);
        if (result.alreadyProcessed) return res.status(200).send('Already processed');
        
        fbMessage = {
          title: 'Withdrawal Successful',
          message: `Your withdrawal of UGX ${displayAmount.toLocaleString()} was successful.`,
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          data: { type: 'withdrawal', transactionId: customer_reference, newBalance: result.newBalance }
        };
      } else {
        result = await depositApi({ amount, infoMessage: message, provider, transactionId: customer_reference }, req.db);
        if (result.alreadyProcessed) return res.status(200).send('Already processed');

        fbMessage = {
          title: "You've got money!",
          message: `You have added UGX ${displayAmount.toLocaleString()} to your Matatu Wallet.`,
          type: WebSocketMessageType.TRANSACTION_COMPLETED,
          accountId: userID,
          data: { type: 'buy', transactionId: customer_reference, newBalance: result.newBalance }
        };
      }

      const client = clients.get(userID);
      if (client) sendToClient(client, { ...fbMessage, amount: displayAmount });
      await sendTransactionNotification(userID, fbMessage);

    } else {
      let failureResult;
      let fbMessage;

      if (transactionType === 'SELL') {
        failureResult = await withdrawalFailed({ transactionId: customer_reference, message, provider }, req.db);
      } else {
        failureResult = await depositFailed({ transactionId: customer_reference, message, provider }, req.db);
      }

      if (failureResult.alreadyProcessed) return res.status(200).send('Already processed');

      const actionText = transactionType === 'SELL' ? 'Withdrawal' : 'Deposit';
      const reasonText = message || 'Network error';
      const failText = `Your ${actionText} of UGX ${displayAmount.toLocaleString()} failed. Reason: ${reasonText}`;

      fbMessage = {
        title: `${actionText} Failed`,
        message: failText,
        type: WebSocketMessageType.TRANSACTION_FAILED,
        accountId: userID,
        data: { 
           type: transactionType === 'SELL' ? 'withdrawal_failed' : 'deposit_failed', 
           transactionId: customer_reference,
           reason: message 
        }
      };

      const client = clients.get(userID);
      if (client) sendToClient(client, { ...fbMessage, reason: message });
      await sendTransactionNotification(userID, fbMessage);
      console.log(`⚠️ Webhook Failure handled for user: ${userID}`);
    }

    res.status(200).send('OK');

  } catch (error) {
    console.error('❌ WEBHOOK ERROR:', error.message || 'Unknown');
    if (customer_reference) {
      try {
        const transaction = await Transaction.findOne({ transactionId: customer_reference });
        if (transaction?.userID) {
            const crashUserID = String(transaction.userID);
            await sendTransactionNotification(crashUserID, {
                title: 'Transaction Error',
                message: 'Service Error. Please contact support.',
                type: WebSocketMessageType.TRANSACTION_FAILED,
                accountId: crashUserID,
                data: { transactionId: customer_reference }
            });
        }
      } catch (e) { console.error('Crash Notification Failed:', e.message); }
    }
    res.status(500).send('Server Error');
  }
};
