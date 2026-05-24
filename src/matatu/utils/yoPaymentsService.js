import axios from 'axios';
import crypto from 'crypto';

/**
 * Yo! Payments Integration Service (v3.48)
 * Supports Sandbox and Production environments.
 */

const getConfig = () => ({
  username: process.env.YO_API_USERNAME,
  password: process.env.YO_API_PASSWORD,
  environment: 'production', // 'sandbox' or 'production'
  privateKey: process.env.YO_PRIVATE_KEY, // Used for Withdrawal Auth
  webhookUrl: process.env.YO_WEBHOOK_URL, // Base URL for IPN callbacks
});

const getEndpoint = (env) => {
  return env === 'production'
    ? 'https://paymentsapi1.yo.co.ug/ybs/task.php'
    : 'https://sandbox.yo.co.ug/services/yopaymentsdev/task.php';
};

/**
 * Helper to parse Yo! flat XML responses
 */
const parseYoResponse = (xml) => {
  const getTag = (tag) => {
    const match = xml.match(new RegExp(`<${tag}>(.*?)</${tag}>`));
    return match ? match[1] : null;
  };

  return {
    status: getTag('Status'),
    statusCode: getTag('StatusCode'),
    transactionStatus: getTag('TransactionStatus'),
    transactionReference: getTag('TransactionReference'),
    statusMessage: getTag('StatusMessage'),
    errorMessage: getTag('ErrorMessage'),
  };
};

/**
 * Generate RSA-SHA1 signature for Withdrawals
 */
const generateWithdrawalSignature = (params, privateKey) => {
  if (!privateKey) return { nonce: '', signature: '' };

  const nonce = crypto.randomBytes(16).toString('hex');
  const { username, amount, account, narrative, externalRef } = params;

  // Concatenate per API v3.48 Section 4.1
  const payload = `${username}${amount}${account}${narrative.substring(0, 255)}${(externalRef || '').substring(0, 255)}${nonce}`;

  const signer = crypto.createSign('RSA-SHA1');
  signer.update(payload);
  const signature = signer.sign(privateKey, 'base64');

  return { nonce, signature };
};

/**
 * Initiate a Deposit (Pull) Request
 * Sandbox amounts: 2944 (Failed), 8390 (Indeterminate), Others (Success)
 */
export const yoDeposit = async ({
  amount,
  phoneNumber,
  transactionId,
  narrative = 'Wallet Deposit',
}) => {
  const config = getConfig();

  const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
  <AutoCreate>
    <Request>
      <APIUsername>${config.username}</APIUsername>
      <APIPassword>${config.password}</APIPassword>
      <Method>acdepositfunds</Method>
      <NonBlocking>TRUE</NonBlocking>
      <Amount>${amount}</Amount>
      <Account>${phoneNumber}</Account>
      <Narrative>${narrative}</Narrative>
      <ExternalReference>${transactionId}</ExternalReference>
      <InstantNotificationUrl>${config.webhookUrl}/webhooks/payments/yo</InstantNotificationUrl>
      <FailureNotificationUrl>${config.webhookUrl}/webhooks/payments/yo/failure</FailureNotificationUrl>
    </Request>
  </AutoCreate>`;

  try {
    const response = await axios.post(
      getEndpoint(config.environment),
      xmlPayload,
      {
        headers: {
          'Content-Type': 'text/xml',
          'Content-transfer-encoding': 'text',
        },
      },
    );

    const parsed = parseYoResponse(response.data);
    if (parsed.status === 'ERROR') {
      throw new Error(
        parsed.errorMessage || parsed.statusMessage || 'Yo! Deposit Error',
      );
    }
    return parsed;
  } catch (error) {
    console.error(
      '[Yo! Deposit] Failed:',
      error.response?.data || error.message,
    );
    throw error;
  }
};

/**
 * Initiate a Withdrawal (B2C) Request
 * Sandbox amounts: 2111 (Failed), 3991 (Indeterminate), Others (Success)
 */
export const yoWithdraw = async ({
  amount,
  phoneNumber,
  transactionId,
  narrative = 'Wallet Withdrawal',
}) => {
  const config = getConfig();

  // Create signature if private key is provided
  const { nonce, signature } = generateWithdrawalSignature(
    {
      username: config.username,
      amount,
      account: phoneNumber,
      narrative,
      externalRef: transactionId,
    },
    config.privateKey,
  );

  const xmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
  <AutoCreate>
    <Request>
      <APIUsername>${config.username}</APIUsername>
      <APIPassword>${config.password}</APIPassword>
      <Method>acwithdrawfunds</Method>
      <NonBlocking>TRUE</NonBlocking>
      <Amount>${amount}</Amount>
      <Account>${phoneNumber}</Account>
      <Narrative>${narrative}</Narrative>
      <ExternalReference>${transactionId}</ExternalReference>
      ${nonce ? `<PublicKeyAuthenticationNonce>${nonce}</PublicKeyAuthenticationNonce>` : ''}
      ${signature ? `<PublicKeyAuthenticationSignatureBase64>${signature}</PublicKeyAuthenticationSignatureBase64>` : ''}
    </Request>
  </AutoCreate>`;

  try {
    const response = await axios.post(
      getEndpoint(config.environment),
      xmlPayload,
      {
        headers: {
          'Content-Type': 'text/xml',
          'Content-transfer-encoding': 'text',
        },
      },
    );

    const parsed = parseYoResponse(response.data);
    if (parsed.status === 'ERROR') {
      throw new Error(
        parsed.errorMessage || parsed.statusMessage || 'Yo! Withdrawal Error',
      );
    }
    return parsed;
  } catch (error) {
    console.error(
      '[Yo! Withdraw] Failed:',
      error.response?.data || error.message,
    );
    throw error;
  }
};
