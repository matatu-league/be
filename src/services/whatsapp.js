// services/whatsapp.js
import axios from 'axios';

const WHATSAPP_TOKEN = 'EAAeMd7cfgbUBQOqTqOgb51d3EponsF5AXMNgifh622Jvzrm4X4zFMcG27sZAHURFYiURc4lZBJqKVZC7kvDE6Ju9NZBMTvffPoXjGYAPtEfYeMekQBDrozNSUZC4s8BtD95hHafcH4dzOR1uaxDXsobg7CdKckfkK2j2rMtnYs1AZA3rg2PjPEmkfqk57KISvMGp8urJNpnqjonkpkRadfQVW8ZCaoj9SQ3A2WjXX9BNbb2LSgMkg8n6GtrExg88uwSNy3DHYk4F6fxscSuIWY49sjWgwZDZD'; // Move this to process.env in production
const PHONE_NUMBER_ID = '917920944734318';

export const sendWhatsAppOTP = async (phoneNumber, otpCode) => {
  try {
    const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/messages`;
    
    const payload = {
      messaging_product: "whatsapp",
      to: phoneNumber,
      type: "template",
      template: {
        // Replace 'auth_otp' with your actual OTP template name created in Meta Business Manager
        // If you are stuck testing with 'jaspers_market...', it won't allow variables.
        name: "auth_otp", 
        language: { code: "en_US" },
        components: [
          {
            type: "body",
            parameters: [
              {
                type: "text",
                text: otpCode // This injects the 4 digits into the template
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