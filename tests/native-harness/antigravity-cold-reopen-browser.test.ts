import { afterEach, expect, test } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { commandAntigravityPeer, waitAntigravityPeerJournal, waitAntigravityPeerReady } from './fixtures/antigravityPeerControl.js';
import { openLauncherAction } from '../e2e/helpers/actionLauncher.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
for (const viewport of [{ name: 'desktop', width: 1280, height: 900, touch: false }, { name: 'phone', width: 390, height: 844, touch: true }, { name: 'tablet', width: 768, height: 1024, touch: true }]) test(`AG cold reopen after actual test-server restart is readable and New remains explicit on ${viewport.name}`, async () => {
  const durable = await realpath(await mkdtemp(join(tmpdir(), 'ag-cold-browser-'))); cleanup.push(() => rm(durable, { recursive: true, force: true }));
  const bindingFile = join(durable, 'bindings.json'), workspace = join(durable, 'workspace'); await mkdir(workspace);
  const warm = await startAntigravityHostApp({ PI_WEB_NATIVE_BINDINGS_FILE: bindingFile }); cleanup.push(warm.stop);
  const initial = (await warm.request('/api/state')).body.sessionId;
  const created = await warm.request('/api/sessions/new', { sessionId: initial, harnessId: 'antigravity', cwd: workspace }); expect(created.status, JSON.stringify(created.body)).toBe(200);
  const id = created.body.sessionId;
  expect((await warm.request('/api/prompt', { sessionId: id, message: 'Saved original AG conversation' })).status).toBe(200);
  const peer = await waitAntigravityPeerReady(warm.peers); await waitAntigravityPeerJournal(peer.directory, r => r.event === 'prompt_received');
  await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
  await expect.poll(async () => (await warm.request(`/api/state?sessionId=${id}`)).body.isStreaming).toBe(false);
  const before = JSON.parse(await readFile(bindingFile, 'utf8')).bindings.find((b: { id: string }) => b.id === id);
  await warm.stop(); // This is an owned isolated fixture, never the user runtime.
  const cold = await startAntigravityHostApp({ PI_WEB_NATIVE_BINDINGS_FILE: bindingFile }); cleanup.push(cold.stop);
  const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
  const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.touch, isMobile: viewport.name === 'phone', extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' }, serviceWorkers: 'block' });
  const originId = (await cold.request('/api/state')).body.sessionId;
  await page.goto(`${cold.origin}/?sessionId=${encodeURIComponent(originId)}`); await browserExpect(page.locator('#prompt')).toBeEditable();
  await browserExpect(page.locator('#messages .message').first()).toBeVisible();
  await page.locator('#sessionButton').click();
  const response = page.waitForResponse(r => r.url().endsWith('/api/sessions/open') && r.request().method() === 'POST');
  await page.locator(`.sessionItem[data-session-id="${id}"] .sessionItemNavBtn`).click();
  expect((await response).status()).toBe(501);
  await browserExpect(page.locator('#messages')).toContainText('reopen');
  const evidence = process.env.PI_WEB_APPROVAL_EVIDENCE;
  if (evidence) { await mkdir(process.env.PI_WEB_APPROVAL_EVIDENCE_DIR ?? '.pi/web/artifacts/native-harness/mobile-approvals', { recursive: true }); await page.screenshot({ path: `${process.env.PI_WEB_APPROVAL_EVIDENCE_DIR ?? '.pi/web/artifacts/native-harness/mobile-approvals'}/ag-cold-${viewport.name}-${evidence}.png` }); }
  await browserExpect(page.locator('#messages')).toContainText('live-only');
  await browserExpect(page.locator('#messages')).toContainText('Choose New session');
  await browserExpect(page.locator('#messages')).toContainText('original session has not been replaced');
  await browserExpect(page.locator('#messages')).not.toContainText('"ok":false');
  expect(new URL(page.url()).searchParams.get('sessionId')).toBe(originId); // ready origin rollback, not a replacement
  expect(await readdir(cold.peers)).toEqual([]);
  expect(JSON.parse(await readFile(bindingFile, 'utf8')).bindings.find((b: { id: string }) => b.id === id).nativeSession).toEqual(before.nativeSession);
  await openLauncherAction(page, 'New session'); // only explicit user action creates a separate draft
  await browserExpect(page.locator('#statusTitle')).toHaveText('New session');
  await browserExpect(page.locator('#prompt')).toBeEditable();
  expect(new URL(page.url()).searchParams.get('sessionId')).not.toBe(id);
  expect((await cold.request('/api/sessions')).body.sessions.some((s: { id: string }) => s.id === id)).toBe(true);
  // A saved URL has no ready origin to roll back to: it must explain, not replace.
  await page.goto(`${cold.origin}/?sessionId=${encodeURIComponent(id)}`);
  await browserExpect(page.locator('#messages')).toContainText('Choose New session');
  await browserExpect(page.locator('#messages')).not.toContainText('"ok":false');
  expect(new URL(page.url()).searchParams.get('sessionId')).toBe(id);
  expect(await readdir(cold.peers)).toEqual([]);
  const newResponse = page.waitForResponse(r => r.url().endsWith('/api/sessions/new') && r.request().method() === 'POST');
  await openLauncherAction(page, 'New session');
  const started = await newResponse; expect(started.status()).toBe(200);
  const newId = (await started.json()).sessionId;
  await expect.poll(() => new URL(page.url()).searchParams.get('sessionId')).toBe(newId);
  expect(newId).not.toBe(id);
  await browserExpect(page.locator('#statusTitle')).toHaveText('New session');
  expect(await readdir(cold.peers)).toEqual([]);
}, 30_000);
