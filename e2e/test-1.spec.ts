import { test, expect } from '@playwright/test';

test('test', async ({ page }) => {
  await page.goto('https://web.telegram.org/k/');
  await page.getByRole('link', { name: 'ĹŐŊĔŘ 🤝 joined the group via' }).click();
  await page.locator('#column-center').getByText('642 members').click();
  await page.getByText('last seen 16 minutes agoAbass').click();
  await page.locator('.chat.tabs-tab.can-click-date.active > .chat-input > .chat-input-container > .rows-wrapper-wrapper > .rows-wrapper > .new-message-wrapper > .input-message-container > div').first().click();
  await page.locator('.chat.tabs-tab.can-click-date.active > .chat-input > .chat-input-container > .rows-wrapper-wrapper > .rows-wrapper > .new-message-wrapper > .input-message-container > div').first().click();
  await page.locator('.chat.tabs-tab.can-click-date.active > .chat-input > .chat-input-container > .rows-wrapper-wrapper > .rows-wrapper > .new-message-wrapper > .input-message-container > div').first().fill('hi');
  await page.getByRole('button', { name: '    ' }).nth(1).click();
});