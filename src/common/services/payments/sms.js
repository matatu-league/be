import axios from 'axios';

// Utility function to introduce delay
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Utility function to split array into chunks
const chunkArray = (array, size) => {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
};

export const sendMessage = async (sms) => {
  const recipientsArray = Array.isArray(sms.to) ? sms.to : [sms.to];

  const { port5, port8, invalid } = recipientsArray.reduce(
    (acc, num) => {
      let clean = num?.trim();
      
      // Normalize phone numbers
      if (clean.startsWith('+256')) clean = '0' + clean.slice(4);
      else if (clean.startsWith('256')) clean = '0' + clean.slice(3);

      // Validate and route based on prefix
      if (clean.match(/^(070|075|074|020)/)) {
        // Port 8: MTN (070, 075, 074) and Airtel (020)
        acc.port8.push(clean);
      } else if (clean.match(/^(076|077|078|079)/)) {
        // Port 5: MTN (076, 077, 078, 079)
        acc.port5.push(clean);
      } else {
        // Invalid number - doesn't match any valid prefix
        acc.invalid.push({ original: num, normalized: clean });
      }

      return acc;
    },
    { port5: [], port8: [], invalid: [] },
  );

  // Log invalid numbers if any
  if (invalid.length > 0) {
    console.warn('⚠️ Invalid phone numbers detected:', invalid);
    const invalidNumbers = invalid.map(i => i.original).join(', ');
    throw new Error(`Invalid phone numbers (must start with 070, 074, 075, 020, 076, 077, 078, or 079): ${invalidNumbers}`);
  }

  // Headers configuration as per API documentation
  const axiosConfig = {
    headers: {
      'Content-Type': 'application/json;charset=utf-8'
    }
  };

  // Generate unique task IDs
  const generateTaskId = () => Math.floor(Date.now() / 1000);

  const BATCH_SIZE = 20;
  const COOLDOWN_MS = 30000; // 30 seconds

  // Function to send a batch to a specific port
  const sendBatch = async (port, recipients, batchIndex, totalBatches) => {
    console.log(`📤 Sending batch ${batchIndex + 1}/${totalBatches} via port ${port} to ${recipients.length} recipient(s)`);
    
    const payload = {
      type: 'send-sms',
      task_num: 1,
      tasks: [
        {
          tid: generateTaskId() + batchIndex,
          from: String(port),
          to: recipients.join(','),
          sms: sms.message,
          chs: 'utf8',
          coding: 0,
          sdr: 1, // Enable success report
          fdr: 1, // Enable failure report
          dr: 0,  // Disable SMS delivery report
          tmo: 30 // Timeout in seconds
        }
      ]
    };

    const response = await axios.post(
      `${process.env.SMS_URL1}/goip_post_sms.html?username=${process.env.SMS_USERNAME || 'root'}&password=${process.env.SMS_PASSWORD || 'root'}`,
      payload,
      axiosConfig
    );

    return { response, port, recipients };
  };

  // Process batches for a specific port
  const processBatches = async (port, recipients) => {
    const batches = chunkArray(recipients, BATCH_SIZE);
    const results = [];
    
    console.log(`📊 Processing ${recipients.length} recipients in ${batches.length} batch(es) for port ${port}`);

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      
      try {
        const result = await sendBatch(port, batch, i, batches.length);
        results.push(result);
        
        // Add cooldown delay between batches (except after the last batch)
        if (i < batches.length - 1) {
          console.log(`⏳ Cooldown: waiting 30 seconds before next batch...`);
          await delay(COOLDOWN_MS);
        }
      } catch (error) {
        console.error(`❌ Error in batch ${i + 1}/${batches.length} for port ${port}:`, error.message);
        // Store the error but continue with other batches
        results.push({ error, port, recipients: batch, batchIndex: i });
      }
    }

    return results;
  };

  try {
    const allResults = [];

    // Process port 5 batches
    if (port5.length > 0) {
      console.log(`\n🔵 Starting Port 5 processing...`);
      const port5Results = await processBatches(5, port5);
      allResults.push(...port5Results);
    }

    // Add delay between ports if both have recipients
    if (port5.length > 0 && port8.length > 0) {
      console.log(`\n⏳ Inter-port cooldown: waiting 30 seconds...`);
      await delay(COOLDOWN_MS);
    }

    // Process port 8 batches
    if (port8.length > 0) {
      console.log(`\n🔵 Starting Port 8 processing...`);
      const port8Results = await processBatches(8, port8);
      allResults.push(...port8Results);
    }

    // Check all results for errors
    const errors = [];
    const successfulResponses = [];

    allResults.forEach(result => {
      if (result.error) {
        // Batch-level error (network, timeout, etc.)
        errors.push({
          port: result.port,
          recipients: result.recipients,
          code: 500,
          reason: result.error.message,
          batchIndex: result.batchIndex
        });
      } else {
        // Check response data for API-level errors
        const { response, port, recipients } = result;
        
        if (response.data) {
          let parsedData = null;
          
          // Always try to parse if it's a string
          if (typeof response.data === 'string') {
            try {
              // Clean up malformed JSON (like trailing commas or empty quotes)
              let cleanedData = response.data.trim();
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
          
          // Check API response structure
          if (parsedData) {
            // Check main response code
            if (parsedData.code && parsedData.code !== 200) {
              errors.push({
                port,
                recipients,
                code: parsedData.code,
                reason: parsedData.reason || 'Unknown error',
                httpStatus: response.status,
                rawResponse: response.data
              });
            }
            
            // Check task status array for individual task errors
            if (parsedData.status && Array.isArray(parsedData.status)) {
              parsedData.status.forEach(task => {
                const statusCode = parseInt(task.status.split(' ')[0]);
                if (statusCode !== 0) {
                  errors.push({
                    port,
                    recipients,
                    code: statusCode,
                    reason: task.status,
                    taskId: task.tid,
                    httpStatus: response.status,
                    rawResponse: response.data
                  });
                }
              });
            }
            
            // If no errors found, mark as successful
            if (parsedData.code === 200) {
              successfulResponses.push(response);
            }
          }
        }
      }
    });
    
    // Report results
    const totalRecipients = recipientsArray.length;
    const successCount = successfulResponses.length;
    
    if (errors.length > 0) {
      const errorMessage = errors.map(e => 
        `Port ${e.port} (${e.recipients.length} recipients): ${e.reason} (Code: ${e.code})`
      ).join('; ');
      
      console.warn(`⚠️ Partial success: ${successCount} batch(es) succeeded, ${errors.length} failed`);
      
      const error = new Error(`SMS sending partially failed: ${errorMessage}`);
      error.details = errors;
      error.successfulResponses = successfulResponses;
      error.partialSuccess = successCount > 0;
      throw error;
    }
    
    // All batches successful
    console.log(`\n✅ All SMS batches sent successfully to ${totalRecipients} recipient(s)!`);
    return successfulResponses;
    
  } catch (error) {
    // Handle errors
    if (error.details) {
      // Our custom error with details
      console.error('❌ SMS Error Details:', JSON.stringify(error.details, null, 2));
      throw error;
    } else {
      // Network or other axios errors
      console.error('❌ SMS Network Error:', error.message);
      throw new Error(`SMS network error: ${error.message}`);
    }
  }
};