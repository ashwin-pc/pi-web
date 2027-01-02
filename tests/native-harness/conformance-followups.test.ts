import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver, type Harness } from './fixtures/conformanceDriver.js';

// Controlled Pi model and native protocol peers; no real account/provider inference.
for (const harness of ['pi', 'codex', 'antigravity'] as Harness[]) {
  for (const outcome of ['rename persists', 'follow-up queue persists']) {
    it(`${harness}: ${outcome}`, async () => {
      const driver = await controlledDriver(harness);
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
        const page = await context.newPage();
        const open = async () => { await page.goto(driver.url); await expect(page.locator('#connectionStatus')).toBeHidden(); };
        await open();
        await page.locator('#prompt').fill('Start shared parity probe');
        await page.locator('#primaryButton').click();
        await driver.stream();
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        if (outcome === 'rename persists') {
          await page.locator('[title="Rename session"]').click();
          await page.getByRole('textbox', { name: 'Session name', exact: true }).fill('Shared renamed session');
          const saved = page.waitForResponse(response => response.url().endsWith('/api/session/name') && response.request().method() === 'POST');
          await page.getByRole('textbox', { name: 'Session name', exact: true }).press('Enter');
          expect((await saved).status()).toBe(200);
          await expect(page.locator('[title="Rename session"]')).toHaveText('Shared renamed session');
        } else {
          await page.locator('#prompt').click();
          await expect(page.locator('#queueToggle')).toBeVisible();
          if (await page.locator('#queueToggle').getAttribute('aria-pressed') === 'true') await page.locator('#queueToggle').click();
          await page.locator('#prompt').fill('Shared queued follow-up');
          await expect(page.locator('#primaryButton')).toBeEnabled();
          await page.locator('#primaryButton').click();
          await expect(page.locator('#pendingMessages .pendingMessage.followUp')).toContainText('Shared queued follow-up');
          await expect(page.locator('#prompt')).toHaveValue('');
        }
        await page.goto(driver.backgroundUrl);
        await open();
        await page.reload();
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        if (outcome === 'rename persists') await expect(page.locator('[title="Rename session"]')).toHaveText('Shared renamed session');
        else await expect(page.locator('#pendingMessages .pendingMessage.followUp')).toContainText('Shared queued follow-up');
        if (outcome === 'rename persists') {
          await expect(page.locator('[title="Rename session"]')).toBeInViewport();
          await page.locator('#stopButton').click();
          await driver.stopped();
          await expect(page.locator('#stopButton')).toBeHidden();
          await expect(page.locator('[title="Rename session"]')).toHaveText('Shared renamed session');
        } else {
          const pending = page.locator('#pendingMessages .pendingMessage.followUp');
          await expect(pending).toBeInViewport();
          await expect(page.locator('#messages .message.user')).toHaveCount(1);
          await driver.complete();
          await driver.followup();
          await expect(page.locator('#messages .message.assistant').filter({ hasText: 'Shared followup complete' })).toBeVisible();
          await expect(page.locator('#stopButton')).toBeHidden();
          await expect(pending).toHaveCount(0);
          await page.reload();
          await expect(page.locator('#messages .message.user > .body')).toHaveText(['Start shared parity probe', 'Shared queued follow-up']);
          await expect(page.locator('#messages')).toContainText('Shared followup complete');
        }
        await expect(page.locator('#messages .runtimeErrorCard')).toHaveCount(0);
      } finally { await browser.close(); await driver.close(); }
    }, 60_000);
  }
}
