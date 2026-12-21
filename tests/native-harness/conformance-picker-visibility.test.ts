import { it } from 'vitest';
import { chromium, expect, type Page } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';

const sizes = [{ name: 'phone', width: 390, height: 844 }, { name: 'Fold', width: 344, height: 882 }];

// Check the rendered in-page control, not the hidden select, an accessible
// name alone, or a forced click (all can pass for an invisible mobile pill).
async function picker(page: Page, stage: string) {
  const button = page.locator('#modelSettingsButton');
  console.info(stage, await button.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { text: element.textContent, disabled: (element as HTMLButtonElement).disabled,
      width: rect.width, height: rect.height, display: style.display, visibility: style.visibility,
      hit: hit?.outerHTML.slice(0, 180), compact: element.closest('.composer')?.className };
  }));
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  const name = button.locator('.modelSettingsModelName');
  await expect(name).toBeVisible();
  await expect(name).toHaveText(/\S/);
  await expect.poll(() => button.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.width >= 32 && rect.height >= 32 && rect.left >= 0 && rect.right <= innerWidth
      && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
  await button.tap();
  await expect(page.locator('#modelSettingsPopover')).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

for (const size of sizes) for (const harness of ['pi', 'antigravity'] as const) {
  it(`${harness}: visible tappable picker and readable selection across draft/live/return on ${size.name}`, async () => {
    const driver = await controlledDriver(harness, false, true);
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: size, hasTouch: true, isMobile: true,
        extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
      await page.goto(driver.url);
      await expect(page.locator('#connectionStatus')).toBeHidden();
      // AG has no observed model yet: opening must work before catalog fetch or
      // selection has supplied a model label. Do not prime /api/models here.
      await picker(page, `${harness}/${size.name}/initial`);
      const choice = page.locator(`.modelPickerChoice[data-model-key="${driver.modelSelection!.key}"]`);
      await expect(choice).toBeVisible();
      const chosenText = (await choice.locator('strong').textContent())!.trim();
      await choice.tap();
      await expect(page.locator('#modelSettingsButton .modelSettingsModelName')).toContainText(chosenText);
      await page.locator('#prompt').tap();
      await picker(page, `${harness}/${size.name}/focused`);
      await page.keyboard.press('Escape');
      await page.locator('#prompt').fill('shared picker visibility');
      await page.locator('#primaryButton').tap();
      await driver.stream();
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
      await picker(page, `${harness}/${size.name}/live`);
      await page.keyboard.press('Escape');
      await page.locator('#stopButton').tap(); await driver.stopped();
      await expect(page.locator('#stopButton')).toBeHidden();
      await page.goto(driver.backgroundUrl);
      await expect(page.locator('#connectionStatus')).toBeHidden();
      await picker(page, `${harness}/${size.name}/switch-pi`);
      await page.goto(driver.url);
      await expect(page.locator('#connectionStatus')).toBeHidden();
      await picker(page, `${harness}/${size.name}/return`);
      await page.reload();
      await expect(page.locator('#connectionStatus')).toBeHidden();
      await picker(page, `${harness}/${size.name}/reload`);
      await expect(page.locator('#modelSettingsButton .modelSettingsModelName')).toContainText(chosenText);
    } finally { await browser.close(); await driver.close(); }
  }, 60_000);
}

for (const size of sizes) for (const live of [false, true]) it(`antigravity: no-catalog ${live ? 'live' : 'empty'} session keeps a readable disabled model control on ${size.name}`, async () => {
  const driver = await controlledDriver('antigravity', false, 'unavailable');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: size, hasTouch: true, isMobile: true,
      extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
    await page.goto(driver.url); await expect(page.locator('#connectionStatus')).toBeHidden();
    if (live) {
      await page.locator('#prompt').fill('shared no catalog visibility'); await page.locator('#primaryButton').tap();
      await driver.stream();
      await expect(page.locator('#messages')).toContainText('Shared live prefix');
    }
    const button = page.locator('#modelSettingsButton');
    await expect(button).toBeVisible();
    await expect(button).toBeDisabled();
    // No catalog is not permission to offer phantom choices. The disabled
    // control must nevertheless explain itself rather than collapse to 18px.
    for (const focused of [false, true]) {
      if (focused) await page.locator('#prompt').tap();
      await expect(button.locator('.modelSettingsModelName')).toBeInViewport();
      await expect(button).toHaveAccessibleName(/no models|unavailable/i);
      expect((await button.boundingBox())!.width).toBeGreaterThan(44);
    }
  } finally { await browser.close(); await driver.close(); }
}, 60_000);
