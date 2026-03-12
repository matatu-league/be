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

  // 1. Authenticate — get (or reuse) access token
  const token = await getAccessToken();
  
  // 2. Create a customer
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

  const chargeStatus = await getCharge(charge.id);

  // 5. List existing customers
 
  const { customers, pageInfo } = await listCustomers(1, 10);
}
