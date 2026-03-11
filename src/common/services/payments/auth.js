// src/auth.js
// Manages OAuth 2.0 token lifecycle for Flutterwave v4
// Tokens expire every 10 minutes — this module handles auto-refresh

'use strict';

require('dotenv').config();
const axios = require('axios');

const TOKEN_URL = process.env.FLW_TOKEN_URL ||
  'https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token';

let _accessToken = null;
let _expiresAt = 0; // unix ms timestamp when token expires

/**
 * Fetch a fresh access token from Flutterwave's identity provider.
 * Uses the client_credentials grant (machine-to-machine OAuth 2.0).
 */
async function fetchToken() {
  const clientId     = process.env.FLW_CLIENT_ID;
  const clientSecret = process.env.FLW_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error(
      'Missing FLW_CLIENT_ID or FLW_CLIENT_SECRET in environment variables.'
    );
  }

  const params = new URLSearchParams({
    client_id:     clientId,
    client_secret: clientSecret,
    grant_type:    'client_credentials',
  });

  const response = await axios.post(TOKEN_URL, params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  const { access_token, expires_in } = response.data;

  // Store token and calculate expiry (subtract 60s buffer before actual expiry)
  _accessToken = access_token;
  _expiresAt   = Date.now() + (expires_in - 60) * 1000;

  console.log(`[Auth] Token refreshed. Valid for ~${expires_in}s (refreshes at ${expires_in - 60}s).`);
  return _accessToken;
}

/**
 * Returns a valid access token, refreshing it automatically if expired or missing.
 * Call this before every API request.
 */
async function getAccessToken() {
  if (!_accessToken || Date.now() >= _expiresAt) {
    await fetchToken();
  }
  return _accessToken;
}

module.exports = { getAccessToken };