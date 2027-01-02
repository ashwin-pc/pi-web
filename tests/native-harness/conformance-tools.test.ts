import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver, conformanceHarnesses } from './fixtures/conformanceDriver.js';

for (const harness of conformanceHarnesses) {
  for (const viewport of [
    { name: 'mobile', width: 390, height: 844, touch: true },
    { name: 'tablet', width: 820, height: 1180, touch: true },
    { name: 'desktop', width: 1440, height: 900, touch: false },
  ]) {
  it(`${harness}: shared tool result is an inspectable transcript card, not assistant prose${viewport.name === 'desktop' ? '' : ` (${viewport.name})`}`, async () => {
    const driver = await controlledDriver(harness, true);
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport, hasTouch: viewport.touch, isMobile: viewport.touch, extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      // Expand/collapse is the supported compact-density interaction; comfortable
      // density intentionally keeps details open and hides its toggle.
      await page.goto(driver.url);
      await expect(page.locator('#connectionStatus')).toBeHidden();
      await page.locator('#sessionButton').click();
      await page.locator('#sessionDrawerSettingsButton').click();
      await page.locator('#settingsNavAppearance').click();
      await page.locator('#settingDensitySelect').selectOption('compact');
      await page.locator('#settingsCloseButton').click();
      await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
      await page.locator('#prompt').fill('inspect shared tool');
      await page.locator('#primaryButton').click();
      await driver.stream();
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
      const card = page.locator('.toolCard').filter({ hasNot: page.locator('.toolCard--thinking') }).first();
      await expect(card).toBeVisible();
      await card.locator('.toolCardHeader').click();
      const output = driver.toolOutput ?? 'Shared tool output';
      await expect(card).toContainText(output);
      const body = card.locator('.toolCardBody').filter({ hasText: output }).first();
      await expect(body).toBeVisible();
      await expect(page.locator('#messages .message.assistant')).not.toContainText(output);
      await card.locator('.toolCardExpandToggle').click();
      await expect(body).toBeHidden();
      await card.locator('.toolCardExpandToggle').click();
      await expect(body).toBeVisible();
      await expect(body).toContainText(output);
      const bounds = await body.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.width).toBeGreaterThan(40);
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
      await page.locator('#stopButton').click();
      await driver.stopped();
      await expect(page.locator('#stopButton')).toBeHidden();
      await expect(page.locator('#prompt')).toBeEditable();
      await page.locator('#prompt').fill('Unsent tool follow-up');
      await expect(page.locator('#primaryButton')).toBeEnabled();
      await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
      await expect(page.locator('#messages')).not.toContainText(/response incomplete|provider fail(?:ure|ed)|assistant error/i);
      await page.reload();
      await expect(page.locator('#connectionStatus')).toBeHidden();
      await expect(page.locator('#prompt')).toHaveValue('Unsent tool follow-up');
      await expect(card).toBeVisible();
      await card.locator('.toolCardHeader').click();
      await expect(body).toBeVisible();
      await expect(body).toContainText(output);
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
      await expect(page.locator('#stopButton')).toBeHidden();
      await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally { await browser.close(); await driver.close(); }
  }, 60_000);
  }
}
