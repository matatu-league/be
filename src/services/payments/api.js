
const chargeRates = [
  { min: 3000, max: 5000, fee: 300 },
  { min: 5001, max: 25000, fee: 800 },
  { min: 25001, max: 50000, fee: 1000 },
  { min: 50001, max: Infinity, fee: 1500 }
];

const { default: axios } = require('axios');
const { default: User } = require('../../models/User');
const { default: Transaction } = require('../../models/Transaction');

const extractData = (text) => {
  if (text.match('Reason:')) {
    const amountRegex = /UGX (\d+(?:,\d{3})*(?:\.\d{2})?) from/;
    const companyNumberRegex = /\b256\d+\b/g;
    const transactionIdRegex = /ID: (\d+)/;
    // Use regex to extract data
    const amountMatch = text.match(amountRegex);
    const phone = text.match(companyNumberRegex);
    const transId = text.match(transactionIdRegex);
    // Check if matches were found
    if (amountMatch && phone && transId) {
      const amount = Number(amountMatch[1].replace(/,/g, ''));
      const phoneNumber = `+${phone[1] ? phone[1] : phone[0]}`;
      const transactionId = transId[1];
      // this.deposit({ amount, phoneNumber, transactionId })
    }
  }
  return null;
};

const getRes = async (ussd, port) => {
  const { NODE_ENV, DEV_DEVICE_URL, PROD_DEVICE_URL } = process.env;
  const deviceUrl = PROD_DEVICE_URL;

  const { data, config } = await axios.post(
    `${deviceUrl}&port=${port}&ussd=${ussd}`,
  );
  console.log('body', data, config.url);
  return data;
};

exports.getYakaDetails = async (req, res) => {
  try {
    if (!req.params.meter)
      return res.status(400).send({ error: 'meter number not provided' });
    const data = await getRes(`*185*4*1*1*2*${req.params.meter}%23`, 4);
    const nameRegex = /A\/C No: (\d+)/;
    const amountDueRegex = /Amount Due: (\d+)/;
    const accountNameRegex = /A\/C Name: (\S+\s+\S+)/;
    const accountNameMatch = data.resp.match(accountNameRegex);
    const nameMatch = data.resp.match(nameRegex);
    const amountDueMatch = data.resp.match(amountDueRegex);
    const accountName = accountNameMatch ? accountNameMatch[1] : null;
    const name = nameMatch ? nameMatch[1] : null;
    const amountDue = amountDueMatch ? amountDueMatch[1] : null;
    return res.status(200).send({
      status: 200,
      data: {
        name,
        accountName: accountName?.replace('  ', ''),
        amountDue,
      },
    });
  } catch (error) {
  } finally {
    getRes(`*185%23`, 1);
  }
  console.log('=======');
};

const getBalance = (text) => {
  const balPattern = /balance is UGX ([\d,]+(?:\.\d{2})?)/;
  const match = text.match(balPattern);
  return match ? parseFloat(match[1].replace(/,/g, '')) : null;
};

// Convert phone number from 0758... format to +256758... format for validation
const formatPhoneToMsisdn = (phoneNumber) => {
  // Remove any spaces, dashes, or special characters
  const cleaned = phoneNumber.replace(/[\s\-]/g, '');
  
  // If already starts with +256, return as is
  if (cleaned.startsWith('+256')) {
    return cleaned;
  }
  
  // Remove + if it exists at the start
  const withoutPlus = cleaned.startsWith('+') ? cleaned.substring(1) : cleaned;
  
  // If starts with 0, replace with +256
  if (withoutPlus.startsWith('0')) {
    return '+256' + withoutPlus.substring(1);
  }
  
  // If starts with 256, add +
  if (withoutPlus.startsWith('256')) {
    return '+' + withoutPlus;
  }
  
  // Otherwise, assume it needs +256 prefix
  return '+256' + withoutPlus;
};

