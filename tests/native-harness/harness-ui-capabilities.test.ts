import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { expectAgentSelectionReady, expectComposerReady } from './fixtures/composerReady.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it('a single agent with conditional recovery opens quietly and does not query unsupported extensions', async () => {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["antigravity"]' }); cleanups.push(app.stop);
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' } });
 const extensionRequests: string[] = [];
 page.on('request', req => { if (req.url().includes('/api/extensions/status')) extensionRequests.push(req.url()); });
 await page.goto(app.origin);
 await browserExpect(page.locator('#harnessLifetime')).toBeHidden();
 await browserExpect(page.locator('#sessionAgents')).toBeHidden();
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Antigravity…');
 await browserExpect(page.locator('#harnessSelect')).toBeHidden();
 await browserExpect(page.locator('#sessionDrawerInfoButton')).not.toHaveAttribute('data-status', 'extension-issue');
 expect(extensionRequests).toEqual([]);
}, 40_000);

it('warns accessibly before the first prompt only when no conversation can reopen', async () => {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["codex","antigravity"]' }); cleanups.push(app.stop);
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
 const reason = 'Conversations with this agent last until the server restarts.';
 await page.route('**/api/harnesses', async route => {
  const response = await route.fetch(); const catalog = await response.json();
  expect(catalog.harnesses[0].id).toBe('codex');
  catalog.harnesses[0].capabilities.lifecycle = { ...catalog.harnesses[0].capabilities.lifecycle, coldOpen: { status: 'unsupported', reason } };
  await route.fulfill({ response, json: catalog });
 });
 await page.goto(app.origin);
 const notice = page.locator('#harnessLifetime'), choice = page.locator('[data-agent="codex"]');
 await browserExpect(notice).toHaveText(reason);
 await browserExpect(notice).toBeInViewport({ ratio: 1 });
 await browserExpect(choice).toHaveAccessibleDescription(reason);
 await page.locator('#prompt').fill('Preserve warning-switch draft');
 await page.locator('[data-agent="antigravity"]').click();
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Antigravity…');
 await browserExpect(page.locator('#prompt')).toHaveValue('Preserve warning-switch draft');
 await browserExpect(notice).toBeHidden();
 await browserExpect(page.locator('[data-agent="antigravity"]')).toHaveAccessibleDescription('Choose agent before the first prompt');
}, 40_000);

it.each([{ name: 'desktop', width: 1280, height: 900, touch: false }, { name: 'mobile', width: 390, height: 844, touch: true }])('uses the accessible native select for a larger dynamic catalog on $name', async viewport => {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["codex","pi"]' }); cleanups.push(app.stop);
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ viewport, isMobile: viewport.touch, hasTouch: viewport.touch, extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
 await page.route('**/api/harnesses', async route => {
  const response = await route.fetch(); const catalog = await response.json();
  catalog.harnesses.push(
    { id: 'research', name: 'Research', available: true, deferred: true },
    { id: 'studio', name: 'Studio', available: true, deferred: true },
    { id: 'labs', name: 'Labs', available: true, deferred: true },
    { id: 'workshop', name: 'Workshop', available: false, unavailableReason: 'Install Workshop first' },
  );
  await route.fulfill({ response, json: catalog });
 });
 await page.goto(app.origin);
 const select = page.getByRole('combobox', { name: 'Session agent' });
 await browserExpect(select).toBeVisible(); await browserExpect(page.locator('#sessionAgents')).toBeHidden();
 await browserExpect(select).toHaveAccessibleDescription('Choose agent before the first prompt');
 const bounds = await select.boundingBox(), workspace = await page.locator('.emptyWorkspaceControls').boundingBox();
 expect(bounds!.height).toBeGreaterThanOrEqual(44); expect(bounds!.width).toBeGreaterThanOrEqual(44);
 expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
 expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(workspace!.y + 1);
 await browserExpect(select.locator('option[value="research"]')).toHaveText('Research');
 await browserExpect(select.locator('option[value="workshop"]')).toBeDisabled();
 await browserExpect(select.locator('option[value="workshop"]')).toHaveAttribute('title', 'Install Workshop first');
 await page.locator('#prompt').fill('Larger catalog draft'); await select.selectOption('pi');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask pi…');
 await browserExpect(page.locator('#prompt')).toHaveValue('Larger catalog draft');
 await browserExpect(select).toHaveValue('pi');
}, 40_000);

async function codexAndPi() {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["codex","pi"]', PI_WEB_MOCK: '0' }); cleanups.push(app.stop);
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
 return { page, app };
}

it('an agent switch during initial model discovery leaves the new composer ready to send', async () => {
 const { page, app } = await codexAndPi();
 let release!: () => void, captured!: () => void;
 const gate = new Promise<void>(resolve => { release = resolve; });
 const held = new Promise<void>(resolve => { captured = resolve; });
 const firstCatalog = page.waitForRequest('**/api/models?*');
 await page.route('**/api/models?*', async route => {
  const response = await route.fetch();
  captured();
  await gate;
  await route.fulfill({ response });
 }, { times: 1 });
 try {
  await page.goto(app.origin);
  await held;
  await browserExpect(page.locator('[data-agent="codex"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-agent="pi"]').click();
  await browserExpect(page.locator('[data-agent="pi"]')).toHaveAttribute('aria-pressed', 'true');
  await expectAgentSelectionReady(page);
  await page.locator('#prompt').fill('Keep this unsent');
  await expectComposerReady(page);
  await browserExpect(page.locator('#primaryButton')).toBeEnabled();
 } finally { release(); }
 const original = await (await firstCatalog).response();
 expect(original?.status()).toBe(200);
 await original!.finished();
 await browserExpect(page.locator('#primaryButton')).toBeEnabled();
 await browserExpect(page.locator('#prompt')).toHaveValue('Keep this unsent');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask pi…');
}, 40_000);

it('extension health follows capabilities when switching from Codex back to Pi', async () => {
 const { page, app } = await codexAndPi();
 const extensionRequests: string[] = [];
 page.on('request', req => { if (req.url().includes('/api/extensions/status')) extensionRequests.push(req.url()); });
 await page.goto(app.origin);
 await expectComposerReady(page);
 await browserExpect(page.locator('[data-agent="codex"]')).toHaveAttribute('aria-pressed', 'true');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Codex…');
 await browserExpect(page.locator('#sessionDrawerInfoButton')).toHaveAttribute('data-status', 'connected');
 expect(extensionRequests).toEqual([]);
 await page.locator('[data-agent="pi"]').click();
 await browserExpect(page.locator('[data-agent="pi"]')).toHaveAttribute('aria-pressed', 'true');
 // Changing the creation selection refreshes health for the selected harness.
 await expect.poll(() => extensionRequests.length).toBeGreaterThan(0);
 await browserExpect(page.locator('#extensionStatusBadge')).toHaveText('Ready');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask pi…');
 await browserExpect(page.locator('#extensionReloadButton')).toBeEnabled();
 await page.locator('[data-agent="codex"]').click();
 await browserExpect(page.locator('#sessionDrawerInfoButton')).toHaveAttribute('data-status', 'connected');
 await browserExpect(page.locator('#extensionStatusBadge')).toHaveText('Not supported');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Codex…');
 await browserExpect(page.locator('#extensionReloadButton')).toBeDisabled();
}, 40_000);
