import axios from "axios";

export const sendMessage = async (sms, port = 1) => {
  const res = await axios.post(
    `${process.env.SMS_URL}&recipients=${sms.to}&port=${
      sms.to.match(/25675|25670|25674|256200/) ? 8 : 8
    }&sms=${sms.message}`,
  );
  return res.data;
};
