import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it('single live-only harness retains lifetime warning and does not query unsupported extensions', async () => {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["antigravity"]' }); cleanups.push(app.stop);
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' } });
 const extensionRequests: string[] = [];
 page.on('request', req => { if (req.url().includes('/api/extensions/status')) extensionRequests.push(req.url()); });
 await page.goto(app.origin);
 await browserExpect(page.locator('#harnessLifetime')).toBeVisible();
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Antigravity…');
 await browserExpect(page.locator('#harnessSelect')).toBeHidden();
 await browserExpect(page.locator('#sessionDrawerInfoButton')).not.toHaveAttribute('data-status', 'extension-issue');
 expect(extensionRequests).toEqual([]);
}, 40_000);

it('extension health follows capabilities when switching from Codex back to Pi', async () => {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["codex","pi"]', PI_WEB_MOCK: '0' }); cleanups.push(app.stop);
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' } });
 const extensionRequests: string[] = [];
 page.on('request', req => { if (req.url().includes('/api/extensions/status')) extensionRequests.push(req.url()); });
 await page.goto(app.origin);
 await browserExpect(page.locator('#harnessSelect')).toHaveValue('codex');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Codex…');
 await browserExpect(page.locator('#sessionDrawerInfoButton')).toHaveAttribute('data-status', 'connected');
 expect(extensionRequests).toEqual([]);
 await page.selectOption('#harnessSelect', 'pi');
 await browserExpect(page.locator('#harnessSelect')).toHaveValue('pi');
 // Changing the creation selection refreshes health for the selected harness.
 await expect.poll(() => extensionRequests.length).toBeGreaterThan(0);
 await browserExpect(page.locator('#extensionStatusBadge')).toHaveText('Ready');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask pi…');
 await browserExpect(page.locator('#extensionReloadButton')).toBeEnabled();
 await page.selectOption('#harnessSelect', 'codex');
 await browserExpect(page.locator('#sessionDrawerInfoButton')).toHaveAttribute('data-status', 'connected');
 await browserExpect(page.locator('#extensionStatusBadge')).toHaveText('Not supported');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Codex…');
 await browserExpect(page.locator('#extensionReloadButton')).toBeDisabled();
}, 40_000);
