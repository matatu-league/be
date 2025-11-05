import { test, chromium } from '@playwright/test';
import fs from 'fs';
import path from 'path';

test('Scrape Telegram chatlist with auto-scroll', async () => {
  test.setTimeout(300000); // Set test timeout to 5 minutes (300000ms)
  const userDataDir = './user-data-dir';
  
  // Load existing users from JSON file
  const outputFile = path.join('./telegram_users.json');
  const absolutePath = path.resolve(outputFile);
  let existingUsers = [];
  let existingPeerIds = new Set();

  console.log(`📍 JSON file location: ${absolutePath}`);
  
  if (fs.existsSync(outputFile)) {
    try {
      const fileContent = fs.readFileSync(outputFile, 'utf-8');
      existingUsers = JSON.parse(fileContent);
      existingPeerIds = new Set(existingUsers.map(u => u.peerId));
      console.log(`📂 Loaded ${existingUsers.length} existing users from file`);
    } catch (err) {
      console.error('⚠️  Error reading existing file:', err.message);
    }
  } else {
    // Create the file with an empty array if it doesn't exist
    fs.writeFileSync(outputFile, JSON.stringify([], null, 2), 'utf-8');
    console.log(`✨ Created new JSON file at: ${absolutePath}`);
  }
  
  // Launch browser with persistent context
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1280, height: 720 },
  });

  const page = context.pages()[0] || await context.newPage();
  
  // Navigate to Telegram
  await page.goto('https://web.telegram.org/k/#-2434763172');
  
  // Wait for and click the info button
  const infoElement = page.locator('.content .bottom .info');
  await infoElement.waitFor({ state: 'visible', timeout: 90000 });
  await infoElement.click();
  console.log('✅ Info button clicked');

  await new Promise(resolve => setTimeout(resolve, 60000));
  
  // Wait for members chatlist to load
  await page.waitForSelector('.search-super-content-members .chatlist', { timeout: 90000 });
  console.log('✅ Members chatlist loaded');

  // await page.pause()
 

  // Array to store user data
  const users = [...existingUsers]; // Start with existing users
  const seenPeerIds = new Set(existingPeerIds); // Track all peer IDs

  // Function to extract data from current view
  async function extractCurrentData() {
    const chatItems = await page.$$('.search-super-content-members .chatlist .chatlist-chat-abitbigger');
    let newItemsFound = 0;
    
    for (const chat of chatItems) {
      try {
        // Get peer ID
        const peerId = await chat.getAttribute('data-peer-id');
        
        // Skip if already processed
        if (seenPeerIds.has(peerId)) continue;
        
        // Get username
        const nameElement = await chat.$('.peer-title');
        const username = nameElement ? await nameElement.textContent() : 'Unknown';
        
        // Get role (owner/admin) if exists
        const roleElement = await chat.$('.row-title-right-secondary .i18n');
        const role = roleElement ? await roleElement.textContent() : 'member';
        
        // Only save non-admin/non-owner users
        if (role.toLowerCase() !== 'owner' && role.toLowerCase() !== 'admin') {
          const newUser = {
            peerId: peerId,
            username: username.trim(),
            role: role.trim()
          };
          
          users.push(newUser);
          
          // Save to file immediately after adding each user
          fs.writeFileSync(outputFile, JSON.stringify(users, null, 2), 'utf-8');
          
          console.log(`📝 Added NEW: ${username} (${peerId}) - ${role}`);
          newItemsFound++;
        } else {
          console.log(`⏭️  Skipped: ${username} (${peerId}) - ${role}`);
        }
        
        seenPeerIds.add(peerId);
      } catch (err) {
        console.error('Error processing chat item:', err.message);
      }
    }
    
    return newItemsFound;
  }

  // Auto-scroll function with lazy loading support
  async function autoScroll() {
    const totalScrollAttempts = 5;
    let consecutiveFailures = 0;

    for (let i = 0; i < totalScrollAttempts; i++) {
      console.log(`\n🔄 Scroll attempt ${i + 1}/${totalScrollAttempts}`);
      
      // Get current item count before scrolling
      const itemsBefore = seenPeerIds.size;
      
      // Scroll the outer sidebar-content container (not the chatlist)
      await page.evaluate(() => {
        const scrollable = document.querySelector('.sidebar-content .scrollable.scrollable-y');
        if (scrollable) {
          scrollable.scrollTop = scrollable.scrollHeight;
        }
      });
      
      // Wait for lazy content to render
      console.log('⏳ Waiting for content to load...');
      await page.waitForTimeout(4000);
      
      // Extract data from current view
      const newItems = await extractCurrentData();
      
      // Check if we found new items
      const itemsAfter = seenPeerIds.size;
      const totalNewItems = itemsAfter - itemsBefore;
      
      if (totalNewItems === 0) {
        consecutiveFailures++;
        console.log(`⚠️  No new items found (Consecutive failures: ${consecutiveFailures})`);
        
        // If we've had consecutive failures, wait longer before next attempt
        if (consecutiveFailures >= 2) {
          console.log('⏳ Extended wait due to consecutive failures...');
          await page.waitForTimeout(3000);
        }
      } else {
        consecutiveFailures = 0; // Reset failure count
        console.log(`✅ Found ${totalNewItems} new items (Total: ${itemsAfter})`);
      }
      
      // If we've completed all scroll attempts
      if (i === totalScrollAttempts - 1) {
        console.log('\n✅ Completed all scroll attempts');
      }
    }
  }

  // Start auto-scrolling and scraping
  await autoScroll();

  // Final extraction to catch any missed items
  console.log('\n🔍 Final check for any missed items...');
  await extractCurrentData();

  // Save to JSON file at project root
  fs.writeFileSync(outputFile, JSON.stringify(users, null, 2), 'utf-8');
  
  console.log(`\n${'='.repeat(50)}`);
  console.log(`✅ Scraping complete!`);
  console.log(`📊 Total users in file: ${users.length}`);
  console.log(`🆕 New users added this run: ${users.length - existingUsers.length}`);
  console.log(`💾 Data saved to: ${absolutePath}`);
  console.log(`${'='.repeat(50)}\n`);

  // Keep browser open for 5 seconds to review
  await page.waitForTimeout(5000);
  
  await context.close();
});