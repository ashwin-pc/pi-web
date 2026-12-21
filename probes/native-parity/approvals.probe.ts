import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver, type Harness } from '../../tests/native-harness/fixtures/conformanceDriver.js';
import { longReviewCommand, physicalTarget } from '../../tests/native-harness/fixtures/approvalGeometry.js';

// Pi gates real SDK bash with a tool_call hook; peers emit protocol requests.
// Neither declining nor stopping may create the workspace marker.
for (const harness of ['pi', 'codex', 'antigravity'] as Harness[]) {
  for (const outcome of ['approval', 'approval-stop'] as const) {
    it(`${harness}: ${outcome}`, async () => {
      const driver = await controlledDriver(harness, false, false, longReviewCommand);
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext({
          viewport: { width: Number(process.env.PI_WEB_PROBE_WIDTH ?? 390), height: Number(process.env.PI_WEB_PROBE_HEIGHT ?? 844) },
          isMobile: true, hasTouch: true, extraHTTPHeaders: driver.headers, serviceWorkers: 'block',
        });
        let page = await context.newPage();
        // A real Pi extension confirm is a browser modal. Keep it pending to
        // test the requested outcome, rather than silently auto-declining it.
        let observedDialog: import('@playwright/test').Dialog | undefined;
        page.on('dialog', dialog => { observedDialog = dialog; });
        await page.goto(driver.url);
        await expect(page.locator('#connectionStatus')).toBeHidden();
        await page.locator('#prompt').fill('Review the workspace marker command.');
        await page.locator('#primaryButton').click();
        await driver.stream();
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        await page.locator('#messages').click({ position: { x: 5, y: 5 } });
        await driver.approval!.request(longReviewCommand);
        const panel = () => page.locator('#harnessInteractions');
        await expect.poll(async () => Boolean(observedDialog) || await Promise.race([
          panel().locator('[data-interaction-id]').isVisible(),
          new Promise<boolean>(resolve => setTimeout(() => resolve(false), 50)),
        ])).toBe(true);
        await driver.approval!.assertBashRuns?.(0);
        if (observedDialog && outcome === 'approval') {
          // Exercise a real final-viewer close, not the Stop trial. A fresh dialog
          // is only recovery if the original request was not already answered.
          expect(observedDialog.message()).toContain(longReviewCommand);
          expect(await driver.approval!.count()).toBe(0);
          await page.close();
          observedDialog = undefined;
          page = await context.newPage();
          page.on('dialog', dialog => { observedDialog = dialog; });
          await page.goto(driver.url);
          await expect.poll(() => !!observedDialog, {
            message: 'The pending confirmation must return after the last viewer reconnects',
          }).toBe(true);
          expect(await driver.approval!.count()).toBe(0);
        }
        if (observedDialog) {
          // Branch on observed UI, not the harness name: a future inline
          // implementation proceeds through the same DOM flow as every peer.
          const modal = observedDialog;
          const message = modal.message();
          const type = modal.type();
          // A trial action does not dispatch a late Stop after dismissal.
          const stopReachableWhilePending = await page.locator('#stopButton')
            .click({ trial: true, timeout: 300 }).then(() => true, () => false);
          await modal.dismiss();
          await driver.approval!.received();
          await expect(page.locator('#stopButton')).toBeHidden();
          await page.locator('#prompt').fill('Shared recovery follow-up');
          await page.locator('#primaryButton').click();
          await expect(page.locator('#prompt')).toHaveValue('');
          await expect(page.locator('#messages')).toContainText('Shared recovery follow-up');
          await expect(page.locator('#stopButton')).toBeHidden();
          await driver.approval!.assertBashRuns?.(0);
          expect(message).toContain(longReviewCommand);
          expect(type).toBe('confirm');
          expect(stopReachableWhilePending, 'pending review must not block in-page Stop; modal dismissed and composer recovery verified').toBe(true);
          // If a browser supports nonblocking confirm, still require the
          // measurable, replayable approval controls used by the shared flow.
        }
        await expect(panel().locator('[data-interaction-id]')).toHaveCount(1);
        const original = await panel().locator('[data-interaction-id]').getAttribute('data-interaction-id');
        expect(await driver.approval!.count()).toBe(0);
        // Closing the final viewer must preserve the same pending request.
        await page.close(); page = await context.newPage(); await page.goto(driver.url);
        await expect(panel().locator(`[data-interaction-id="${original}"]`)).toBeVisible();
        const text = await panel().locator('pre').textContent();
        expect(text!.split(JSON.stringify(longReviewCommand))).toHaveLength(2);
        const raw = JSON.parse(text!);
        expect(raw.command ?? raw.rawInput?.command).toBe(longReviewCommand);
        const overflow = await panel().locator('pre').evaluate(e => ({ x: e.scrollWidth - e.clientWidth, y: e.scrollHeight - e.clientHeight }));
        expect(overflow.x).toBeLessThanOrEqual(1); expect(overflow.y).toBeGreaterThan(0);
        expect(await panel().evaluate(e => e.closest('form'))).toBeNull();
        const decline = await physicalTarget(page, panel().getByRole('button', { name: 'Decline action', exact: true }));
        const stop = await physicalTarget(page, page.locator('#stopButton'), 38);
        const target = outcome === 'approval' ? decline : stop;
        await page.touchscreen.tap(target.x, target.y);
        expect(await page.evaluate(() => [scrollX, scrollY])).toEqual(target.scroll);
        if (outcome === 'approval') {
          await driver.approval!.received();
          await expect(panel()).toBeHidden();
          expect(await driver.approval!.count()).toBe(1);
          const finish = await physicalTarget(page, page.locator('#stopButton'), 38);
          await page.touchscreen.tap(finish.x, finish.y);
        }
        await driver.stopped();
        if (outcome === 'approval-stop') await driver.approval!.cancelled();
        await expect(panel()).toBeHidden();
        await expect(page.locator('#stopButton')).toBeHidden();
        // Prove recovery by submitting a real second turn, not just enabled UI.
        await page.locator('#prompt').fill('Shared recovery follow-up');
        await expect(page.locator('#primaryButton')).toBeEnabled();
        await page.locator('#primaryButton').click();
        await driver.followup();
        await expect(page.locator('#messages')).toContainText('Shared followup complete');
        await expect(page.locator('#stopButton')).toBeHidden();
        await expect(page.locator('#prompt')).toBeEditable();
        await driver.approval!.assertBashRuns?.(0);
        if (outcome === 'approval') expect(await driver.approval!.count()).toBe(1);
      } finally { await browser.close(); await driver.close(); }
    }, 60_000);
  }
}
