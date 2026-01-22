import axios from 'axios';

// --- Helper Functions ---

// Helper to format phone numbers for Africa's Talking (Strictly +256...)
const formatPhoneNumberForAT = (phoneNumber: string) => {
  let clean = phoneNumber?.toString().trim().replace(/\s+/g, '');

  // Remove existing + if present to standardize first
  if (clean.startsWith('+')) clean = clean.substring(1);

  // If starts with 256, just add +
  if (clean.startsWith('256')) return '+' + clean;

  // If starts with 0, replace with +256 (Uganda specific)
  if (clean.startsWith('0')) return '+256' + clean.substring(1);

  // If it's 9 digits (7XXXXXXXX), add +256
  if (clean.length === 9) return '+256' + clean;

  // Default to adding + if it looks like a full number without it
  return '+' + clean;
};

// Fallback Service: Africa's Talking
const sendViaAfricasTalking = async (recipients: string[], message: string) => {
  const apiKey = process.env.AT_API_KEY;
  const username = process.env.AT_USERNAME; // e.g., 'sandbox' or your app username
  const senderId = process.env.AT_SENDER_ID; // Optional alphanumeric sender ID

  if (!apiKey || !username) {
    throw new Error("Africa's Talking configuration (AT_API_KEY, AT_USERNAME) missing");
  }

  // Format recipients to international format (+256...)
  const recipientsList = Array.isArray(recipients) ? recipients : [recipients];
  const phoneNumbers = recipientsList.map(formatPhoneNumberForAT);

  console.log(`🌍 Sending fallback SMS via Africa's Talking to ${phoneNumbers.length} recipients: ${phoneNumbers.join(', ')}`);

  const payload: any = {
    username: username,
    message: message,
    phoneNumbers: phoneNumbers
  };

  if (senderId) {
    payload.senderId = senderId;
  }

  try {
    const response = await axios.post(
      'https://api.africastalking.com/version1/messaging/bulk',
      payload,
      {
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'apiKey': apiKey
        }
      }
    );

    // Check response structure
    // Expected: { "SMSMessageData": { "Recipients": [ { "status": "Success", ... } ] } }
    const messageData = response.data?.SMSMessageData;
    const recipientsData = messageData?.Recipients;

    if (recipientsData && Array.isArray(recipientsData)) {
      // Filter out any that didn't succeed
      const failures = recipientsData.filter((r: any) => r.status !== 'Success');
      
      if (failures.length > 0 && failures.length === recipientsData.length) {
         // All messages failed
         const reason = failures[0].status || 'Unknown Status';
         throw new Error(`AT SMS Failed for all recipients. Reason: ${reason}`);
      }

      console.log(`✅ Africa's Talking SMS sent. Success: ${recipientsData.length - failures.length}, Failed: ${failures.length}`);
      return response.data;
    } else {
      console.warn('⚠️ Unexpected Africa\'s Talking response format:', response.data);
      // If we got a 200 OK but weird body, we assume it might have worked or we can't do much else.
      return response.data;
    }

  } catch (error: any) {
    // Extract meaningful error message from axios response if available
    const errorMsg = error.response?.data?.message || error.response?.data || error.message;
    console.error("❌ Africa's Talking API Error:", JSON.stringify(errorMsg));
    throw new Error(`Africa's Talking Failed: ${typeof errorMsg === 'object' ? JSON.stringify(errorMsg) : errorMsg}`);
  }
};

// --- Main Exported Function ---

export const sendMessage = async (sms) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  // Try Primary Service First
  try {
    // Ensure environment variable exists
    const smsUrl = process.env.SMS_URL1;
    if (!smsUrl) {
      console.warn('⚠️ Missing SMS_URL1, switching immediately to fallback provider.');
      throw new Error('Primary SMS configuration missing');
    }

    const { port5, port8 } = recipientsArray.reduce(
      (acc, num) => {
        let clean = num?.trim();
        if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
        else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

        if (clean.match(/^(075|070|074|020)/)) acc.port8.push(clean);
        else acc.port5.push(clean);

        return acc;
      },
      { port5: [], port8: [] },
    );

    const requests = [];

    if (port5.length > 0) {
      requests.push(
        axios.post(
          `${smsUrl}&recipients=${port5.join(',')}&port=5&sms=${encodeURIComponent(sms.message)}`,
        ),
      );
    }

    if (port8.length > 0) {
      requests.push(
        axios.post(
          `${smsUrl}&recipients=${port8.join(',')}&port=8&sms=${encodeURIComponent(sms.message)}`,
        ),
      );
    }

    if (requests.length === 0) {
      // If no numbers matched the primary port logic, they might be international or malformed.
      // Throwing here forces the fallback to handle them (which has looser formatting rules).
      throw new Error('No valid recipients found for Primary Service ports');
    }

    const responses = await Promise.all(requests);
    
    // Check each response for actual errors in the body
    const errors = [];
    
    responses.forEach((response, index) => {
      const port = index === 0 && port5.length > 0 ? 5 : 8;
      const recipients = port === 5 ? port5 : port8;
      
      // Check if response body indicates an error
      if (response.data) {
        let parsedData = null;
        
        // Always try to parse if it's a string
        if (typeof response.data === 'string') {
          try {
            // Clean up malformed JSON (like trailing commas or empty quotes)
            let cleanedData = response.data.trim();
            // Remove trailing comma and empty quotes before closing brace
            cleanedData = cleanedData.replace(/,\s*""?\s*}/, '}');
            parsedData = JSON.parse(cleanedData);
          } catch (parseError) {
            console.warn('⚠️ Failed to parse SMS response:', response.data);
            // If can't parse, check for error keywords in string
            if (response.data.toLowerCase().includes('error') || 
                response.data.toLowerCase().includes('fail') ||
                response.data.toLowerCase().includes('bad request')) {
              errors.push({
                port,
                recipients,
                code: 500,
                reason: response.data,
                httpStatus: response.status
              });
              return;
            }
          }
        } else if (typeof response.data === 'object') {
          parsedData = response.data;
        }
        
        // Check if parsed data indicates an error
        if (parsedData && parsedData.code && parsedData.code >= 400) {
          errors.push({
            port,
            recipients,
            code: parsedData.code,
            reason: parsedData.reason || 'Unknown error',
            httpStatus: response.status,
            rawResponse: response.data
          });
        }
      }
    });
    
    // If any errors were found in the primary service, throw to trigger fallback
    if (errors.length > 0) {
      const errorMessage = errors.map(e => 
        `Port ${e.port}: ${e.reason} (Code: ${e.code})`
      ).join('; ');
      
      const error: any = new Error(`Primary SMS sending failed: ${errorMessage}`);
      error.details = errors;
      throw error;
    }
    
    // All responses are successful
    console.log(`✅ SMS sent successfully via Primary Service to ${recipientsArray.length} recipient(s)`);
    return responses;
    
  } catch (primaryError: any) {
    console.error(`⚠️ Primary SMS Service Failed: ${primaryError.message}`);
    console.log("🔄 Attempting to send via Fallback Service (Africa's Talking)...");

    // --- Fallback Mechanism ---
    try {
      return await sendViaAfricasTalking(recipientsArray, sms.message);
    } catch (fallbackError: any) {
      console.error('❌ CRITICAL: Both Primary and Fallback SMS services failed.');
      console.error('   > Primary Error:', primaryError.message);
      console.error('   > Fallback Error:', fallbackError.message);
      
      // Throw a combined error so the caller knows everything failed
      throw new Error(`All SMS providers failed. Primary: ${primaryError.message}. Fallback: ${fallbackError.message}`);
    }
  }
};
