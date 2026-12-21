import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver, conformanceHarnesses } from './fixtures/conformanceDriver.js';

// Product/UI oracles live here, never in a harness-specific driver. Drivers only
// translate controlled model/peer input and receipts; all navigation uses the app.
for (const harness of conformanceHarnesses) {
 for (const recovery of [false, true]) {
  it(`${harness}: shared normal-app ${recovery ? 'background, reconnect, pending review' : 'send, live stream'} and Stop`, async () => {
    const driver = await controlledDriver(harness);
    expect(Object.keys(driver.headers).map(key => key.toLowerCase())).not.toContain('x-pi-web-client-id'); // The UI, not machine API fixtures, owns optimistic echo identity.
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
      let page = await context.newPage();
      const open = async () => { await page.goto(driver.url); await expect(page.locator('#connectionStatus')).toBeHidden(); };
      await open();
      // Honest affordances are a separate assertion, never proof that the
      // underlying attachment/queue user flow is supported.
      const capabilities = await driver.capabilities();
      if (capabilities.attachments === false) await expect(page.locator('#attachButton')).toBeHidden();
      if (capabilities.queue === false) await expect(page.locator('#queueToggle')).toBeHidden();
      await page.locator('#prompt').fill('shared conformance input');
      await page.locator('#primaryButton').click();
      await driver.stream();
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
      await expect(page.locator('#stopButton')).toBeVisible();
      if (recovery) {
      // Navigate to a different, real session while the original remains active.
      await page.goto(driver.backgroundUrl);
      await expect(page.locator('#messages')).not.toContainText('Shared live prefix');
      await open();
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
      // Native review must remain pending without any browser owner. Pi SDK
      // does not use the native approval protocol; it is not marked a pass.
      let pendingId: string | null = null;
      if (driver.approval) {
        await driver.approval.request();
        await expect(page.getByRole('button', { name: 'Decline action', exact: true })).toBeVisible();
        pendingId = await page.locator('#harnessInteractions [data-interaction-id]').getAttribute('data-interaction-id');
        expect(pendingId).toBeTruthy();
      }
      // Close the LAST browser socket, then recover from server-owned state.
      await page.close();
      page = await context.newPage();
      await open();
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
      await expect(page.locator('#stopButton')).toBeVisible();
      if (driver.approval) {
        await expect(page.locator('#harnessInteractions [data-interaction-id]')).toHaveAttribute('data-interaction-id', pendingId!);
        expect(await driver.approval.count()).toBe(0);
        const decision = page.waitForResponse(response => response.url().includes('/api/interactions/respond'), { timeout: 5000 });
        await page.getByRole('button', { name: 'Decline action', exact: true }).click();
        const response = await decision;
        // Native receipt below is the outcome oracle; do not wait on browser
        // response-body collection, which can stall during live WS streaming.
        expect(response.status()).toBe(200);
        await driver.approval.received();
        await page.reload();
        await expect(page.getByRole('button', { name: 'Decline action', exact: true })).toHaveCount(0);
        expect(await driver.approval.count()).toBe(1);
      }
      }
      await page.locator('#stopButton').click();
      await driver.stopped();
      await expect(page.locator('#stopButton')).toBeHidden();
      await expect(page.locator('#messages')).toContainText('shared conformance input');
      expect(await page.locator('#messages .message.user').count()).toBe(1);
      const assertStopped = async () => {
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        const partial = page.locator('#messages .message.assistant').filter({ hasText: 'Shared live prefix' });
        await expect(partial).toBeVisible();
        const stopped = page.locator('#messages').getByText('Stopped', { exact: true });
        await expect(stopped).toBeVisible();
        await expect(stopped).toBeInViewport();
        await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
        await expect(page.locator('#messages')).not.toContainText(/response incomplete|provider fail(?:ure|ed)|assistant error/i);
        await expect(page.locator('#prompt')).toBeEditable();
        await expect(page.locator('#stopButton')).toBeHidden();
      };
      await assertStopped();
      await page.reload();
      await expect(page.locator('#connectionStatus')).toBeHidden();
      await assertStopped();
      await page.locator('#prompt').fill('shared followup input');
      await expect(page.locator('#primaryButton')).toBeEnabled();
      await page.locator('#primaryButton').click();
      await driver.followup();
      await expect(page.locator('#messages')).toContainText(driver.followupText ?? 'Shared followup complete');
      await expect(page.locator('#stopButton')).toBeHidden();
      await expect(page.locator('#prompt')).toBeEditable();
      expect(await page.locator('#messages .message.user').count()).toBe(2);
      // A completed follow-up must not acquire a second cancellation marker.
      await expect(page.locator('#messages').getByText('Stopped', { exact: true })).toHaveCount(1);
      await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
    } finally { await browser.close(); await driver.close(); }
  }, 60_000);
 }
}
