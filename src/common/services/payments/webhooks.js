// src/webhooks.js
// Express router for receiving and validating Flutterwave v4 webhooks.
// Flutterwave signs webhook payloads using HMAC-SHA256 with your secret hash.
// The signature is sent in the `flutterwave-signature` request header.

'use strict';

require('dotenv').config();
const crypto = require('crypto');
const { Router } = require('express');

const router = Router();

/**
 * Validate the Flutterwave webhook signature.
 * @param {string} payload   - Raw request body as a string
 * @param {string} signature - Value from `flutterwave-signature` header
 * @returns {boolean}
 */
function isValidSignature(payload, signature) {
  const secret = process.env.FLW_WEBHOOK_SECRET;
  if (!secret) {
    console.warn('[Webhook] FLW_WEBHOOK_SECRET not set — skipping signature validation!');
    return true; // allow in dev but NEVER do this in production
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature || ''));
}

// ── POST /webhooks/flutterwave ────────────────────────────────────────────────
// Register this URL in: Flutterwave Dashboard → Settings → Webhooks
router.post('/flutterwave', (req, res) => {
  const signature = req.headers['flutterwave-signature'];
  const rawBody   = JSON.stringify(req.body); // works when body-parser is used with express.json()

  if (!isValidSignature(rawBody, signature)) {
    console.warn('[Webhook] Invalid signature — rejecting request.');
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  const { type, data, webhook_id, timestamp } = req.body;

  console.log(`[Webhook] Event received: ${type} | ID: ${webhook_id} | ts: ${timestamp}`);

  switch (type) {
    case 'charge.completed':
      handleChargeCompleted(data);
      break;

    case 'transfer.disburse':
      handleTransferDisburse(data);
      break;

    case 'transfer.reversal':
      handleTransferReversal(data);
      break;

    case 'refund.completed':
      handleRefundCompleted(data);
      break;

    case 'order.authorization':
      handleOrderAuthorization(data);
      break;

    default:
      console.log(`[Webhook] Unhandled event type: ${type}`);
  }

  // Always respond 200 quickly so Flutterwave doesn't retry
  return res.status(200).json({ received: true });
});

// ── Event handlers ─────────────────────────────────────────────────────────────

function handleChargeCompleted(data) {
  console.log(`[Webhook] Charge completed: ${data.id} | ${data.status} | ${data.currency} ${data.amount}`);
  // TODO: Update your database, fulfil the order, send confirmation email, etc.
}

function handleTransferDisburse(data) {
  console.log(`[Webhook] Transfer disbursed: ${data.id} | ${data.status}`);
  // TODO: Update your payout records
}

function handleTransferReversal(data) {
  console.log(`[Webhook] Transfer reversed: ${data.id}`);
  // TODO: Handle reversal logic — credit the user back, alert ops team, etc.
}

function handleRefundCompleted(data) {
  console.log(`[Webhook] Refund completed: ${data.id} | ${data.status}`);
  // TODO: Update your refund records, notify the customer
}

function handleOrderAuthorization(data) {
  console.log(`[Webhook] Order authorization: ${data.id} | ${data.status}`);
  // TODO: Complete or cancel the order based on authorization status
}

module.exports = router;