// src/index.js
// Flutterwave v4 — Full integration demo
// Runs an Express server (for webhooks) and demonstrates the payment flow end-to-end.

'use strict';

require('dotenv').config();
const express = require('express');
const { getAccessToken }  = require('./auth');
const { createCustomer, listCustomers } = require('./services/customerService');
const { createCharge, getCharge, refundCharge } = require('./services/paymentService');
const webhookRouter = require('./webhooks');

const app  = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use('/webhooks', webhookRouter);

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (_, res) => res.json({ status: 'ok' }));

// ── Demo: full payment flow ───────────────────────────────────────────────────
async function runPaymentDemo() {
  console.log('\n======================================');
  console.log(' Flutterwave v4 — Payment Flow Demo');
  console.log('======================================\n');

  // 1. Authenticate — get (or reuse) access token
  console.log('Step 1: Authenticating...');
  const token = await getAccessToken();
  console.log(`        Token acquired (first 20 chars): ${token.substring(0, 20)}...\n`);

  // 2. Create a customer
  console.log('Step 2: Creating a customer...');
  const customer = await createCustomer({
    name: {
      first: 'Amara',
      last:  'Okafor',
    },
    email: 'amara.okafor@example.com',
    phone: {
      country_code: '234',
      number:       '8012345678',
    },
    address: {
      line1:       '12 Broad Street',
      city:        'Lagos',
      state:       'Lagos',
      country:     'NG',
      postal_code: '100001',
    },
    meta: { source: 'demo-script' },
  });
  console.log(`        Customer created: ${customer.id}\n`);

  // 3. Initiate a Mobile Money charge (no card encryption needed — great for demos)
  console.log('Step 3: Creating a Mobile Money charge...');
  const charge = await createCharge({
    customerId: customer.id,
    amount:     5000,
    currency:   'GHS', // Ghanaian Cedi — switch to NGN, KES etc. as needed
    paymentMethod: {
      type: 'mobile_money',
      mobile_money: {
        network:      'MTN',
        country_code: '233',
        phone_number: '0241234567',
      },
    },
    description: 'Order #demo-001',
    meta:        { order_id: 'demo-001' },
  });
  console.log(`        Charge created: ${charge.id} | status: ${charge.status}\n`);

  // 4. Poll charge status (in production, use webhooks instead)
  console.log('Step 4: Fetching charge status...');
  const chargeStatus = await getCharge(charge.id);
  console.log(`        Charge status: ${chargeStatus.status}\n`);

  // 5. List existing customers
  console.log('Step 5: Listing customers (page 1)...');
  const { customers, pageInfo } = await listCustomers(1, 10);
  console.log(`        Found ${customers?.length ?? 0} customers on page ${pageInfo?.current_page ?? 1} of ${pageInfo?.total_pages ?? '?'}\n`);

  // 6. Refund demo (only works on succeeded charges — skipped here for demo)
  console.log('Step 6: Refund example (skipped in demo — charge is not yet succeeded)');
  console.log('        To refund, call: refundCharge(chargeId, { reason: "requested_by_customer" })\n');

  console.log('✅  Demo complete. Webhook server is running on port', PORT);
  console.log('    Register your webhook URL in the Flutterwave Dashboard:');
  console.log(`    POST https://your-domain.com/webhooks/flutterwave\n`);
}
