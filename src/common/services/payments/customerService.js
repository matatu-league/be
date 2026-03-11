// src/services/customerService.js
// Create and list customers via Flutterwave v4 API.

'use strict';

const client = require('../flutterwaveClient');

/**
 * Create a new customer.
 * @param {object} customerData
 * @param {object} customerData.name       - { first, middle?, last }
 * @param {string} customerData.email      - valid email address
 * @param {object} customerData.phone      - { country_code, number }
 * @param {object} [customerData.address]  - { line1, city, state, country, postal_code }
 * @param {object} [customerData.meta]     - key-value string pairs
 * @returns {Promise<object>} created customer object
 */
async function createCustomer(customerData) {
  const response = await client.post('/customers', customerData);
  console.log('[Customer] Created:', response.data.data?.id);
  return response.data.data;
}

/**
 * List all customers (paginated).
 * @param {number} [page=1]  - page number (min: 1)
 * @param {number} [size=10] - results per page (10–50)
 * @returns {Promise<object>} { customers: [], pageInfo: {} }
 */
async function listCustomers(page = 1, size = 10) {
  const response = await client.get('/customers', { params: { page, size } });
  return {
    customers: response.data.data,
    pageInfo:  response.data.meta?.page_info,
  };
}

module.exports = { createCustomer, listCustomers };