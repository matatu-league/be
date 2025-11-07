import axios from 'axios';

export const sendMessage = async (sms) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  const { port7, port8 } = recipientsArray.reduce(
    (acc, num) => {
      console.log('====num===', num);
      let clean = num?.trim();
      if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
      else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

      if (clean.match(/^(075|070|074|020)/)) acc.port8.push(clean);
      else acc.port7.push(clean);

      return acc;
    },
    { port7: [], port8: [] },
  );

  const requests = [];

  if (port7.length > 0) {
    requests.push(
      axios.post(
        `${process.env.SMS_URL}&recipients=${port7.join(
          ',',
        )}&port=8&sms=${encodeURIComponent(sms.message)}`,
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
