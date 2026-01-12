import axios from 'axios';

export const sendMessage = async (sms) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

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
        `${process.env.SMS_URL1}&recipients=${port5.join(
          ',',
        )}&port=5&sms=${encodeURIComponent(sms.message)}`,
      ),
    );
  }

  if (port8.length > 0) {
    requests.push(
      axios.post(
        `${process.env.SMS_URL1}&recipients=${port8.join(
          ',',
        )}&port=8&sms=${encodeURIComponent(sms.message)}`,
      ),
    );
  }

  try {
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
    
    // If any errors were found, throw them
    if (errors.length > 0) {
      const errorMessage = errors.map(e => 
        `Port ${e.port} (${e.recipients.join(', ')}): ${e.reason} (Code: ${e.code})`
      ).join('; ');
      
      const error = new Error(`SMS sending failed: ${errorMessage}`);
      error.details = errors;
      error.responses = responses;
      throw error;
    }
    
    // All responses are successful
    console.log(`✅ SMS sent successfully to ${recipientsArray.length} recipient(s)`);
    return responses;
    
  } catch (error) {
    // Handle axios errors or our custom errors
    if (error.details) {
      // Our custom error with details
      // console.error('❌ SMS Error Details:', JSON.stringify(error.details, null, 2));
      throw error;
    } else {
      // Network or other axios errors
      // console.error('❌ SMS Network Error:', error.message);
      throw new Error(`SMS network error: ${error.message}`);
    }
  }
};