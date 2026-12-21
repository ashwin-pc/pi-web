import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { controlledDriver, conformanceHarnesses } from './fixtures/conformanceDriver.js';

// Same visible contract for the actual Pi SDK/fake model and controlled native
// peers. No provider credentials, protocol-specific UI or live inference.
const evidence = process.env.PI_WEB_FRESH_QA_EVIDENCE;
for (const harness of conformanceHarnesses) {
  for (const viewport of [
    { name: 'mobile', width: 390, height: 844, touch: true },
    { name: 'tablet', width: 820, height: 1180, touch: true },
    { name: 'desktop', width: 1440, height: 900, touch: false },
  ]) {
    it(`${harness}: ${viewport.name} New isolates active turn and returning restores editable draft`, async () => {
      const driver = await controlledDriver(harness, true);
      const browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport, hasTouch: viewport.touch, isMobile: viewport.touch, extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const capture = async (stage: string) => {
        if (!evidence) return;
        await mkdir(evidence, { recursive: true });
        await page.screenshot({ path: `${evidence}/${harness}-${viewport.name}-${stage}.png`, fullPage: true });
      };
      try {
        await page.goto(driver.url);
        await expect(page.locator('#connectionStatus')).toBeHidden();
        await page.locator('#prompt').fill('Navigation acceptance input');
        await page.locator('#primaryButton').click();
        await driver.stream();
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        await expect(page.locator('#messages .message.assistant').filter({ hasText: 'Shared live prefix' }).first()).toBeVisible();
        await expect(page.locator('#stopButton')).toBeVisible();
        await page.locator('#prompt').fill('Keep my unsent follow-up');
        await page.getByRole('button', { name: 'Open session actions', exact: true }).click();
        await page.getByRole('menuitem', { name: 'New session', exact: true }).click();
        await expect(page.locator('#statusTitle')).toHaveText('New session');
        await expect(page.locator('#prompt')).toHaveValue('');
        await expect(page.locator('#messages')).not.toContainText('Shared live prefix');
        await expect(page.locator('#stopButton')).toBeHidden();
        await expect(page.locator('#prompt')).toBeEditable();
        await page.locator('#prompt').fill('Separate new-session draft');
        await capture('new-draft');
        await page.reload();
        await expect(page.locator('#connectionStatus')).toBeHidden();
        await expect(page.locator('#prompt')).toHaveValue('Separate new-session draft');
        await expect(page.locator('#stopButton')).toBeHidden();
        await expect(page.locator('#messages .message.user')).toHaveCount(0);
        await expect(page.locator('#messages .toolCard')).toHaveCount(0);
        await expect(page.locator('#messages')).not.toContainText('Keep my unsent follow-up');
        await expect(page.locator('#prompt')).toBeEditable();
        // Opening a saved session URL is a supported normal navigation route.
        await page.goto(driver.url);
        await expect(page.locator('#connectionStatus')).toBeHidden();
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        await expect(page.locator('#prompt')).toHaveValue('Keep my unsent follow-up');
        await expect(page.locator('#stopButton')).toBeVisible();
        const tool = page.locator('.toolCard').filter({ hasNot: page.locator('.toolCard--thinking') }).first();
        await expect(tool).toBeVisible();
        await tool.locator('.toolCardHeader').click();
        await expect(tool).toContainText(driver.toolOutput ?? 'Shared tool output');
        await expect(tool.locator('.toolCardBody').filter({ hasText: driver.toolOutput ?? 'Shared tool output' }).first()).toBeVisible();
        await expect(page.locator('#messages')).not.toContainText('Separate new-session draft');
        await capture('returned');
        await page.locator('#stopButton').click();
        await driver.stopped();
        await expect(page.locator('#stopButton')).toBeHidden();
        await expect(page.locator('#prompt')).toHaveValue('Keep my unsent follow-up');
        await expect(page.locator('#prompt')).toBeEditable();
        await expect(page.locator('#primaryButton')).toBeEnabled();
        await expect(page.locator('#messages .message.user')).toHaveCount(1);
        await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
        await expect(page.locator('#messages')).not.toContainText(/response incomplete|provider fail(?:ure|ed)|assistant error/i);
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        await page.reload();
        await expect(page.locator('#connectionStatus')).toBeHidden();
        await expect(page.locator('#prompt')).toHaveValue('Keep my unsent follow-up');
        await expect(page.locator('#stopButton')).toBeHidden();
        await expect(page.locator('#messages .message.user')).toHaveCount(1);
        await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
        expect(errors).toEqual([]);
      } catch (error) {
        await capture('failure');
        throw error;
      } finally {
        await browser.close();
        await driver.close();
      }
    }, 60_000);
  }
}
