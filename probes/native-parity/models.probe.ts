import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver } from '../../tests/native-harness/fixtures/conformanceDriver.js';

// Opt-in browser contracts; controlled peers only, never provider inference.
for (const harness of ['pi', 'codex', 'antigravity'] as const) {
 for (const outcome of ['models', 'model-change', 'model-repair'] as const) {
  it(`${harness}: ${outcome}`, async () => {
   const driver = await controlledDriver(harness, false, true);
   const browser = await chromium.launch({ headless: true });
   try {
    const context = await browser.newContext({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(driver.url);
    await expect(page.locator('#connectionStatus')).toBeHidden();
    const button = page.locator('#modelSettingsButton');
    const choose = async (key: string) => {
     await button.click();
     const choice = page.locator(`.modelPickerChoice[data-model-key="${key}"]`);
     await expect(choice).toBeVisible();
     await expect(choice).not.toHaveAttribute('aria-pressed', 'true');
     const label = await choice.locator('strong').innerText();
     const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/model' && r.request().method() === 'POST');
     await choice.click();
     expect((await response).status()).toBe(200);
     await expect(button).toContainText(label);
    };
    const key = harness === 'pi' ? 'pi-web-scripted-baseline/finite-v2' : driver.modelSelection!.key;
    await page.locator('#prompt').fill('Retained model probe draft');
    if (outcome === 'model-repair') {
     // A stale browser catalog is injected at the network boundary, not advertised
     // as provider-supported. The real mutation must reject it without fallback.
     await page.route('**/api/model', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const body = route.request().postDataJSON();
      await route.continue({ postData: JSON.stringify({ ...body, id: 'stale-unavailable-model' }) });
     });
     await button.click();
     await expect(page.locator(`.modelPickerChoice[data-model-key="${key}"]`)).toBeVisible();
     const rejected = page.waitForResponse(r => new URL(r.url()).pathname === '/api/model' && r.request().method() === 'POST');
     await page.locator(`.modelPickerChoice[data-model-key="${key}"]`).click();
     expect((await rejected).status()).toBeGreaterThanOrEqual(400);
     const feedback = page.locator('#messages .message.system.error').last();
     await expect(feedback).toBeInViewport();
     await expect(feedback).toContainText(/model/i);
     await expect(feedback).not.toContainText(/"(?:ok|error)"\s*:/);
     await expect(page.locator('#prompt')).toHaveValue('Retained model probe draft');
     await expect(page.locator('#messages .message.user')).toHaveCount(0);
     await driver.modelSelection!.beforeSend();
     await page.unroute('**/api/model');
     await expect(button).toBeEnabled();
     // Refresh a stale catalog through an ordinary reload; the unsent draft
     // must survive this recovery too.
     await page.reload();
     await expect(page.locator('#prompt')).toHaveValue('Retained model probe draft');
    }
    await choose(key);
    await driver.modelSelection!.beforeSend();
    await page.reload();
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.locator(`.modelPickerChoice[data-model-key="${key}"]`)).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    const firstPrompt = outcome === 'model-repair' ? 'Retained model probe draft' : 'First chosen model turn';
    if (outcome === 'model-repair') await expect(page.locator('#prompt')).toHaveValue(firstPrompt);
    else await page.locator('#prompt').fill(firstPrompt);
    await page.locator('#primaryButton').click();
    await driver.stream();
    await driver.modelSelection!.afterSend(key);
    await expect(page.locator('#messages')).toContainText('Shared live prefix');
    await expect(page.locator('#messages .message.user')).toHaveCount(1);
    await expect(page.locator('#messages .message.user')).toContainText(firstPrompt);
    await page.locator('#stopButton').click(); await driver.stopped();
    await expect(page.locator('#stopButton')).toBeHidden();
    let finalKey = key;
    if (outcome === 'model-change') {
     await button.click();
     const alternate = page.locator('.modelPickerChoice[aria-pressed="false"]').first();
     const next = await alternate.getAttribute('data-model-key');
     expect(next).toBeTruthy();
     await button.click();
     await choose(next!);
     finalKey = next!;
     await page.locator('#prompt').fill('Mid-chat chosen model turn');
     await page.locator('#primaryButton').click();
     await driver.followup();
     await driver.modelSelection!.afterSend(next!);
     await expect(page.locator('#messages')).toContainText('Shared followup complete');
    }
    const finalLabel = await page.locator('#modelSettingsLabel').innerText();
    await page.goto(driver.backgroundUrl);
    await expect(page.locator('#connectionStatus')).toBeHidden();
    await expect(page.locator('#messages')).not.toContainText(firstPrompt);
    // Pi's second choice returns to its default; inspect the independent
    // session's authoritative selected key, not label inequality in that case.
    if (harness === 'pi') {
     await button.click();
     await expect(page.locator('.modelPickerChoice[data-model-key="pi-web-scripted-baseline/finite-v1"]')).toHaveAttribute('aria-pressed', 'true');
     await button.click();
    } else await expect(page.locator('#modelSettingsLabel')).not.toHaveText(finalLabel);
    await page.goto(driver.url); await page.reload();
    await expect(page.locator('#messages')).toContainText(firstPrompt);
    await expect(page.locator('#modelSettingsLabel')).toHaveText(finalLabel);
    await button.click();
    await expect(page.locator(`.modelPickerChoice[data-model-key="${finalKey}"]`)).toHaveAttribute('aria-pressed', 'true');
   } finally { await browser.close(); await driver.close(); }
  }, 60_000);
 }
}
