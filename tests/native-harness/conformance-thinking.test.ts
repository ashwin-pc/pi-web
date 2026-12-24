import { it } from 'vitest';
import { chromium, expect } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';

for (const harness of ['codex', 'antigravity'] as const) {
 for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
  it(`${harness}: change thinking before and after sending at ${viewport.width}px`, async () => {
   const driver = await controlledDriver(harness, false, true);
   const browser = await chromium.launch();
   try {
    const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block', extraHTTPHeaders: driver.headers });
    // Deliver the real pending-selection notification after the HTTP mutation
    // has settled: native notifications and catalog responses have no ordering
    // guarantee. Reasoning must still target the selected next-turn model.
    if (harness === 'codex') await page.addInitScript((selectedKey: string) => {
      const NativeWebSocket = window.WebSocket;
      let held = false;
      let releasing = false;
      window.WebSocket = class extends NativeWebSocket {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args);
          this.addEventListener('message', event => {
            const data = JSON.parse(String(event.data));
            if (!held && !releasing && data.type === 'state_changed' && data.pendingModel
              && `${data.pendingModel.provider}/${data.pendingModel.id}` === selectedKey) {
              held = true;
              event.stopImmediatePropagation();
              (window as Window & { releaseSelection?: () => void }).releaseSelection = () => {
                releasing = true;
                this.dispatchEvent(new MessageEvent('message', { data: event.data }));
                releasing = false;
              };
              document.documentElement.dataset.selectionHeld = 'true';
            }
          });
        }
      };
    }, driver.modelSelection!.key);
    const button = page.locator('#modelSettingsButton');
    const thinking = page.locator('#thinkingSelect');
    const indicator = page.locator('#modelSettingsThinking');
    const label = page.locator('#modelSettingsLabel');
    const choice = page.locator(`.modelPickerChoice[data-model-key="${driver.modelSelection!.key}"]`);
    const changed = () => page.waitForResponse(r => new URL(r.url()).pathname === '/api/model' && r.request().method() === 'POST');
    const open = async () => {
      await expect(label).toBeInViewport();
      await expect(label).toHaveText(/\S/);
      await button.tap();
      await expect(choice).toBeVisible();
    };
    const changeLevel = async () => {
      await expect(thinking).toBeInViewport();
      await expect(thinking).toBeEnabled();
      const previous = await thinking.inputValue();
      const levels = await thinking.evaluate((select: HTMLSelectElement) => Array.from(select.options, option => option.value));
      const next = levels.find(level => level && level !== previous);
      expect(next).toBeTruthy();
      expect(next).not.toBe(previous);
      const receipt = changed();
      await thinking.selectOption(next!);
      expect((await receipt).status()).toBe(200);
      await expect(thinking).toBeEnabled();
      await expect(thinking).toHaveValue(next!);
      await expect(indicator).toBeInViewport();
      await expect(indicator).toHaveAttribute('data-thinking-level', next!);
      await button.tap();
      return next!;
    };
    await page.goto(driver.url);
    await expect(page.locator('#connectionStatus')).toBeHidden();
    await open();
    const selected = changed();
    await choice.tap();
    expect((await selected).status()).toBe(200);
    await expect(thinking).toBeEnabled();
    if (harness === 'codex') {
      await expect(page.locator('html')).toHaveAttribute('data-selection-held', 'true');
      const selectionAfterNotification = await page.evaluate(() => {
        (window as Window & { releaseSelection?: () => void }).releaseSelection!();
        return (document.querySelector('#modelSelect') as HTMLSelectElement).value;
      });
      // Assert synchronously with delivery: another catalog fetch may eventually
      // repair a clobbered control, but a reasoning change in that gap is lost.
      expect(selectionAfterNotification).toBe(driver.modelSelection!.key);
    }
    await open();
    const first = await changeLevel();
    await page.reload();
    await open();
    await expect(thinking).toHaveValue(first);
    await button.tap();
    await driver.modelSelection!.beforeSend();
    await page.locator('#prompt').fill('Check the retained reasoning choice');
    await page.locator('#primaryButton').tap();
    await driver.stream();
    await driver.modelSelection!.afterSend(undefined, first);
    await expect(page.locator('#messages')).toContainText('Shared live prefix');
    await page.locator('#stopButton').tap(); await driver.stopped();
    await expect(page.locator('#stopButton')).toBeHidden();
    await open();
    await expect(thinking).toHaveValue(first);
    const second = await changeLevel();
    await page.locator('#prompt').fill('Check the new reasoning choice');
    await page.locator('#primaryButton').tap(); await driver.followup();
    await driver.modelSelection!.afterSend(undefined, second);
    await expect(page.locator('#messages')).toContainText('Shared followup complete');
    await page.reload(); await open();
    await expect(thinking).toHaveValue(second);
   } finally { await browser.close(); await driver.close(); }
  }, 60_000);
 }
}