// Generate unique transaction ID
const generateTransactionId = () => {
  return `TXN${Date.now()}${Math.random().toString(36).substring(2, 9).toUpperCase()}`;
};

// Validate phone number via Relworx API
const validatePhone = async (msisdn) => {
  try {
    const apiKey = 'a6d10c136873fd.e0jfX4fshl9u_YyDvkiiXA';
    const response = await axios.post(
      'https://payments.relworx.com/api/mobile-money/validate',
      { msisdn },
      {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/vnd.relworx.v2',
          Authorization: `Bearer ${apiKey}`,
        },
      },
    );
    return response.data;
  } catch (error) {
    console.log('Validation error:', error.message);
    throw new Error('Phone validation failed');
  }
};

// Helper function to calculate service charge based on amount
const calculateServiceCharge = (amount) => {
  for (const rate of chargeRates) {
    if (amount >= rate.min && amount <= rate.max) {
      return rate.fee;
    }
  }
  return 0; // Default if no range matches
};

exports.payNow = async (req, res) => {
  let transaction = null;
  const transactionId = generateTransactionId();
  const user = req.user;

  try {
    // 1. Input Validation
    const { amount } = req.body;

    if (!amount) {
      return res.status(400).json({
        status: 400,
        message: 'Payment Failed',
        error: 'Amount is required',
      });
    }

    // Validate amount is a positive number
    if (isNaN(amount) || amount <= 0) {
      return res.status(400).json({
        status: 400,
        message: 'Payment Failed',
        error: 'Invalid amount',
      });
    }

    // Calculate service charge based on the amount
    const serviceCharge = calculateServiceCharge(amount);
    const totalAmount = amount + serviceCharge;

    console.log(`Amount: ${amount}, Service Charge: ${serviceCharge}, Total: ${totalAmount}`);

    // Check if user has a phone number
    if (!user.phoneNumber) {
      return res.status(400).json({
        status: 400,
        message: 'Payment Failed',
        error: 'Phone number not found for user. Please update your profile.',
      });
    }

    // Use phone number from user DB
    const userPhoneNumber = user.phoneNumber;

    // 3. Check User Balance (check against total amount including charge)
    console.log('Checking user balance...');
    if (!user.balance && user.balance !== 0) {
      return res.status(500).json({
        status: 500,
        message: 'Payment Failed',
        error: 'Unable to retrieve user balance',
      });
    }

    console.log(`User balance: ${user.balance}, Required (including charge): ${totalAmount}`);

    // Verify user has sufficient funds for amount + service charge
    if (user.balance < totalAmount) {
      // Create failed transaction for insufficient user funds
      transaction = await Transaction.create({
        transactionId,
        msisdn: userPhoneNumber,
        amount,
        serviceCharge,
        totalAmount,
        status: 'FAILED',
        type: 'WITHDRAWAL',
        user: user._id,
        description: 'Payment transaction',
        meta: {
          error: 'Insufficient user balance',
          userBalance: user.balance,
          required: totalAmount,
          breakdown: {
            amount,
            serviceCharge,
          },
        },
      });

      return res.status(400).json({
        status: 400,
        message: 'Payment Failed',
        error: 'Insufficient balance in your account',
        transactionId,
        details: {
          balance: user.balance,
          amount,
          serviceCharge,
          totalRequired: totalAmount,
        },
      });
    }

    // 4. Convert phone number to msisdn format (+256...)
    const msisdn = formatPhoneToMsisdn(userPhoneNumber);
    console.log(`Converted phone ${userPhoneNumber} to msisdn ${msisdn}`);

    // Validate phone number format
    const phoneRegex = /^\+256[0-9]{9}$/;
    if (!phoneRegex.test(msisdn)) {
      // Create failed transaction for invalid phone format
      transaction = await Transaction.create({
        transactionId,
        msisdn,
        amount,
        serviceCharge,
        totalAmount,
        status: 'FAILED',
        type: 'WITHDRAWAL',
        user: user._id,
        description: 'Payment transaction',
        meta: {
          error: 'Invalid phone number format',
          originalPhone: userPhoneNumber,
        },
      });

      return res.status(400).json({
        status: 400,
        message: 'Payment Failed',
        error: 'Invalid phone number format. Expected format: 0758... or +256758...',
        transactionId,
      });
    }

    // 5. Validate Phone Number via API
    console.log('Validating phone number...');
    let phoneValidation;
    try {
      phoneValidation = await validatePhone(msisdn);
      
      if (!phoneValidation) {
        // Create failed transaction for invalid phone
        transaction = await Transaction.create({
          transactionId,
          msisdn,
          amount,
          serviceCharge,
          totalAmount,
          status: 'FAILED',
          type: 'WITHDRAWAL',
          user: user._id,
          meta: {
            error: 'Phone number validation failed',
            validationResponse: phoneValidation,
          },
        });

        return res.status(400).json({
          status: 400,
          message: 'Payment Failed',
          error: 'Phone number is not valid or not registered for mobile money',
          transactionId,
        });
      }

      console.log('Phone validation successful:', phoneValidation);
    } catch (validationError) {
      // Create failed transaction for validation error
      transaction = await Transaction.create({
        transactionId,
        msisdn,
        amount,
        serviceCharge,
        totalAmount,
        status: 'FAILED',
        type: 'WITHDRAWAL',
        user: user._id,
        meta: {
          error: 'Phone validation service error',
          errorMessage: validationError.message,
        },
      });

      return res.status(500).json({
        status: 500,
        message: 'Payment Failed',
        error: 'Unable to validate phone number',
        transactionId,
      });
    }

    const port = 1;

    // 6. Check System Balance (check against the amount only, not including service charge)
    console.log('Checking system balance...');
    const balanceData = await getRes(`*185*8*1*25803%23`, port);

    if (!balanceData || !balanceData.resp) {
      // Create failed transaction
      transaction = await Transaction.create({
        transactionId,
        msisdn,
        amount,
        serviceCharge,
        totalAmount,
        status: 'FAILED',
        type: 'WITHDRAWAL',
        user: user._id,
        provider: phoneValidation?.data?.provider || 'Unknown',
        description: 'Payment transaction',
        meta: {
          error: 'Unable to retrieve system balance',
        },
      });

      return res.status(500).json({
        status: 500,
        message: 'Payment Failed',
        error: 'Unable to retrieve system balance',
        transactionId,
      });
    }

    const systemBalance = getBalance(balanceData.resp);

    if (!systemBalance && systemBalance !== 0) {
      // Create failed transaction
      transaction = await Transaction.create({
        transactionId,
        msisdn,
        amount,
        serviceCharge,
        totalAmount,
        status: 'FAILED',
        type: 'WITHDRAWAL',
        user: user._id,
        provider: phoneValidation?.data?.provider || 'Unknown',
        description: 'Payment transaction',
        meta: {
          error: 'Unable to parse system balance',
          balanceResponse: balanceData.resp,
        },
      });

      return res.status(500).json({
        status: 500,
        message: 'Payment Failed',
        error: 'Unable to parse system balance',
        transactionId,
      });
    }

    console.log(`System balance: ${systemBalance}, Required: ${amount}`);

    // 7. Verify Sufficient System Funds (only need to send the amount, not the service charge)
    if (systemBalance < amount) {
      // Create failed transaction for insufficient system funds
      transaction = await Transaction.create({
        transactionId,
        msisdn,
        amount,
        serviceCharge,
        totalAmount,
        status: 'FAILED',
        type: 'WITHDRAWAL',
        user: user._id,
        provider: phoneValidation?.data?.provider || 'Unknown',
        description: 'Payment transaction',
        meta: {
          error: 'Insufficient system funds',
          systemBalance,
          required: amount,
        },
      });

      return res.status(500).json({
        status: 500,
        message: 'Payment Failed',
        error: 'System has insufficient funds to process payment',
        transactionId,
      });
    }

    // 8. Create pending transaction with service charge details
    transaction = await Transaction.create({
      transactionId,
      msisdn,
      amount,
      serviceCharge,
      totalAmount,
      status: 'PENDING',
      type: 'WITHDRAWAL',
      user: user._id,
      provider: phoneValidation?.data?.provider || 'Unknown',
      meta: {
        phoneValidation,
        userBalance: user.balance,
        systemBalance,
        chargeBreakdown: {
          baseAmount: amount,
          serviceCharge,
          totalCharged: totalAmount,
        },
      },
    });

    // 9. Process Payment - ONLY send the base amount (not including service charge)
    console.log('Processing payment...');

    const resp1 = await getRes(`*185*1*1%23`, port);

    if (resp1.resp !== 'Enter number that you are sending to') {
      // Update transaction to failed
      transaction.status = 'FAILED';
      transaction.meta = {
        ...transaction.meta,
        error: 'No response from payment service',
        resp1,
      };
      await transaction.save();

      return res.status(400).json({
        status: 400,
        message: 'Payment Failed',
        error: 'No response from payment service',
        transactionId,
      });
    }

    // Send only the base amount (service charge stays with you)
    const resp2 = await getRes(
      `${msisdn}*${amount}*PAYMENT*25803%23`,
      port,
    );

    // 10. Deduct total amount (amount + service charge) from user balance
    user.balance -= totalAmount;
    await user.save();

    // 11. Update transaction to success
    transaction.status = 'SUCCESS';
    transaction.meta = {
      ...transaction.meta,
      paymentResponse: resp2,
      completedAt: new Date().toISOString(),
      newUserBalance: user.balance,
    };
    await transaction.save();

    return res.status(201).json({
      status: 201,
      message: 'Payment Successful',
      transactionId,
      data: {
        amount,
        serviceCharge,
        totalCharged: totalAmount,
        phoneNumber: userPhoneNumber,
        msisdn,
        provider: phoneValidation?.data?.provider,
        previousBalance: user.balance + totalAmount,
        newBalance: user.balance,
        timestamp: new Date().toISOString(),
        result: resp2,
      },
    });
  } catch (error) {
    console.error('Payment error:', error);

    // Update or create failed transaction
    try {
      if (transaction) {
        transaction.status = 'FAILED';
        transaction.meta = {
          ...transaction.meta,
          error: 'Internal server error',
          errorMessage: error.message,
          errorStack: error.stack,
        };
        await transaction.save();
      } else {
        // Create failed transaction if none exists
        await Transaction.create({
          transactionId,
          msisdn: req.body.phoneNumber || 'unknown',
          amount: req.body.amount,
          serviceCharge: calculateServiceCharge(req.body.amount || 0),
          totalAmount: req.body.amount + calculateServiceCharge(req.body.amount || 0),
          status: 'FAILED',
          type: 'WITHDRAWAL',
          description: 'Payment transaction',
          meta: {
            error: 'Internal server error',
            errorMessage: error.message,
          },
        });
      }
    } catch (dbError) {
      console.error('Failed to save transaction:', dbError);
    }

    return res.status(500).json({
      status: 500,
      message: 'Payment Failed',
      error: 'Internal server error',
      transactionId,
      details: error.message,
    });
  }
};

// Helper function to validate getRes responses
function validateGetResResponse(response) {
  return response && (response.resp || response.status);
}

// Optional: Add a timeout wrapper for getRes calls
async function getResWithTimeout(command, port, timeoutMs = 30000) {
  return Promise.race([
    getRes(command, port),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Request timeout')), timeoutMs),
    ),
  ]);
}

exports.validatePhone = validatePhone;
exports.formatPhoneToMsisdn = formatPhoneToMsisdn;