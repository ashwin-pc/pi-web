import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';
import { longReviewCommand } from './fixtures/approvalGeometry.js';

// Real SDK bash execution, not a custom tool returning a confirmation string.
// Pending-dialog reconnect and in-page Stop are separate UX probes.
for (const decision of ['decline', 'approve', 'host abort'] as const) {
  const approved = decision === 'approve';
  it.each([{ width: 390, height: 844 }, { width: 768, height: 1024 }])(`pi: ${decision} bash through tool_call and verify execution after reload at $width px`, async ({ width, height }) => {
    const driver = await controlledDriver('pi', false, false, longReviewCommand);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block',
        viewport: { width, height }, isMobile: true, hasTouch: true });
      const approval = driver.approval!;
      await page.goto(driver.url);
      await page.locator('#prompt').fill('Review the workspace marker command');
      await page.locator('#primaryButton').click();
      await driver.stream();
      const dialog = page.waitForEvent('dialog', { timeout: 5000 });
      await approval.request(longReviewCommand);
      const pending = await dialog;
      expect(pending.type()).toBe('confirm');
      expect(pending.message()).toContain(longReviewCommand);
      expect(await approval.count()).toBe(0);
      await approval.assertBashRuns!(0);
      if (decision === 'host abort') {
        // The browser modal blocks page controls. Exercise the authenticated
        // abort API separately, then send a stale approval to prove it is inert.
        await approval.abortFromHost!();
        await pending.accept();
      } else {
        if (approved) await pending.accept(); else await pending.dismiss();
        await approval.received(approved);
        await expect(page.locator('#messages .message.assistant').filter({ hasText: 'Shared followup complete' })).toHaveCount(1);
      }
      await expect(page.locator('#stopButton')).toBeHidden();
      await approval.assertBashRuns!(approved ? 1 : 0);
      await page.reload();
      await page.locator('#prompt').fill('Follow-up after review');
      await page.locator('#primaryButton').click();
      await expect(page.locator('#messages .message.assistant').filter({ hasText: 'Shared followup complete' })).toHaveCount(decision === 'host abort' ? 1 : 2);
      await expect(page.locator('#stopButton')).toBeHidden();
      expect(await approval.count()).toBe(1);
      await approval.assertBashRuns!(approved ? 1 : 0);
    } finally { await browser.close(); await driver.close(); }
  }, 60_000);
}
