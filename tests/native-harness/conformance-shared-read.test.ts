import { it } from 'vitest';
import { chromium, expect, type Page } from '@playwright/test';
import { controlledDriver, waitForStoppedTranscript } from './fixtures/conformanceDriver.js';

// Controlled renderer contract only: Pi executes the SDK read tool; the Codex
// dynamicToolCall and ACP tool title are injected peer frames, not evidence that
// either native agent offers a read tool. No commandExecution/cat relabeling.
for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
  it(`controlled shared read: identical Pi/Codex/ACP structure and reload ${viewport.width}x${viewport.height}`, async () => {
    const browser = await chromium.launch();
    let baseline: Awaited<ReturnType<typeof inspect>> | undefined;
    try {
      for (const harness of ['pi', 'codex', 'antigravity'] as const) {
        const driver = await controlledDriver(harness, 'shared-read');
        const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, reducedMotion: 'reduce', extraHTTPHeaders: driver.headers, serviceWorkers: 'block' });
        try {
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(driver.url);
          await expect(page.locator('#connectionStatus')).toBeHidden();
          await page.locator('#sessionButton').click();
          await page.locator('#sessionDrawerSettingsButton').click();
          await page.locator('#settingsNavAppearance').click();
          await page.locator('#settingDensitySelect').selectOption('compact');
          await page.locator('#settingsCloseButton').click();
          await page.locator('#prompt').fill('Controlled shared read renderer contract');
          await page.locator('#primaryButton').click();
          await driver.stream();
          await expect(page.locator('#messages')).toContainText('Shared live prefix');
          await page.locator('#stopButton').click();
          await driver.stopped();
          await expect(page.locator('#stopButton')).toBeHidden();
          const rendered = await inspect(page, viewport.width);
          if (baseline === undefined) baseline = rendered;
          else expect(rendered, `${harness} must match Pi, not a provider-specific alternative`).toEqual(baseline);
          await page.reload();
          await expect(page.locator('#connectionStatus')).toBeHidden();
          expect(await inspect(page, viewport.width), `${harness} reload must preserve the same contract`).toEqual(baseline);
          expect(errors).toEqual([]);
        } finally { await context.close(); await driver.close(); }
      }
    } finally { await browser.close(); }
  }, 180_000);
}

async function inspect(page: Page, width: number) {
  await waitForStoppedTranscript(page);
  const cards = page.locator('#messages .toolCard').filter({ hasNot: page.locator('.toolCard--thinking') });
  await expect(cards).toHaveCount(1);
  const card = cards.first();
  const header = card.locator('.toolCardHeader');
  const body = card.locator('.toolCardBody');
  await expect(card.locator('.toolCardName')).toHaveText('read');
  expect((await header.innerText()).split('shared-tool.txt').length - 1).toBe(1);
  await expect(body).toBeHidden();
  const snapshot = () => card.evaluate(element => {
    // Compare the full DOM tree/text and presentation attributes, not three
    // separate permissive assertions. Non-presentational data IDs/timestamps
    // are not part of this rendered content contract.
    const clone = element.cloneNode(true) as HTMLElement;
    const tree = (node: Node): unknown => node.nodeType === Node.TEXT_NODE
      ? node.textContent
      : { tag: (node as Element).tagName,
        attrs: [...(node as Element).attributes].filter(attr => ['class', 'title', 'aria-label', 'aria-expanded', 'role', 'open', 'hidden'].includes(attr.name)).map(attr => [attr.name, attr.value]),
        children: [...node.childNodes].map(tree) };
    return tree(clone);
  });
  const collapsed = await snapshot();
  await header.click();
  await expect(body).toBeVisible();
  await expect(body).toHaveText('Shared tool output');
  await expect(card.locator('.toolCardArgKey')).toHaveText('path');
  await expect(card.locator('.toolCardArgValue')).toHaveText('shared-tool.txt');
  const expanded = await snapshot();
  const bounds = await body.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  await card.locator('.toolCardExpandToggle').click();
  await expect(body).toBeHidden();
  // Lazy rendering materializes args/result on first expansion; retain both
  // collapsed structures and require each to agree across harnesses/reload.
  const recollapsed = await snapshot();
  await card.locator('.toolCardExpandToggle').click();
  await expect(body).toBeVisible();
  expect(await snapshot()).toEqual(expanded);
  await card.locator('.toolCardExpandToggle').click();
  await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
  return { collapsed, expanded, recollapsed };
}
