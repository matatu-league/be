import {
  getAccessToken,
  mobileMoneyPayment,
  sendPayment,
} from '../utils/payments';
import { depositApi, depositFailed } from '../utils/depositApi';
import { WebSocketMessageType } from '../types/messageTypes';
import User from '../models/User';
import Referral from '../models/Referral';
import { sendTransactionNotification } from '../firebase/notifications';
import axios from 'axios';
import Transaction from '../models/Transaction';

export const processDeposit = async (req, res) => {
  try {
    const { amount } = req.body;

    // Build payment options dynamically
    const paymentOptions = {
      amount,
    };

    const data = await mobileMoneyPayment(req.user, paymentOptions);

    return res.status(200).send({ status: 200, data });
  } catch (error) {
    console.warn('Payment processing error:', error.message);

    return res.status(422).send({
      status: 422,
      error: 'Unable to process your transaction',
    });
  }
};

export const withdrawMoney = async (req, res) => {
  try {
    const { amount } = req.body;

    const data = await sendPayment(req.user.uid, {
      amount,
    });
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    return res
      .status(422)
      .send({ status: 422, error: 'Unable to process your transaction' });
  }
};

export const checkBalance = async (req, res) => {
  try {
    const { amount } = req.body;

    const data = await sendPayment(req.user.uid, {
      amount,
    });
    return res.status(200).send({ status: 200, data });
  } catch (error) {
    return res
      .status(422)
      .send({ status: 422, error: 'Unable to process your transaction' });
  }
};

// Reward configuration
const REWARD_CONFIG = {
  minDeposit: 500, // Minimum deposit amount to trigger referral reward
  referrerReward: 1000, // Amount referrer receives
  refereeBonus: 200, // Bonus amount for the new user (referee)
};

export const handlePaymentWebhook = async (req, res) => {
  const {
    status,
    message,
    customer_reference,
    internal_reference,
    amount,
    provider,
  } = req.body;

  try {
    if (status.toLowerCase() === 'success') {
      const depositResult = await depositApi({
        amount,
        infoMessage: message,
        provider,
        transactionId: customer_reference,
      });

      if (depositResult?.userUID) {
        // Check if this is a theme purchase
        const isThemePurchase = depositResult.type === 'THEME_PURCHASE';

        if (isThemePurchase) {
          // Send theme purchase notification
          await sendTransactionNotification(depositResult.userUID, {
            type: WebSocketMessageType.TRANSACTION_COMPLETED,
            accountId: depositResult.userUID,
            amount,
            transactionId: customer_reference,
            timestamp: new Date().toISOString(),
            message: `Theme purchased successfully for UGX ${amount.toLocaleString()}`,
            title: 'Theme Unlocked!',
          });
        } else {
          // Send regular deposit notification
          await sendTransactionNotification(depositResult.userUID, {
            type: WebSocketMessageType.TRANSACTION_COMPLETED,
            accountId: depositResult.userUID,
            amount,
            transactionId: customer_reference,
            timestamp: new Date().toISOString(),
            message: `You have added UGX ${amount.toLocaleString()} to your Matatu Wallet`,
            title: `You've got money!`,
          });

          // ✅ NEW: Check for referral and process reward if applicable
          try {
            const user = await User.findOne({ uid: depositResult.userUID });
            
            if (user) {
              console.log(`💰 Checking referral reward for user: ${user.username}`);

              // Find any referral where this user is the registered user and status is waiting_for_deposit
              const referral = await Referral.findOne({
                registeredUserId: user._id,
                status: 'waiting_for_deposit',
                registered: true
              }).populate('referrerId');

              if (referral && amount >= REWARD_CONFIG.minDeposit) {
                console.log(`🎉 Processing referral reward! Deposit: ${amount}, Min required: ${REWARD_CONFIG.minDeposit}`);

                // Update referral status to rewarded
                referral.status = 'rewarded';
                referral.addedCredit = amount;
                referral.rewardAmount = REWARD_CONFIG.referrerReward;
                referral.rewardedAt = new Date();
                await referral.save();

                // Reward the referrer
                const referrer = await User.findByIdAndUpdate(
                  referral.referrerId,
                  { $inc: { balance: REWARD_CONFIG.referrerReward } },
                  { new: true }
                );

                // Give bonus to the new user (referee)
                // await User.findByIdAndUpdate(
                //   user._id,
                //   { $inc: { balance: REWARD_CONFIG.refereeBonus } },
                //   { new: true }
                // );

                console.log(
                  `✅ Referral rewarded successfully!\n` +
                  `   Referrer (${referral.referrerAccountId}): +${REWARD_CONFIG.referrerReward}\n` +
                  `   Referee (${user.accountId}): +${REWARD_CONFIG.refereeBonus}\n` +
                  `   First deposit: ${amount}`
                );

                // Send notification to referrer
                if (referrer) {
                  await sendTransactionNotification(referrer.uid, {
                    type: WebSocketMessageType.REFERRAL_REWARDED,
                    accountId: referrer.accountId,
                    amount: REWARD_CONFIG.referrerReward,
                    timestamp: new Date().toISOString(),
                    message: `You earned ${REWARD_CONFIG.referrerReward} coins from referring ${user.username}!`,
                    title: 'Referral Reward!',
                    data: {
                      type: 'referral',
                      referredUser: user.username,
                      rewardAmount: REWARD_CONFIG.referrerReward,
                    },
                  });
                }

                // Send notification to referee about bonus
                await sendTransactionNotification(depositResult.userUID, {
                  type: WebSocketMessageType.REFERRAL_BONUS,
                  accountId: user.accountId,
                  amount: REWARD_CONFIG.refereeBonus,
                  timestamp: new Date().toISOString(),
                  message: `Welcome bonus! You received ${REWARD_CONFIG.refereeBonus} coins for being referred!`,
                  title: 'Welcome Bonus!',
                  data: {
                    type: 'referral_bonus',
                    bonusAmount: REWARD_CONFIG.refereeBonus,
                  },
                });

              } else if (referral && amount < REWARD_CONFIG.minDeposit) {
                console.log(
                  `ℹ️ Deposit amount ${amount} is below minimum ${REWARD_CONFIG.minDeposit} for referral reward`
                );
              } else {
                console.log(`ℹ️ No pending referral found for user ${user.username}`);
              }
            }
          } catch (referralError) {
            console.error('❌ Error processing referral reward:', referralError);
            // Don't fail the webhook if referral processing fails
          }
        }
      }
    } else {
      const failureResult = await depositFailed({
        transactionId: customer_reference,
        message,
        provider,
      });

      if (failureResult?.userUID) {
        await sendTransactionNotification(failureResult.userUID, {
          type: WebSocketMessageType.TRANSACTION_FAILED,
          transactionId: customer_reference,
          reason: message,
          timestamp: new Date().toISOString(),
          message: 'Your payment didnt go through. Try again.',
          title: 'Deposit Failed!',
          data: {
            type: 'transaction',
            transactionId: customer_reference,
            reason: message,
          },
        });
      }
    }

    res.status(200).send('OK');
  } catch (error) {
    console.error('Error processing webhook:', error);

    if (customer_reference) {
      await sendTransactionNotification(customer_reference, {
        type: WebSocketMessageType.TRANSACTION_FAILED,
        transactionId: customer_reference,
        reason: 'Internal server error processing transaction',
        timestamp: new Date().toISOString(),
        message: 'Internal server error processing your transaction',
        title: 'Transaction Error',
      });
    }

    res.status(500).send('Internal Server Error');
  }
};
