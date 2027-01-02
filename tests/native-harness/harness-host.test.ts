import { expect, test } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';

// This preload applies to the real server and all its transitive runtime imports.
const guardSource = `import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.includes('@earendil-works/pi-') || specifier === 'typebox') throw Error('NO_PI_RUNTIME_IMPORT: ' + specifier);
  const result = nextResolve(specifier, context);
  if (decodeURIComponent(result.url).includes('/@earendil-works/pi-')) throw Error('NO_PI_RUNTIME_IMPORT: ' + result.url);
  return result;
} });`;

const consumer = process.env.PI_WEB_TEST_INSTALLED_CONSUMER;

if (consumer) {
  test('the installed CLI can select both packaged drivers without Pi', async () => {
    const app = await startAntigravityHostApp(
      { PI_WEB_MOCK: '0', PI_WEB_HARNESSES: '["codex","antigravity"]' }, undefined, { consumer },
    );
    try {
      const catalog = await app.request('/api/harnesses');
      expect(catalog.body.defaultHarnessId).toBe('codex');
      expect(catalog.body.harnesses).toMatchObject([
        { id: 'codex', available: true }, { id: 'antigravity', available: true },
      ]);
      expect((await app.request('/api/state')).body).toMatchObject({ harnessId: 'codex', isCreationDraft: true });
      expect(await readdir(app.peers)).toEqual([]);
    } finally { await app.stop(); }
  }, 30_000);

  test('the shipped driver source also registers outside the server package using public exports', async () => {
    const shipped = join(consumer, 'node_modules/@ashwin-pc/pi-web/harnesses');
    const copy = join(consumer, 'standalone');
    for (const dir of ['_shared', 'codex', 'antigravity']) {
      await cp(join(shipped, dir), join(copy, dir), { recursive: true });
    }
    // No ../server, source aliases, or Pi packages in the consumer project.
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      const env = Object.freeze({ PI_WEB_CODEX_COMMAND: process.execPath, PI_WEB_CODEX_ARGS: '["bridge.mjs","app-server"]', PI_WEB_ANTIGRAVITY_COMMAND: process.execPath });
      for (const id of ['codex', 'antigravity']) {
        const { default: plugin } = await import('./standalone/' + id + '/plugin.ts');
        const receipt = Symbol();
        let driver;
        const host = Object.freeze({ env, sessions(value) { assert.ok(!driver); driver = value; return receipt; } });
        assert.equal(await plugin(host), receipt);
        assert.equal(driver.harness.id, id);
        assert.equal(driver.webIdentity, 'host');
        assert.equal(driver.harness.available, true);
      }
    `], { cwd: consumer, env: { HOME: consumer, PATH: '', SystemRoot: process.env.SystemRoot }, stdio: 'inherit' });
  });
}

test(`${consumer ? 'npm-installed CLI' : 'source server'} runs an external harness without Pi and cold resumes its workspace history`, async () => {
  const guardRoot = await mkdtemp(join(tmpdir(), 'no-pi-import-'));
  const guard = join(guardRoot, 'deny-pi.mjs'); await writeFile(guard, guardSource);
  let app: Awaited<ReturnType<typeof startAntigravityHostApp>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    app = await startAntigravityHostApp({ PI_WEB_MOCK: '0',
      PI_WEB_HARNESSES: JSON.stringify([join(consumer ?? join(import.meta.dirname, 'fixtures'), 'external-harness.mjs')]),
      NODE_OPTIONS: `--import=${pathToFileURL(guard).href}` }, undefined, { consumer });
    const catalog = await app.request('/api/harnesses');
    expect(catalog.status).toBe(200);
    expect(catalog.body.defaultHarnessId).toBe('external-example');
    expect(catalog.body.harnesses.map((h: { id: string }) => h.id)).toEqual(['external-example']);
    const initial = await app.request('/api/state');
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ harnessId: 'external-example', isStreaming: false });
    const id = initial.body.sessionId;
    expect(id).toEqual(expect.any(String)); expect(id.length).toBeGreaterThan(0);
    // Existing clients correlate managed sessions by this opaque key, never a Pi JSONL path.
    expect(initial.body.sessionFile).toBe(`native:${id}`);
    expect(initial.body.isCreationDraft).toBe(true);
    const listing = await app.request('/api/sessions');
    expect(listing.body.sessions).toMatchObject([{ id, harnessId: 'external-example' }]);
    const history = await app.request(`/api/messages?sessionId=${encodeURIComponent(id)}`);
    expect(history.status).toBe(200);
    expect(history.body.messages).toEqual([]);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner',
      'x-pi-web-test-client-intent': 'playwright-test' }, serviceWorkers: 'block' });
    await page.goto(`${app.origin}/?sessionId=${encodeURIComponent(id)}`);
    await browserExpect(page.locator('#prompt')).toBeEditable();
    await browserExpect(page.locator('#harnessSelect')).not.toBeVisible();
    await page.locator('#prompt').fill('Remember orchard-lantern');
    await page.locator('#primaryButton').click();
    await browserExpect(page.locator('#messages')).toContainText('External response: Remember orchard-lantern');
    await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask External example…');
    await expect.poll(async () => (await app!.request(`/api/state?sessionId=${id}`)).body.isStreaming).toBe(false);
    const workspace = app.cwd;
    const persisted = await readdir(join(workspace, '.external-example'));
    expect(persisted).toHaveLength(1); // no dummy discovery session
    const disk = JSON.parse(await readFile(join(workspace, '.external-example', persisted[0]), 'utf8'));
    expect(disk.messages).toHaveLength(2);
    await page.goto('about:blank');
    app = await app.restart();
    const reopened = await app.request('/api/sessions/open', { sessionId: id });
    expect(reopened.status).toBe(200);
    expect(reopened.body.sessionId).toBe(id);
    expect(reopened.body.harnessId).toBe('external-example');
    const restored = await app.request(`/api/messages?sessionId=${id}`);
    expect(restored.body.messages).toHaveLength(2);
    await page.goto(`${app.origin}/?sessionId=${encodeURIComponent(id)}`);
    await browserExpect(page.locator('#messages')).toContainText('External response: Remember orchard-lantern');
    await browserExpect(page.locator('#prompt')).toBeEditable();
    await page.locator('#prompt').fill('What did I ask you to remember?');
    await page.locator('#primaryButton').click();
    await browserExpect(page.locator('#messages')).toContainText('Remembered from disk: Remember orchard-lantern');
    await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask External example…');
    expect(new URL(page.url()).searchParams.get('sessionId')).toBe(id);
    await expect.poll(async () => (await app!.request(`/api/messages?sessionId=${id}`)).body.messages.map((m: { role: string }) => m.role))
      .toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(await readdir(join(workspace, '.external-example'))).toEqual(persisted);
    await browserExpect(page.locator('#harnessSelect')).not.toBeVisible();
  } finally {
    try { await browser?.close(); } finally {
      try { await app?.stop(); } finally { await rm(guardRoot, { recursive: true, force: true }); }
    }
  }
}, 60_000);
