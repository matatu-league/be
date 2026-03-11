// src/flutterwaveClient.js
// Axios instance pre-configured for Flutterwave v4 API.
// Automatically injects Bearer token and required headers on every request.

'use strict';

require('dotenv').config();
const axios      = require('axios');
const { v4: uuidv4 } = require('uuid');
const { getAccessToken } = require('./auth');

const BASE_URL = process.env.FLW_BASE_URL || 'https://f4bexperience.flutterwave.com';

const client = axios.create({
  baseURL: BASE_URL,
  headers: { 'Content-Type': 'application/json' },
});

// ── Request interceptor ────────────────────────────────────────────────────────
// Runs before every outgoing request.
// Injects: Authorization header, X-Trace-Id for observability.
client.interceptors.request.use(async (config) => {
  const token = await getAccessToken();

  config.headers['Authorization'] = `Bearer ${token}`;
  config.headers['X-Trace-Id']    = config.headers['X-Trace-Id'] || uuidv4();

  return config;
});

// ── Response interceptor ──────────────────────────────────────────────────────
// Normalises errors so callers always receive a consistent error shape.
client.interceptors.response.use(
  (response) => response,
  (error) => {
    const status  = error.response?.status;
    const data    = error.response?.data;
    const message = data?.error?.message || data?.message || error.message;

    console.error(`[API Error] ${status} — ${message}`, data);
    return Promise.reject({ status, message, data });
  }
);

module.exports = client;