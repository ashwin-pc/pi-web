import { it, expect } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';

// One ordinary first-message model-choice contract. Native protocol assertions
// stay in drivers; AG's pre-prompt ACK and Codex's turn override are not conflated.
for (const harness of ['pi', 'codex', 'antigravity'] as const) {
 it(`${harness}: choose an advertised model in the regular picker before any message`, async () => {
  const driver = await controlledDriver(harness, false, true), browser = await chromium.launch({ headless: true });
  try {
   const page = await browser.newPage({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
   await page.goto(driver.url); await browserExpect(page.locator('#connectionStatus')).toBeHidden();
   await browserExpect(page.locator('#messages .message.user')).toHaveCount(0);
   await browserExpect(page.locator('#modelSettingsButton')).toBeEnabled();
   await page.locator('#modelSettingsButton').click();
   const choice = page.locator(`.modelPickerChoice[data-model-key="${driver.modelSelection!.key}"]`);
   await browserExpect(choice).toBeVisible();
   // Selecting the already-current sole Pi fixture model is intentionally a
   // no-op. Changed selections must still produce a real successful receipt.
   const changed = await choice.getAttribute('aria-pressed') !== 'true';
   const selected = changed ? page.waitForResponse(response => new URL(response.url()).pathname === '/api/model' && response.request().method() === 'POST') : undefined;
   await choice.click(); if (selected) expect((await selected).status()).toBe(200);
   await browserExpect(page.locator('#modelSettingsButton')).toBeEnabled();
   await browserExpect(page.locator('#messages .message.user')).toHaveCount(0);
   await driver.modelSelection!.beforeSend();
   await page.locator('#prompt').fill('shared first-message model choice'); await page.locator('#primaryButton').click();
   await driver.stream(); await driver.modelSelection!.afterSend();
   await browserExpect(page.locator('#messages')).toContainText('Shared live prefix');
   await page.locator('#stopButton').click(); await driver.stopped();
   await browserExpect(page.locator('#stopButton')).toBeHidden();
   await browserExpect(page.locator('#messages .message.user')).toHaveCount(1);
  } finally { await browser.close(); await driver.close(); }
 }, 30_000);
}
