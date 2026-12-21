import { mkdir } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';

import { longReviewCommand, physicalTarget } from './fixtures/approvalGeometry.js';

for (const harness of ['codex', 'antigravity'] as const) for (const viewport of [{ name: 'desktop', width: 1280, height: 900, touch: false }, { name: 'phone', width: 390, height: 844, touch: true }, { name: 'tablet', width: 768, height: 1024, touch: true }]) for (const decision of ['decline', 'decline-editing', 'stop-pending'] as const) {
  test(`${harness}: long approval ${decision} is physically reachable on ${viewport.name} through reconnect`, async () => {
    const driver = await controlledDriver(harness), browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, isMobile: viewport.name === 'phone', hasTouch: viewport.touch, extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
      let page = await context.newPage(); await page.goto(driver.url);
      await page.locator('#prompt').fill('Inspect this git history with approval.');
      await page.locator('#primaryButton').click(); await driver.stream();
      await browserExpect(page.locator('#messages')).toContainText('Shared live prefix');
      await page.locator('#messages').click({ position: { x: 5, y: 5 } });
      await browserExpect(page.locator('#promptForm')).toHaveClass(/compactInactive/);
      await driver.approval!.request(longReviewCommand);
      const panel = () => page.locator('#harnessInteractions');
      await browserExpect(panel().locator('[data-interaction-id]')).toHaveCount(1);
      const evidence = process.env.PI_WEB_APPROVAL_EVIDENCE;
      if (evidence && decision === 'decline') {
        await mkdir(process.env.PI_WEB_APPROVAL_EVIDENCE_DIR ?? '.pi/web/artifacts/native-harness/mobile-approvals', { recursive: true });
        await page.screenshot({ path: `${process.env.PI_WEB_APPROVAL_EVIDENCE_DIR ?? '.pi/web/artifacts/native-harness/mobile-approvals'}/${harness}-${viewport.name}-${evidence}.png` });
      }
      const original = await panel().locator('[data-interaction-id]').getAttribute('data-interaction-id');
      if (decision === 'decline-editing') await page.locator('#prompt').fill('Keep this unsent follow-up');
      // Closing the final viewer must neither cancel nor reissue this permission.
      await page.close(); page = await context.newPage(); await page.goto(driver.url);
      await browserExpect(panel().locator(`[data-interaction-id="${original}"]`)).toBeVisible();
      if (decision === 'decline-editing') {
        await browserExpect(page.locator('#prompt')).toHaveValue('Keep this unsent follow-up');
        await page.locator('#prompt').fill('Keep this unsent follow-up');
        if (viewport.name === 'phone') {
          await page.setViewportSize({ width: 390, height: 560 }); // reduced visual space while editing
          await browserExpect(page.locator('.app')).toHaveCSS('height', '560px');
        }
      }
      const decline = await physicalTarget(page, panel().getByRole('button', { name: 'Decline action', exact: true }));
      const stop = await physicalTarget(page, page.locator('#stopButton'), 38); // existing compact Stop size
      expect(await panel().evaluate(element => element.closest('form'))).toBeNull();
      const panelBounds = await panel().boundingBox(), runtimeBounds = await page.locator('#runtimeStatus').boundingBox();
      expect(panelBounds!.y + panelBounds!.height).toBeLessThanOrEqual(runtimeBounds!.y);
      const text = await panel().locator('pre').textContent();
      expect(text!.split(JSON.stringify(longReviewCommand))).toHaveLength(2); // complete command once, not body + command + JSON scope
      const raw = JSON.parse(text!); expect(raw.command ?? raw.rawInput?.command).toBe(longReviewCommand);
      const bounded = await panel().locator('pre').evaluate(e => ({ horizontal: e.scrollWidth - e.clientWidth, vertical: e.scrollHeight - e.clientHeight }));
      expect(bounded.horizontal).toBeLessThanOrEqual(1); expect(bounded.vertical).toBeGreaterThan(0);
      expect(await driver.approval!.count()).toBe(0);
      const point = decision !== 'stop-pending' ? decline : stop;
      // No locator.click/tap/scrollIntoView here: prove the first real coordinate tap works.
      if (viewport.touch) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
      expect(await page.evaluate(() => [scrollX, scrollY])).toEqual(point.scroll);
      if (decision !== 'stop-pending') {
        await driver.approval!.received();
        await browserExpect(panel()).toBeHidden();
        const target = await physicalTarget(page, page.locator('#stopButton'), 38);
        if (viewport.touch) await page.touchscreen.tap(target.x, target.y); else await page.mouse.click(target.x, target.y);
      }
      await driver.stopped(); await browserExpect(page.locator('#stopButton')).toBeHidden();
      if (decision !== 'stop-pending') expect(await driver.approval!.count()).toBe(1);
      else await driver.approval!.cancelled();
      if (decision === 'decline-editing') await browserExpect(page.locator('#prompt')).toHaveValue('Keep this unsent follow-up');
    } finally { await browser.close(); await driver.close(); }
  }, 35_000);
}
