import axios from 'axios';
// Note: You may need to run `npm install africastalking` if you haven't already.
// const AfricasTalking = require('africastalking');

const ALLOWED_PREFIXES = ['039', '076', '077', '078', '079'];

const port2Prefixes = ['020', '070', '071', '073', '074', '075'];
const port7Prefixes = ['039', '076', '077', '078', '079']; 

interface SmsPayload {
  to: string | string[];
  message: string;
}

/**
 * ------------------------------------------------------------------
 * 1. ORIGINAL CUSTOM SMS SERVICE
 * ------------------------------------------------------------------
 * Formats numbers to local format (07...) and sends via a custom URL.
 */
export const sendMessage = async (sms: SmsPayload) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  // Ensure environment variable exists
  const smsUrl = process.env.SMS_URL;
  if (!smsUrl) {
    console.warn('⚠️ SMS_URL is missing. Custom SMS sending skipped.');
    return;
  }

  const validRecipients: string[] = [];

  // 1. Clean and filter numbers based on ALLOWED_PREFIXES
  recipientsArray.forEach((num) => {
    let clean = num?.toString().trim();
    if (!clean) return;

    // Standardize numbers to local format (0...)
    if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
    else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

    // Check if the number starts with an allowed prefix
    const isAllowed = ALLOWED_PREFIXES.some(prefix => clean.startsWith(prefix));
    
    if (isAllowed) {
      validRecipients.push(clean);
    } else {
      console.warn(`⚠️ Skipped ${clean}: Prefix not in ALLOWED_PREFIXES.`);
    }
  });

  if (validRecipients.length === 0) {
    console.log('⚠️ No valid recipients matched the allowed prefixes. Skipping SMS.');
    return;
  }

  const results = [];

  try {
    // 2. Send SMS to each valid recipient one by one (Android Bridge Format)
    for (const recipient of validRecipients) {
      const payload = {
        to: recipient,
        message: sms.message,
        slot: 1 // Defaulting to SIM 1 
      };

      const response = await axios.post(smsUrl, payload, {
        headers: { 'Content-Type': 'application/json' }
      });

      console.log(`📬 SMS Bridge Response for ${recipient}:`, JSON.stringify(response.data, null, 2));

      // 3. Strict check for the expected success payload (removed code !== 0 as bridge doesn't return it)
      if (!response.data || response.data.success !== true) {
        throw new Error(`Bridge returned an error for ${recipient}: ${JSON.stringify(response.data)}`);
      }

      // Log warning if present, but don't fail the request since success is true
      if (response.data.warning) {
        console.warn(`⚠️ Custom SMS Bridge Warning for ${recipient}: ${response.data.warning}`);
      }

      console.log(`✅ Custom SMS Sent successfully to ${recipient}`);
      results.push({ to: recipient, data: response.data });
    }

    return results;
  } catch (error: any) {
    console.error(`❌ Custom SMS Service Error: ${error.message}`);

    if (error.response) {
      console.error(`🚨 API Error Response Data:`, JSON.stringify(error.response.data, null, 2));
    }

    // Throw error so the scheduler correctly logs it as 'failed'
    throw error;
  }
};

/**
 * ------------------------------------------------------------------
 * 2. AFRICA'S TALKING SMS SERVICE
 * ------------------------------------------------------------------
 * Formats numbers to international E.164 format (+256...) and sends via AT.
 */
export const sendAfricasTalkingMessage = async (sms: SmsPayload) => {
  // Ensure environment variables exist
  const apiKey = 'atsk_6b35c9358d689f39a59d47f9db8a1613e02643f9ae322c6594c7c97d9d7299b3597ba309';
  const username = 'yobo';

  if (!apiKey || !username) {
    console.warn('⚠️ Africa\'s Talking credentials (AT_API_KEY, AT_USERNAME) are missing. SMS sending skipped.');
    return;
  }

  // Initialize the Africa's Talking SDK
  const AfricasTalking = require('africastalking')({ apiKey, username });
  const smsService = AfricasTalking.SMS;

  smsService.send({
    to: ['+256766389284'],
    message: "hello world from matatu api"
  })
    .then((response: any) => {
        console.log(response);
    })
    .catch((error: any) => {
        console.log(error);
    });
};


/**
 * ------------------------------------------------------------------
 * 3. UGSMS API v2 SERVICE
 * ------------------------------------------------------------------
 * Formats numbers to local format (07...) and sends via UGSMS REST API.
 */
export const sendUgSmsMessage = async (sms: SmsPayload) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  // Standardize numbers to local format (07...)
  const recipients = recipientsArray.map((num) => {
    let clean = num?.toString().trim();
    
    if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
    else if (clean.startsWith('256')) clean = '0' + clean.slice(3);
    
    return clean;
  }).filter(num => num && num.length > 0);

  if (recipients.length === 0) {
    console.warn('⚠️ No valid recipients found for UGSMS.');
    return; 
  }

  // Construct the payload based on the API requirements
  const payload = {
    numbers: recipients.join(','), 
    message_body: sms.message,
    sender_id: process.env.UGSMS_SENDER_ID || "UGSMS" 
  };

  try {
    const response = await axios.post(
      'https://www.ugsms.com/api/v2/sms/send',
      payload,
      {
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          // Prioritize environment variable, fallback to the hardcoded key
          'X-API-Key': process.env.UGSMS_API_KEY || 'gFY9KkqIvJMzmouzVmENC5MqXCfuvEmT9Zz7HjC8S87JAiOyj5zX7sOPgzJ8wBF7'
        }
      }
    );

    if (response.data?.success) {
      console.log(`✅ UGSMS Sent successfully. Remaining balance: ${response.data.data?.remaining_balance}`);
    } else {
      console.warn(`⚠️ UGSMS sent but returned false success:`, response.data);
    }
    
    return response.data;
  } catch (error: any) {
    console.error(`❌ UGSMS Service Error: ${error.message}`);
    if (error.response) {
      console.error('UGSMS Error Details:', error.response.data);
    }
  }
};
