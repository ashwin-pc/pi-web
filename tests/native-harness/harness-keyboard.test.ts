import { chromium, expect as ui, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';

async function checkActions(page: Page, editable: boolean) {
  const palette = page.locator('.commandPalette');
  await page.locator('#prompt').focus();
  await page.keyboard.press('Control+U');
  await page.keyboard.press('Control+K');
  await ui(palette).toBeVisible();
  for (const label of ['Attach files', 'Switch queue mode', 'Change folder of a new session', 'Conversation tree']) {
    await page.locator('.commandPaletteInput').fill(label);
    const option = palette.getByRole('option').first();
    await ui(option).toContainText(label);
    const available = editable && label.startsWith('Change folder');
    expect.soft(await option.getAttribute('aria-disabled') === 'true', `${label} (draft: ${editable})`).toBe(!available);
  }
  await page.keyboard.press('Escape');
  await ui(palette).toBeHidden();
}

it('shortcuts and action search follow managed session choices, including a locked empty thread', async () => {
  const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["codex"]', PI_WEB_MOCK: '0' });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
    let fileChoosers = 0;
    page.on('filechooser', chooser => { fileChoosers++; void chooser.setFiles([]); });
    const { sessionId } = (await app.request('/api/state')).body;
    const prompt = page.locator('#prompt'), folder = page.locator('#emptyCwdButton');
    await page.goto(`${app.origin}/?sessionId=${sessionId}`);
    await ui(folder).toBeVisible(); await ui(folder).toBeEnabled();
    await prompt.fill('Keep this draft');
    await page.keyboard.press('Control+D');
    await ui(page.getByRole('searchbox', { name: 'Search saved folders' })).toBeFocused();
    const target = join(app.cwd, 'selected'); await mkdir(target);
    await page.getByRole('button', { name: 'Browse folders' }).click();
    await page.getByRole('button', { name: `Open ${target}`, exact: true }).click();
    await page.getByRole('button', { name: `Use ${target}`, exact: true }).click();
    await ui(page.locator('.folderPickerBackdrop')).toHaveCount(0);
    await ui(prompt).toHaveValue('Keep this draft');
    expect((await app.request(`/api/state?sessionId=${sessionId}`)).body).toMatchObject({ cwd: target, harnessId: 'codex', sessionId });
    await checkActions(page, true);

    const created = await app.request('/api/sessions/new', { sessionId, cwd: app.cwd, harnessId: 'codex' });
    expect(created.status).toBe(200);
    await page.goto(`${app.origin}/?sessionId=${created.body.sessionId}`);
    await ui(folder).toBeVisible(); await ui(folder).toBeDisabled();
    await checkActions(page, false);
    expect.soft(fileChoosers).toBe(0);
    await page.keyboard.press('Control+D');
    await ui(page.locator('.folderPickerBackdrop')).toHaveCount(0);
  } finally { await browser.close(); await app.stop(); }
}, 40_000);
