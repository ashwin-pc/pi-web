import { mkdir } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';
import { longReviewCommand, physicalTarget } from './fixtures/approvalGeometry.js';

for (const harness of ['codex', 'antigravity'] as const) for (const viewport of [{ name: 'phone', width: 390, height: 844 }, { name: 'tablet', width: 768, height: 1024 }]) for (const approved of [true, false]) {
  test(`${harness}: controlled ${approved ? 'approve once' : 'decline'} and follow-up on ${viewport.name}`, async () => {
    const driver = await controlledDriver(harness), browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport, isMobile: viewport.name === 'phone', hasTouch: true, extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
      const page = await context.newPage(); await page.goto(driver.url);
      await page.locator('#prompt').fill('Review this controlled permission request.');
      await page.locator('#primaryButton').tap(); await driver.stream();
      await driver.approval!.request(longReviewCommand);
      const panel = page.locator('#harnessInteractions');
      await browserExpect(panel.locator('[data-interaction-id]')).toHaveCount(1);
      expect(await driver.approval!.count()).toBe(0);
      const target = await physicalTarget(page, panel.getByRole('button', { name: approved ? 'Allow once' : 'Decline action', exact: true }));
      await page.touchscreen.tap(target.x, target.y);
      await driver.approval!.received(approved);
      await browserExpect(panel).toBeHidden();
      expect(await driver.approval!.count()).toBe(1);
      const evidenceDirectory = process.env.PI_WEB_APPROVAL_EVIDENCE_DIR ?? '.pi/web/artifacts/native-harness/approval-decisions';
      const evidenceName = `${harness}-${viewport.name}-${approved ? 'approve' : 'decline'}`;
      if (process.env.PI_WEB_APPROVAL_EVIDENCE) {
        await mkdir(evidenceDirectory, { recursive: true });
        await page.screenshot({ path: `${evidenceDirectory}/${evidenceName}-decision.png` });
      }
      // Controlled peers only acknowledge permission: no command execution is simulated.
      await driver.complete();
      await browserExpect(page.locator('#stopButton')).toBeHidden();
      await page.locator('#prompt').fill('Continue after the permission decision.');
      await page.locator('#primaryButton').tap(); await driver.followup();
      await browserExpect(page.locator('#messages')).toContainText('Shared followup complete');
      await browserExpect(page.locator('#stopButton')).toBeHidden();
      await browserExpect(panel).toBeHidden();
      // A successful follow-up must not mask a missing tool terminal frame.
      await browserExpect(page.locator('#messages')).not.toContainText(/ended the turn before|Tool failed without returning output/i);
      if (approved) await browserExpect(page.locator('#messages .runtimeErrorCard, #messages .toolCard--error')).toHaveCount(0);
      expect(await driver.approval!.count()).toBe(1);
      if (process.env.PI_WEB_APPROVAL_EVIDENCE) {
        await page.screenshot({ path: `${evidenceDirectory}/${evidenceName}-followup.png` });
      }
    } finally { await browser.close(); await driver.close(); }
  }, 35_000);
}
