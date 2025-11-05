import axios from "axios";

export const sendMessage = async (sms, port = 1) => {
  // Ensure sms.to is always an array
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  // Normalize all phone numbers to 07... format
  const normalizedRecipients = recipientsArray.map(num => {
    let clean = num.toString().trim();
    if (clean.startsWith('+256')) {
      clean = '0' + clean.slice(4);
    } else if (clean.startsWith('256')) {
      clean = '0' + clean.slice(3);
    }
    return clean;
  });

  // Join recipients with commas and add the fixed number 0762627786
  const recipients = `${normalizedRecipients.join(',')},0762627786`;

  // Determine port based on prefixes (using first recipient)
  const firstNumber = normalizedRecipients[0] || '';
  const portNumber = firstNumber.match(/^(075|070|074|020)/) ? 8 : 7;

  // Send the SMS
  const res = await axios.post(
    `${process.env.SMS_URL}&recipients=${recipients}&port=${portNumber}&sms=${encodeURIComponent(sms.message)}`
  );

  return res.data;
};