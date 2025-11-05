// server.js

const puppeteer = require('puppeteer');
const path = require('path');
import { chromium } from 'playwright';

import express from 'express';

const router = express.Router();

// Store browser instance
let browser = null;
let page = null;

// Initialize Puppeteer with user data
async function initBrowser() {
  if (!browser) {
    browser = await puppeteer.launch({
      headless: false, // Set to true for headless mode
      defaultViewport: null,
      args: ['--start-maximized', '--no-sandbox', '--disable-setuid-sandbox'],
      userDataDir: './user_data', // Persist login session
    });
  }
  return browser;
}

// Routes

// Home page
router.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Open Telegram Web
router.post('/open', async (req, res) => {
  (async () => {
    const browser = await chromium.connectOverCDP('http://localhost:9222');
    const contexts = browser.contexts();
    const page = contexts[0].pages()[0]; // attach to existing tab
  
    await page.goto('https://web.telegram.org/k/#-2434763172');
    await page.locator('.content .bottom .info').click();
  })();
});

// Send message to a group
router.post('/api/send-message', async (req, res) => {
  const { groupName, message } = req.body;

  if (!groupName || !message) {
    return res.status(400).json({
      success: false,
      error: 'Group name and message are required',
    });
  }

  try {
    if (!page || page.isClosed()) {
      return res.status(400).json({
        success: false,
        error: 'Please open Telegram first',
      });
    }

    // Wait for page to be ready
    await page.waitForTimeout(2000);

    // Search for the group
    const searchSelector = 'input[type="text"].input-search';
    await page.waitForSelector(searchSelector, { timeout: 10000 });
    await page.click(searchSelector);
    await page.type(searchSelector, groupName, { delay: 100 });

    // Wait for search results
    await page.waitForTimeout(2000);

    // Click on the first result (your group)
    const chatSelector = '.chatlist-chat';
    await page.waitForSelector(chatSelector, { timeout: 10000 });
    await page.click(chatSelector);

    // Wait for chat to open
    await page.waitForTimeout(1500);

    // Find message input and type message
    const messageInputSelector = '.input-message-input';
    await page.waitForSelector(messageInputSelector, { timeout: 10000 });
    await page.click(messageInputSelector);
    await page.type(messageInputSelector, message, { delay: 50 });

    // Wait a bit before sending
    await page.waitForTimeout(500);

    // Send message (press Enter)
    await page.keyboard.press('Enter');

    res.json({
      success: true,
      message: `Message sent to ${groupName}`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// Send messages to multiple groups
router.post('/api/send-bulk-messages', async (req, res) => {
  const { groups, message } = req.body;

  if (!groups || !Array.isArray(groups) || !message) {
    return res.status(400).json({
      success: false,
      error: 'Groups array and message are required',
    });
  }

  try {
    if (!page || page.isClosed()) {
      return res.status(400).json({
        success: false,
        error: 'Please open Telegram first',
      });
    }

    const results = [];

    for (const groupName of groups) {
      try {
        // Search for the group
        const searchSelector = 'input[type="text"].input-search';
        await page.waitForSelector(searchSelector, { timeout: 10000 });
        await page.click(searchSelector);

        // Clear search
        await page.evaluate(() => {
          document.querySelector('input[type="text"].input-search').value = '';
        });

        await page.type(searchSelector, groupName, { delay: 100 });
        await page.waitForTimeout(2000);

        // Click on the first result
        const chatSelector = '.chatlist-chat';
        await page.waitForSelector(chatSelector, { timeout: 10000 });
        await page.click(chatSelector);
        await page.waitForTimeout(1500);

        // Type and send message
        const messageInputSelector = '.input-message-input';
        await page.waitForSelector(messageInputSelector, { timeout: 10000 });
        await page.click(messageInputSelector);
        await page.type(messageInputSelector, message, { delay: 50 });
        await page.waitForTimeout(500);
        await page.keyboard.press('Enter');

        results.push({ group: groupName, success: true });

        // Wait between messages to avoid rate limiting
        await page.waitForTimeout(3000);
      } catch (error) {
        results.push({
          group: groupName,
          success: false,
          error: error.message,
        });
      }
    }

    res.json({
      success: true,
      results,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// Close browser
router.post('/api/close-browser', async (req, res) => {
  try {
    if (browser) {
      await browser.close();
      browser = null;
      page = null;
    }
    res.json({
      success: true,
      message: 'Browser closed',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

export default router;

// Start server
// app.listen(PORT, () => {
//   console.log(`Server running on http://localhost:${PORT}`);
// });

// // Cleanup on exit
// process.on('SIGINT', async () => {
//   if (browser) {
//     await browser.close();
//   }
//   process.exit();
// });

/* 
CREATE FILE: public/index.html

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Telegram Message Automation</title>
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }

    body {
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      padding: 20px;
    }

    .container {
      max-width: 800px;
      margin: 0 auto;
      background: white;
      border-radius: 15px;
      box-shadow: 0 20px 60px rgba(0,0,0,0.3);
      padding: 40px;
    }

    h1 {
      color: #333;
      margin-bottom: 10px;
      font-size: 2em;
    }

    .subtitle {
      color: #666;
      margin-bottom: 30px;
      font-size: 0.9em;
    }

    .section {
      margin-bottom: 30px;
      padding: 25px;
      background: #f8f9fa;
      border-radius: 10px;
      border-left: 4px solid #667eea;
    }

    .section h2 {
      color: #333;
      margin-bottom: 15px;
      font-size: 1.3em;
    }

    .form-group {
      margin-bottom: 15px;
    }

    label {
      display: block;
      margin-bottom: 5px;
      color: #555;
      font-weight: 500;
    }

    input[type="text"],
    textarea {
      width: 100%;
      padding: 12px;
      border: 2px solid #ddd;
      border-radius: 8px;
      font-size: 14px;
      transition: border-color 0.3s;
    }

    input[type="text"]:focus,
    textarea:focus {
      outline: none;
      border-color: #667eea;
    }

    textarea {
      min-height: 100px;
      resize: vertical;
      font-family: inherit;
    }

    button {
      background: #667eea;
      color: white;
      border: none;
      padding: 12px 30px;
      border-radius: 8px;
      font-size: 16px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.3s;
      margin-right: 10px;
      margin-top: 10px;
    }

    button:hover {
      background: #5568d3;
      transform: translateY(-2px);
      box-shadow: 0 5px 15px rgba(102, 126, 234, 0.4);
    }

    button:active {
      transform: translateY(0);
    }

    button:disabled {
      background: #ccc;
      cursor: not-allowed;
      transform: none;
    }

    .btn-danger {
      background: #dc3545;
    }

    .btn-danger:hover {
      background: #c82333;
    }

    .status {
      padding: 15px;
      border-radius: 8px;
      margin-top: 15px;
      display: none;
    }

    .status.success {
      background: #d4edda;
      color: #155724;
      border: 1px solid #c3e6cb;
      display: block;
    }

    .status.error {
      background: #f8d7da;
      color: #721c24;
      border: 1px solid #f5c6cb;
      display: block;
    }

    .loader {
      display: inline-block;
      width: 20px;
      height: 20px;
      border: 3px solid rgba(255,255,255,.3);
      border-radius: 50%;
      border-top-color: #fff;
      animation: spin 1s ease-in-out infinite;
      margin-left: 10px;
    }

    @keyframes spin {
      to { transform: rotate(360deg); }
    }

    .group-input-container {
      display: flex;
      gap: 10px;
      margin-bottom: 10px;
    }

    .group-input-container input {
      flex: 1;
    }

    .group-list {
      margin-top: 15px;
      padding: 15px;
      background: white;
      border-radius: 8px;
      max-height: 200px;
      overflow-y: auto;
    }

    .group-item {
      padding: 8px 12px;
      background: #e9ecef;
      border-radius: 5px;
      margin-bottom: 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .remove-btn {
      background: #dc3545;
      color: white;
      border: none;
      padding: 5px 10px;
      border-radius: 5px;
      cursor: pointer;
      font-size: 12px;
      margin: 0;
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>📱 Telegram Message Automation</h1>
    <p class="subtitle">Automate sending messages to your Telegram groups</p>

    <!-- Step 1: Open Telegram -->
    <div class="section">
      <h2>Step 1: Open Telegram Web</h2>
      <p style="margin-bottom: 15px; color: #666;">First, open Telegram Web and login if needed.</p>
      <button onclick="openTelegram()" id="openBtn">
        Open Telegram
      </button>
      <div id="openStatus" class="status"></div>
    </div>

    <!-- Step 2: Single Message -->
    <div class="section">
      <h2>Step 2: Send Message to One Group</h2>
      <div class="form-group">
        <label>Group Name:</label>
        <input type="text" id="groupName" placeholder="Enter group name...">
      </div>
      <div class="form-group">
        <label>Message:</label>
        <textarea id="message" placeholder="Enter your message..."></textarea>
      </div>
      <button onclick="sendMessage()" id="sendBtn">
        Send Message
      </button>
      <div id="sendStatus" class="status"></div>
    </div>

    <!-- Step 3: Bulk Messages -->
    <div class="section">
      <h2>Step 3: Send to Multiple Groups</h2>
      <div class="form-group">
        <label>Add Groups:</label>
        <div class="group-input-container">
          <input type="text" id="bulkGroupName" placeholder="Enter group name...">
          <button onclick="addGroup()">Add Group</button>
        </div>
        <div id="groupList" class="group-list" style="display: none;"></div>
      </div>
      <div class="form-group">
        <label>Message for All Groups:</label>
        <textarea id="bulkMessage" placeholder="Enter message to send to all groups..."></textarea>
      </div>
      <button onclick="sendBulkMessages()" id="bulkBtn">
        Send to All Groups
      </button>
      <div id="bulkStatus" class="status"></div>
    </div>

    <!-- Step 4: Close Browser -->
    <div class="section">
      <h2>Cleanup</h2>
      <button onclick="closeBrowser()" class="btn-danger">
        Close Browser
      </button>
      <div id="closeStatus" class="status"></div>
    </div>
  </div>

  <script>
    const groups = [];

    function showStatus(elementId, message, isSuccess) {
      const el = document.getElementById(elementId);
      el.textContent = message;
      el.className = 'status ' + (isSuccess ? 'success' : 'error');
      setTimeout(() => {
        el.className = 'status';
      }, 5000);
    }

    function setLoading(buttonId, isLoading) {
      const btn = document.getElementById(buttonId);
      btn.disabled = isLoading;
      if (isLoading) {
        btn.innerHTML = btn.textContent + '<span class="loader"></span>';
      }
    }

    async function openTelegram() {
      setLoading('openBtn', true);
      try {
        const response = await fetch('/api/open-telegram', {
          method: 'POST'
        });
        const data = await response.json();
        
        if (data.success) {
          showStatus('openStatus', data.message, true);
        } else {
          showStatus('openStatus', data.error, false);
        }
      } catch (error) {
        showStatus('openStatus', 'Error: ' + error.message, false);
      } finally {
        document.getElementById('openBtn').disabled = false;
        document.getElementById('openBtn').textContent = 'Open Telegram';
      }
    }

    async function sendMessage() {
      const groupName = document.getElementById('groupName').value;
      const message = document.getElementById('message').value;

      if (!groupName || !message) {
        showStatus('sendStatus', 'Please fill in all fields', false);
        return;
      }

      setLoading('sendBtn', true);
      try {
        const response = await fetch('/api/send-message', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ groupName, message })
        });
        const data = await response.json();
        
        if (data.success) {
          showStatus('sendStatus', data.message, true);
          document.getElementById('message').value = '';
        } else {
          showStatus('sendStatus', data.error, false);
        }
      } catch (error) {
        showStatus('sendStatus', 'Error: ' + error.message, false);
      } finally {
        document.getElementById('sendBtn').disabled = false;
        document.getElementById('sendBtn').textContent = 'Send Message';
      }
    }

    function addGroup() {
      const groupName = document.getElementById('bulkGroupName').value.trim();
      if (!groupName) return;

      if (!groups.includes(groupName)) {
        groups.push(groupName);
        updateGroupList();
        document.getElementById('bulkGroupName').value = '';
      }
    }

    function removeGroup(groupName) {
      const index = groups.indexOf(groupName);
      if (index > -1) {
        groups.splice(index, 1);
        updateGroupList();
      }
    }

    function updateGroupList() {
      const listEl = document.getElementById('groupList');
      if (groups.length === 0) {
        listEl.style.display = 'none';
        return;
      }

      listEl.style.display = 'block';
      listEl.innerHTML = groups.map(group => `
        <div class="group-item">
          <span>${group}</span>
          <button class="remove-btn" onclick="removeGroup('${group}')">Remove</button>
        </div>
      `).join('');
    }

    async function sendBulkMessages() {
      const message = document.getElementById('bulkMessage').value;

      if (groups.length === 0 || !message) {
        showStatus('bulkStatus', 'Please add groups and enter a message', false);
        return;
      }

      setLoading('bulkBtn', true);
      try {
        const response = await fetch('/api/send-bulk-messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ groups, message })
        });
        const data = await response.json();
        
        if (data.success) {
          const successCount = data.results.filter(r => r.success).length;
          showStatus('bulkStatus', `Messages sent to ${successCount}/${groups.length} groups`, true);
          document.getElementById('bulkMessage').value = '';
        } else {
          showStatus('bulkStatus', data.error, false);
        }
      } catch (error) {
        showStatus('bulkStatus', 'Error: ' + error.message, false);
      } finally {
        document.getElementById('bulkBtn').disabled = false;
        document.getElementById('bulkBtn').textContent = 'Send to All Groups';
      }
    }

    async function closeBrowser() {
      try {
        const response = await fetch('/api/close-browser', {
          method: 'POST'
        });
        const data = await response.json();
        
        if (data.success) {
          showStatus('closeStatus', data.message, true);
        } else {
          showStatus('closeStatus', data.error, false);
        }
      } catch (error) {
        showStatus('closeStatus', 'Error: ' + error.message, false);
      }
    }
  </script>
</body>
</html>

*/

/* 
CREATE FILE: package.json

{
  "name": "telegram-puppeteer-automation",
  "version": "1.0.0",
  "description": "Telegram message automation using Puppeteer and Express",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "nodemon server.js"
  },
  "keywords": ["telegram", "puppeteer", "automation", "express"],
  "author": "",
  "license": "MIT",
  "dependencies": {
    "express": "^4.18.2",
    "puppeteer": "^21.5.0"
  },
  "devDependencies": {
    "nodemon": "^3.0.1"
  }
}
*/

/* 
CREATE FILE: .gitignore

node_modules/
user_data/
.env
*.log
*/

/* 
CREATE FILE: README.md

# Telegram Message Automation

Automate sending messages to Telegram groups using Puppeteer and Express.js.

## Installation

1. Install dependencies:
```bash
npm install
```

2. Create the public folder:
```bash
mkdir public
```

3. Copy the HTML content from the comment in server.js to `public/index.html`

## Usage

1. Start the server:
```bash
npm start
```

2. Open your browser and go to: `http://localhost:3000`

3. Follow the steps:
   - Click "Open Telegram" and login if needed
   - Send messages to single or multiple groups
   - Close browser when done

## Features

- ✅ Opens Telegram Web with your default browser
- ✅ Persists login session
- ✅ Send messages to individual groups
- ✅ Bulk send to multiple groups
- ✅ Modern web interface
- ✅ Status notifications

## Notes

- The browser will open in non-headless mode so you can see what's happening
- Login credentials are saved in the `user_data` folder
- Telegram Web selectors may change over time and might need updates

## Important

Use this tool responsibly and comply with Telegram's terms of service.
*/
