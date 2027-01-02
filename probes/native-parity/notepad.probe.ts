import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { it } from 'vitest';
import { extensionHost } from './extensionHost.js';
import { expectComposerReady } from '../../tests/native-harness/fixtures/composerReady.js';

// A real extension and an empty disposable global store, not a mocked contribution.
// Each native target first proves that the same installation works from Pi.
for (const harness of ['pi', 'codex', 'antigravity']) {
  it(`${harness}: open the installed Notepad, read a shared entry, add one and reload`, async () => {
    const app = await extensionHost();
    const browser = await chromium.launch();
    const viewport = { width: Number(process.env.PI_WEB_PROBE_WIDTH ?? 390), height: Number(process.env.PI_WEB_PROBE_HEIGHT ?? 844) };
    const evidence = process.env.PI_WEB_NOTEPAD_EVIDENCE;
    if (evidence) await mkdir(evidence, { recursive: true });
    try {
      const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true,
        serviceWorkers: 'block', extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' } });
      const panel = page.locator('#webExtensionPanel');
      const open = async (id: string, owner: string) => {
        await page.goto(`${app.origin}/?sessionId=${id}`);
        await expectComposerReady(page);
        await page.locator('.actionLauncherToggle').tap();
        const item = page.locator('.actionLauncherItem', { hasText: 'Notepad' });
        await expect(page.locator('.actionLauncherItem').first()).toBeVisible();
        if (evidence && owner === harness) await page.screenshot({ path: join(evidence, `${harness}-${viewport.width}-launcher.png`), animations: 'disabled' });
        await expect(item, `${owner} must expose the installed Notepad launcher`).toBeVisible();
        await item.tap();
        await expect(panel.getByRole('heading', { name: 'Global notepad' })).toBeVisible();
      };
      const add = async (text: string) => {
        await panel.getByPlaceholder('Add a task or note…').fill(text);
        await panel.getByRole('button', { name: 'Add', exact: true }).tap();
        await expect(panel.getByText(text, { exact: true })).toBeVisible();
      };
      const first = (await app.request('/api/state')).body.sessionId;
      await open(first, 'Pi control');
      await add('Remember the test workspace');
      const created = await app.request('/api/sessions/new', { sessionId: first, cwd: app.cwd, harnessId: harness });
      expect(created.status).toBe(200);
      const target = created.body.sessionId;
      expect(target).not.toBe(first);
      try {
        await open(target, harness);
        await expect(panel.getByText('Remember the test workspace', { exact: true })).toBeVisible();
        await add('Second session note');
      } finally {
        // Even when the target is missing its panel, returning to Pi must still work.
        await open(first, 'Pi return');
        await expect(panel.getByText('Remember the test workspace', { exact: true })).toBeVisible();
        if (evidence) await page.screenshot({ path: join(evidence, `${harness}-${viewport.width}-return.png`), animations: 'disabled' });
      }
      await expect(panel.getByText('Second session note', { exact: true })).toBeVisible();
    } finally { await browser.close(); await app.stop(); }
  }, 45_000);
}
