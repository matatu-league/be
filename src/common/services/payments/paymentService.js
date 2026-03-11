// src/services/paymentService.js
// Handles charge creation, status polling, and refunds via Flutterwave v4 API.
// Supports card, mobile money, bank transfer, and USSD payment methods.

'use strict';

const { v4: uuidv4 } = require('uuid');
const client = require('../flutterwaveClient');

/**
 * Initiate a charge (payment request).
 *
 * @param {object} params
 * @param {string}  params.customerId    - Customer ID (cus_...)
 * @param {number}  params.amount        - Amount to charge (e.g. 5000)
 * @param {string}  params.currency      - ISO 4217 code (e.g. "NGN", "GHS", "KES")
 * @param {object}  params.paymentMethod - Payment method object (see examples below)
 * @param {string}  [params.description] - Human-readable charge description
 * @param {string}  [params.redirectUrl] - URL to redirect after 3DS / auth
 * @param {object}  [params.meta]        - Custom key-value metadata (strings only)
 * @param {string}  [params.reference]   - Your unique idempotency reference (auto-generated if omitted)
 * @returns {Promise<object>} charge object from Flutterwave
 *
 * ── Payment method examples ──────────────────────────────────────────────────
 *
 * Card:
 *   { type: 'card', card: { number, cvv, expiry_month, expiry_year } }
 *   Note: card data must be AES-256-GCM encrypted before sending to Flutterwave.
 *   See: https://developer.flutterwave.com/docs/encryption
 *
 * Mobile Money:
 *   { type: 'mobile_money', mobile_money: { network: 'MTN', country_code: '233', phone_number: '0201234567' } }
 *
 * Bank Transfer (Pay With Bank Transfer):
 *   { type: 'bank_transfer', bank_transfer: { account_type: 'dynamic' } }
 *
 * USSD:
 *   { type: 'ussd', ussd: { account_bank: '033' } }
 */
async function createCharge({
  customerId,
  amount,
  currency,
  paymentMethod,
  description = 'Payment',
  redirectUrl,
  meta = {},
  reference,
}) {
  const ref = reference || `flw-ref-${uuidv4()}`;

  const payload = {
    customer:       customerId,
    amount,
    currency,
    payment_method: paymentMethod,
    description,
    redirect_url:   redirectUrl,
    meta,
    reference:      ref,
  };

  const response = await client.post('/charges', payload, {
    headers: { 'X-Idempotency-Key': ref },
  });

  const charge = response.data.data;
  console.log(`[Payment] Charge created: ${charge.id} | status: ${charge.status}`);

  // Handle next_action — Flutterwave may require additional steps
  if (charge.next_action) {
    console.log(`[Payment] Next action required: ${charge.next_action.type}`);
    console.log('[Payment] Next action details:', JSON.stringify(charge.next_action, null, 2));
  }

  return charge;
}

/**
 * Retrieve a charge by ID.
 * Use this to poll for status updates (e.g. after webhook / redirect).
 *
 * @param {string} chargeId - Charge ID (chg_...)
 * @returns {Promise<object>} charge object
 */
async function getCharge(chargeId) {
  const response = await client.get(`/charges/${chargeId}`);
  return response.data.data;
}

/**
 * Update a charge — used to supply additional authorization data
 * (e.g. OTP, AVS address fields, PIN).
 *
 * @param {string} chargeId      - Charge ID (chg_...)
 * @param {object} updatePayload - Additional fields required by next_action
 * @returns {Promise<object>} updated charge object
 */
async function updateCharge(chargeId, updatePayload) {
  const response = await client.put(`/charges/${chargeId}`, updatePayload);
  const charge = response.data.data;
  console.log(`[Payment] Charge updated: ${chargeId} | status: ${charge.status}`);
  return charge;
}

/**
 * Refund a completed charge.
 *
 * @param {string} chargeId - Charge ID (chg_...) to refund
 * @param {object} [options]
 * @param {number} [options.amount]  - Partial refund amount (omit for full refund)
 * @param {string} [options.reason]  - 'duplicate' | 'fraudulent' | 'requested_by_customer' | 'expired_uncaptured_charge'
 * @param {object} [options.meta]    - Custom metadata
 * @returns {Promise<object>} refund object
 */
async function refundCharge(chargeId, { amount, reason = 'requested_by_customer', meta = {} } = {}) {
  const payload = { charge_id: chargeId, reason, meta };
  if (amount) payload.amount = amount;

  const response = await client.post('/refunds', payload);
  const refund = response.data.data;
  console.log(`[Payment] Refund initiated: ${refund.id} | status: ${refund.status}`);
  return refund;
}

module.exports = { createCharge, getCharge, updateCharge, refundCharge };