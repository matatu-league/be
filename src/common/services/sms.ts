import axios from 'axios';

export const sendMessage = async (sms: { to: string | string[], message: string }) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  // Ensure environment variable exists
  const smsUrl = process.env.SMS_URL;
  if (!smsUrl) {
    throw new Error('Primary SMS configuration (SMS_URL) is missing');
  }

  // Split numbers into Port 5 and Port 8 based on prefix
  const { port5, port8 } = recipientsArray.reduce(
    (acc, num) => {
      let clean = num?.toString().trim();
      
      // Standardize to local format (07...)
      if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
      else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

      // Determine port based on carrier prefix
      if (clean.match(/^(075|070|074|020)/)) {
        acc.port8.push(clean);
      } else {
        acc.port5.push(clean);
      }

      return acc;
    },
    { port5: [] as string[], port8: [] as string[] },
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
    throw new Error('No valid recipients found for Primary Service ports');
  }

  try {
    const responses = await Promise.all(requests);

    console.log('Primary SMS responses:', responses.map(r => r.data));

    // Check each response for actual errors in the body
    const errors: any[] = [];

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
            if (
              response.data.toLowerCase().includes('error') ||
              response.data.toLowerCase().includes('fail') ||
              response.data.toLowerCase().includes('bad request')
            ) {
              errors.push({
                port,
                recipients,
                code: 500,
                reason: response.data,
                httpStatus: response.status,
              });
              return;
            }
          }
        } else if (typeof response.data === 'object') {
          parsedData = response.data;
        }

        // Check if parsed data indicates an error code >= 400 OR code 6 (timeout)
        if (parsedData && parsedData.code && (parsedData.code >= 400 || parsedData.code === 6)) {
          errors.push({
            port,
            recipients,
            code: parsedData.code,
            reason: parsedData.reason || (parsedData.code === 6 ? 'timeout' : 'Unknown error'),
            httpStatus: response.status,
            rawResponse: response.data,
          });
        }
      }
    });

    // If any errors were found, throw to alert the caller
    if (errors.length > 0) {
      const errorMessage = errors
        .map((e) => `Port ${e.port}: ${e.reason} (Code: ${e.code})`)
        .join('; ');

      const error: any = new Error(`Primary SMS sending failed: ${errorMessage}`);
      error.details = errors;
      throw error;
    }

    return responses;

  } catch (error: any) {
    console.error(`❌ SMS Service Error: ${error.message}`);
    // Re-throw so the calling function knows the SMS failed
    throw error;
  }
};