// services/whatsapp.js
import axios from 'axios';
import { sendSMSOTP } from './sms.js';

const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || 'EAAeMd7cfgbUBQOqTqOgb51d3EponsF5AXMNgifh622Jvzrm4X4zFMcG27sZAHURFYiURc4lZBJqKVZC7kvDE6Ju9NZBMTvffPoXjGYAPtEfYeMekQBDrozNSUZC4s8BtD95hHafcH4dzOR1uaxDXsobg7CdKckfkK2j2rMtnYs1AZA3rg2PjPEmkfqk57KISvMGp8urJNpnqjonkpkRadfQVW8ZCaoj9SQ3A2WjXX9BNbb2LSgMkg8n6GtrExg88uwSNy3DHYk4F6fxscSuIWY49sjWgwZDZD';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || '917920944734318';

/**
 * Check if a phone number is registered on WhatsApp
 * @param {string} phoneNumber - Phone number in format +256XXXXXXXXX
 * @returns {Promise<boolean>} - true if on WhatsApp, false otherwise
 */
export const isWhatsAppUser = async (phoneNumber) => {
  try {
    const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/contacts`;
    
    const payload = {
      blocking: "wait",
      contacts: [phoneNumber],
      force_check: true
    };

    const config = {
      headers: {
        'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      }
    };

    const response = await axios.post(url, payload, config);
    
    // Response format:
    // {
    //   "contacts": [{
    //     "input": "+256770123456",
    //     "wa_id": "256770123456",  // Present if user is on WhatsApp
    //     "status": "valid"
    //   }]
    // }
    
    if (response.data && response.data.contacts && response.data.contacts.length > 0) {
      const contact = response.data.contacts[0];
      // If wa_id exists, the user is on WhatsApp
      return !!contact.wa_id;
    }
    
    return false;
  } catch (error) {
    console.error("WhatsApp Contact Check Error:", error.response ? error.response.data : error.message);
    // If check fails, assume not on WhatsApp (fail gracefully)
    return false;
  }
};

/**
 * Send OTP via WhatsApp
 */
export const sendWhatsAppOTP = async (phoneNumber, otpCode) => {
  try {
    const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/messages`;
    
    const payload = {
      messaging_product: "whatsapp",
      to: phoneNumber,
      type: "template",
      template: {
        name: "auth_otp", 
        language: { code: "en_US" },
        components: [
          {
            type: "body",
            parameters: [
              {
                type: "text",
                text: otpCode
              }
            ]
          }
        ]
      }
    };

    const config = {
      headers: {
        'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      }
    };

    await axios.post(url, payload, config);
    return true;
  } catch (error) {
    console.log("WhatsApp Send Error:", error.response ? error.response.data : error.message);
    throw new Error('Failed to send WhatsApp message');
  }
};

/**
 * Smart send: Check if user is on WhatsApp first, then send via appropriate channel
 * @param {string} phoneNumber - Phone number in format +256XXXXXXXXX
 * @param {string} otpCode - 4-digit OTP code
 * @returns {Promise<{success: boolean, channel: string}>}
 */
export const sendOTPSmart = async (phoneNumber, otpCode) => {
  try {
    // Check if user is on WhatsApp
    const onWhatsApp = await isWhatsAppUser(phoneNumber);
    
    if (onWhatsApp) {
      console.log(`${phoneNumber} is on WhatsApp, sending via WhatsApp...`);
      await sendWhatsAppOTP(phoneNumber, otpCode);
      return { success: true, channel: 'whatsapp' };
    } else {
      console.log(`${phoneNumber} is NOT on WhatsApp, sending via SMS...`);
      await sendSMSOTP(phoneNumber, otpCode);
      return { success: true, channel: 'sms' };
    }
  } catch (error) {
    console.error('Smart send failed:', error.message);
    throw error;
  }
};

// Export sendSMSOTP from sms.js for convenience
export { sendSMSOTP };