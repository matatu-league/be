import axios from 'axios';

export const sendMessage = async (sms: { to: string | string[], message: string }) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  // Ensure environment variable exists
  const smsUrl = process.env.SMS_URL;
  if (!smsUrl) {
    console.warn('⚠️ SMS_URL is missing. SMS sending skipped.');
    return;
  }

  // Standardize numbers to local format (07...)
  const recipients = recipientsArray.map((num) => {
    let clean = num?.toString().trim();
    
    if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
    else if (clean.startsWith('256')) clean = '0' + clean.slice(3);
    
    return clean;
  }).filter(num => num && num.length > 0);

  if (recipients.length === 0) {
    return; // No valid numbers
  }

  try {
    // Send single request for all recipients without port differentiation
    const response = await axios.post(
      `${smsUrl}&recipients=${recipients.join(',')}&sms=${encodeURIComponent(sms.message)}`,
    );

    // Simple logging
    console.log(`✅ SMS Sent to ${recipients.length} recipients`);
    return response;
  } catch (error: any) {
    console.error(`❌ SMS Service Error: ${error.message}`);
    // We log but don't throw, to prevent blocking the main flow
  }
};