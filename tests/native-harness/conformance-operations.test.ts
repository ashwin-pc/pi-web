import { it } from 'vitest';
import { chromium, expect, type Page } from '@playwright/test';
import { controlledDriver, waitForStoppedTranscript } from './fixtures/conformanceDriver.js';

// Similar outcomes are not tool identity. Check the actual names and inputs
// from each protocol, including when Codex classifies a command as a read.
for (const harness of ['pi', 'codex', 'antigravity'] as const) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
    it(`${harness}: native tool identities and inspectable results ${viewport.width}x${viewport.height}`, async () => {
      const driver = await controlledDriver(harness, 'operations');
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, extraHTTPHeaders: driver.headers, serviceWorkers: 'block', ...(process.env.PI_WEB_TOOL_VIDEO_DIR ? { recordVideo: { dir: process.env.PI_WEB_TOOL_VIDEO_DIR, size: viewport } } : {}) });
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
        await page.locator('#prompt').fill('Perform equivalent read write edit and shell operations');
        await page.locator('#primaryButton').click();
        await driver.stream();
        await expect(page.locator('#messages')).toContainText('Shared live prefix');
        await page.locator('#stopButton').click();
        await driver.stopped();
        await expect(page.locator('#stopButton')).toBeHidden();
        await inspect(page, viewport.width, harness);
        await page.reload();
        await expect(page.locator('#connectionStatus')).toBeHidden();
        await inspect(page, viewport.width, harness);
        expect(errors).toEqual([]);
        await context.close();
      } finally { await browser.close(); await driver.close(); }
    }, 90_000);
  }
}

async function inspect(page: Page, width: number, harness: 'pi' | 'codex' | 'antigravity') {
  await waitForStoppedTranscript(page);
  const cards = page.locator('#messages .toolCard').filter({ hasNot: page.locator('.toolCard--thinking') });
  await expect(cards).toHaveCount(4);
  const operations = [
    { name: 'read', arg: 'shared-tool.txt', output: 'Shared tool output' },
    { name: 'write', arg: 'shared-write.txt', output: /Successfully wrote to shared-write\.txt|Written tool output/ },
    { name: 'edit', arg: 'shared-write.txt', output: 'Edited tool output' },
    { name: 'bash', arg: 'printf "Shell tool output\\n"', output: 'Shell tool output' },
  ];
  for (const [index, operation] of operations.entries()) {
    const card = cards.nth(index);
    const header = card.locator('.toolCardHeader');
    const expectedNames = {
      pi: ['read', 'write', 'edit', 'bash'],
      codex: ['command', 'file changes', 'file changes', 'command'],
      antigravity: ['Read shared-tool.txt', 'Write shared-write.txt', 'Edit shared-write.txt', 'Run shell command'],
    };
    await expect(card.locator('.toolCardName')).toHaveText(expectedNames[harness][index]);
    // The argument must occur once in the actual visible header, not duplicated
    // in a provider title plus a second normalized argument label.
    const label = await header.innerText();
    expect(label.split(operation.arg).length - 1).toBe(1);
    await header.click();
    const body = card.locator('.toolCardBody, .diffContainer').first();
    await expect(body).toBeVisible();
    await expect(body).toContainText(operation.output);
    if (harness === 'codex' && operation.name === 'read') {
      await expect(header).toContainText('cat shared-tool.txt');
      const args = card.locator('.toolCardArgs');
      await expect(args).toBeVisible();
      await expect(args).toContainText('cat shared-tool.txt');
      await expect(args).toContainText('cwd');
    }
    if (operation.name === 'edit') {
      await expect(body).toContainText('Written tool output');
      const toggle = card.getByRole('button', { name: /Switch to .*diff view/ });
      await expect(toggle).toBeVisible();
      const before = await toggle.getAttribute('aria-label');
      await toggle.click();
      await expect(toggle).not.toHaveAttribute('aria-label', before!);
      await expect(body).toContainText('Edited tool output');
    }
    const bounds = await body.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await card.locator('.toolCardExpandToggle').click();
    await expect(body).toBeHidden();
    await card.locator('.toolCardExpandToggle').click();
    await expect(body).toBeVisible();
    await expect(body).toContainText(operation.output);
    await card.locator('.toolCardExpandToggle').click();
  }
  await expect(page.locator('#messages .message.error, #messages .runtimeErrorCard')).toHaveCount(0);
}
