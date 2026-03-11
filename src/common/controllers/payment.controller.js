// @ts-nocheck
import {
  mobileMoneyPayment,
  sendPayment,
  validatePhone, // ✅ Added validatePhone import
} from '@matatu/utils/payments';
import { WebSocketMessageType } from '../types/messageTypes';
import { sendTransactionNotification } from '../firebase/notifications';
import {
  depositApi,
  depositFailed,
  withdrawalApi,
  withdrawalFailed,
} from '@matatu/utils/transactionHooks';
import { sendToClient } from '@matatu/websocket/wsUtil';
// ✅ Import DataScope and Handler
import { handleNearbyPlayers, DataScope } from '@matatu/websocket/handlers/handleNearbyPlayers';
import { clients } from '@matatu/websocket/state';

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
 */
const calculateWithdrawalBreakdown = (totalAmount) => {
  for (const tier of WITHDRAWAL_CHARGES) {
    const possiblePrincipal = totalAmount - tier.fee;
    if (possiblePrincipal >= tier.min && possiblePrincipal <= tier.max) {
      return {
        isValid: true,
        principal: possiblePrincipal, 
        fee: tier.fee,                
        total: totalAmount            
      };
    }
  }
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
    'Invalid withdrawal amount', 
    'Daily limit exceeded',
    'Payment provider rejected',
    'Transfer initiation failed',
    'Phone number associated with blocked account',
    'Identity verification failed',
    'Identity Blocked',
    'Identity Blacklisted',
    'Account suspended due to security violation'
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

    if (amount > 10000) {
      return res.status(422).send({ status: 422, error: 'Maximum deposit amount is 10,000' });
    }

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
  const { User, Transaction, Prize, BlockedName } = req.db; // ✅ Ensure BlockedName is injected

  try {
    const { _id, amount, phoneNumber } = req.body; 

    // 1. Fetch User & Validation
    const user = await User.findById(_id);
    if (!user) return res.status(404).send({ status: 404, error: 'User not found' });
    if (user.isBlocked) return res.status(403).send({ status: 403, error: 'Account blocked.' });

    // 2. CHECK: Phone Number Blocklist (Database Level)
    const blockedUserWithPhone = await User.findOne({ phoneNumber: phoneNumber, isBlocked: true });
    if (blockedUserWithPhone) {
      const errMsg = 'This phone number is associated with a blocked account.';
      await sendTransactionNotification(_id, {
          title: 'Withdrawal Failed',
          message: errMsg,
          type: WebSocketMessageType.TRANSACTION_FAILED,
          accountId: _id,
          data: { type: 'withdrawal_failed', reason: 'Blocked Phone Number' }
      });
      return res.status(403).send({ status: 403, error: errMsg });
    }

    // 3. CHECK: Identity Verification & Name Blocking (Carrier Level)
    let realName = '';
    try {
      const validationRes = await validatePhone(phoneNumber);
      
      // Handle both success formats or failure
      if (!validationRes || (!validationRes.success && !validationRes.valid)) {
         return res.status(422).send({ status: 422, error: 'Identity verification failed. Please check the number.' });
      }

      // Extract name (handle 'customer_name' or fallback to 'name')
      realName = validationRes.customer_name || validationRes.name;

      // Handle Test Network case if necessary
      if (!realName && validationRes.network === 'Test Network') {
         realName = 'Test User';
      }

      if (!realName) {
         return res.status(422).send({ status: 422, error: 'Identity verification failed. Name not found.' });
      }
      
      // ✅ Trim whitespace, but DO NOT SPLIT
      realName = realName.trim();
      
      // ✅ STRICT REGEX: Matches whole name, Case-Insensitive
      const nameRegex = new RegExp(`^${realName}$`, 'i');

      // 🛑 A: Check if this name belongs to ANY blocked user in our User DB
      const blockedUserByName = await User.findOne({ names: nameRegex, isBlocked: true });
      if (blockedUserByName) {
        const errMsg = 'Transaction rejected. Identity associated with a blocked account.';
        await sendTransactionNotification(_id, {
            title: 'Withdrawal Failed',
            message: errMsg,
            type: WebSocketMessageType.TRANSACTION_FAILED,
            accountId: _id,
            data: { type: 'withdrawal_failed', reason: 'Identity Blocked' }
        });
        return res.status(403).send({ status: 403, error: errMsg });
      }

      // 🛑 B: Check specific BlockedName model (Blacklist)
      if (BlockedName) {
         // Using the same Strict Regex - No Splitting
         const manualBlock = await BlockedName.findOne({ name: nameRegex });
         
         if (manualBlock) {
             console.warn(`🚨 SECURITY: Blocking User ${_id} due to blacklisted name match: ${realName}`);
             
             // ⚡️ INSTANTLY BLOCK THE USER
             await User.findByIdAndUpdate(_id, { isBlocked: true });

             const errMsg = 'Account suspended due to security violation.';
             await sendTransactionNotification(_id, {
                title: 'Account Suspended',
                message: errMsg,
                type: WebSocketMessageType.TRANSACTION_FAILED,
                accountId: _id,
                data: { type: 'account_blocked', reason: 'Identity Blacklisted' }
             });
             
             // Return 403 Forbidden
             return res.status(403).send({ status: 403, error: errMsg });
         }
      }

    } catch (error) {
      console.error('Identity Verification Error:', error.message);
      // Decide if verification failure should block withdrawal (Secure default: Yes)
      return res.status(422).send({ status: 422, error: 'Identity verification service unavailable.' });
    }

    // 4. BREAKDOWN & RANGE VALIDATION
    const { isValid, principal, fee, total } = calculateWithdrawalBreakdown(amount);

    if (!isValid) {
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

    // 5. Wallet Balance Check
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

    // 6. Scam Detection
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

    // 7. Daily Limit Check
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

    // Aggregate by Phone Number (msisdn)
    const dailyStats = await Transaction.aggregate([
      { 
        $match: { 
          msisdn: phoneNumber, 
          type: 'SELL', 
          status: 'SUCCESS', 
          createdAt: { $gte: startOfDay } 
        } 
      },
      { $group: { _id: null, totalWithdrawn: { $sum: '$amount' } } },
    ]);
    const remainingLimit = effectiveDailyLimit - (dailyStats[0]?.totalWithdrawn || 0);

    if (total > remainingLimit) {
        const limitMsg = `Daily limit exceeded for this phone number. Remaining: ${Math.max(0, remainingLimit)}.`;
        await sendTransactionNotification(_id, {
            title: 'Withdrawal Failed',
            message: limitMsg,
            type: WebSocketMessageType.TRANSACTION_FAILED,
            accountId: _id,
            data: { type: 'limit_exceeded' }
        });
        return res.status(422).send({ status: 422, error: limitMsg });
    }

    // 8. Execute Payment
    const data = await sendPayment(
      _id,
      { 
        amount: principal,      
        fee,                    
        totalDeduction: total,  
        phoneNumber 
      },
      req.db
    );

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
  const { User, Transaction, Tournament, Prize, AppVersion, Theme } = req.db; 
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

      // ✅ 1. SEND IDENTIFY UPDATE (BALANCE SCOPE)
      try {
        const userData = await handleNearbyPlayers(
          userID, 
          null, 
          { User, Tournament, Prize, AppVersion, Theme }, 
          DataScope.BALANCE
        );

        const client = clients.get(userID);
        if (client) {
          sendToClient({
            ws: client.ws,
            message: {
              type: WebSocketMessageType.IDENTIFY,
              data: { user: userData } 
            }
          });
          console.log(`✅ Sent BALANCE update to user ${userID} after transaction.`);
        }
      } catch (err) {
        console.error(`❌ Failed to send balance update after transaction:`, err);
      }

      // ✅ 2. SEND PUSH NOTIFICATION
      await sendTransactionNotification(userID, fbMessage);

    } else {
      // FAILURE CASE
      let failureResult;
      let fbMessage;

      if (transactionType === 'SELL') {
        failureResult = await withdrawalFailed({ transactionId: customer_reference, message, provider }, req.db);

        // ✅ REFUND LOGIC: If withdrawal failed, we MUST put back the deducted balance
        // We explicitly check if existing logic hasn't already processed it, then refund.
        if (!failureResult.alreadyProcessed) {
           console.log(`ℹ️ Refund triggered for failed withdrawal: ${customer_reference} | Amount: ${displayAmount}`);
           await User.findByIdAndUpdate(userID, { $inc: { balance: displayAmount } });
        }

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