// services/sms.js
import axios from 'axios';

export const sendMessage = async (sms) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  const { port5, port8 } = recipientsArray.reduce(
    (acc, num) => {
      console.log('====num===', num);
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
        `${process.env.SMS_URL}&recipients=${port5.join(
          ',',
        )}&port=5&sms=${encodeURIComponent(sms.message)}`,
      ),
    );
  }

  if (port8.length > 0) {
    requests.push(
      axios.post(
        `${process.env.SMS_URL}&recipients=${port8.join(
          ',',
        )}&port=8&sms=${encodeURIComponent(sms.message)}`,
      ),
    );
  }

  return Promise.all(requests);
};

export const sendSMSOTP = async (phoneNumber, otpCode) => {
  try {
    const message = `Your verification code is: ${otpCode}. Do not share this code with anyone.`;
    
    await sendMessage({
      to: phoneNumber,
      message: message,
    });
    
    return true;
  } catch (error) {
    console.log("SMS Send Error:", error.message);
    throw new Error('Failed to send SMS message');
  }
};