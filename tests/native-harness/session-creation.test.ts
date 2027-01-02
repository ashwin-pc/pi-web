import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { expectAgentSelectionReady, holdDraftCatalog } from './fixtures/composerReady.js';
import { openLauncherAction } from '../e2e/helpers/actionLauncher.js';
import { validCreationHarness } from '../../src/sessions/sessionCreation.js';
import { webGuidance } from '../../server/harnesses/guidance.js';
import { acceptedTurn, controlPeer, findPeer, peerForThread, readObserved } from './fixtures/codex-peer-control.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function capture(page: Page, name: string) {
 if (process.env.PI_WEB_CAPTURE_HARNESS === '1') {
  await page.screenshot({ path: join('.pi/web/artifacts/native-harness', `${name}.png`), fullPage: true });
 }
}
const viewports = [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }];
async function countThreads(root: string) { return (await Promise.all((await readdir(join(root, 'codex-peer/peers')).catch(() => [])).map(pid => readObserved({ pid: Number(pid), directory: join(root, 'codex-peer/peers', pid) })))).flat().filter(r => r.direction === 'client' && r.message.method === 'thread/start').length; }

it.each(viewports)('immediate New has one segmented agent row above workspace; first submit materializes exact configuration once on $name', async viewport => {
 const app = await startAntigravityHostApp(); cleanups.push(app.stop);
 const selectedFolder = join(app.cwd, 'chosen-project'); await mkdir(selectedFolder);
 const initial = (await app.request('/api/state')).body;
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ viewport, isMobile: viewport.name === 'mobile', hasTouch: viewport.name === 'mobile', extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
 await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`);
 await page.locator('#prompt').fill('Other tab draft must stay untouched');
 await openLauncherAction(page, 'New session');
 await page.locator('#emptyCwdChooser #sessionAgents').waitFor({ state: 'visible' });
 await browserExpect(page.locator('#harnessSelect')).toBeHidden();
 await browserExpect(page.locator('#sessionAgents')).toHaveAccessibleName('Session agent');
 await browserExpect(page.locator('#sessionAgents [data-agent]')).toHaveCount(3);
 const piEmptyId = new URL(page.url()).searchParams.get('sessionId')!; expect(piEmptyId).not.toBe(initial.sessionId);
 expect(await page.locator('.sessionCreation,[role="dialog"][aria-labelledby="sessionCreationTitle"]').count()).toBe(0);
 expect(await page.locator('#sessionHarnessIdentity').count()).toBe(0);
 expect(await page.locator('#promptForm #harnessSelect').count()).toBe(0);
 await page.locator('#prompt').fill('Keep my text while choosing agent and folder');
 await page.locator('[data-agent="codex"]').click();
 await expect.poll(() => new URL(page.url()).searchParams.get('sessionId')).not.toBe(piEmptyId);
 const draftId = new URL(page.url()).searchParams.get('sessionId')!;
 await expectAgentSelectionReady(page);
 await expect.poll(async () => (await app.request(`/api/state?sessionId=${draftId}`)).body.isCreationDraft).toBe(true);
 await browserExpect(page.locator('#prompt')).toHaveValue('Keep my text while choosing agent and folder');
 if (viewport.name === 'mobile') await browserExpect(page.locator('#prompt')).not.toBeFocused();
 else await browserExpect(page.locator('#prompt')).toBeFocused();
 await page.locator('#emptyCwdButton').click(); await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
 await page.getByRole('button', { name: `Open ${selectedFolder}`, exact: true }).click(); await page.getByRole('button', { name: `Use ${selectedFolder}`, exact: true }).click();
 await expect.poll(() => page.locator('.folderPickerBackdrop').count()).toBe(0);
 await expect.poll(async () => (await app.request(`/api/state?sessionId=${draftId}`)).body.cwd).toBe(selectedFolder);
 await browserExpect(page.locator('#prompt')).toHaveValue('Keep my text while choosing agent and folder');
 const agentBefore = await page.locator('#sessionAgents').boundingBox();
 await page.locator('[data-agent="antigravity"]').click();
 await expect.poll(async () => (await app.request(`/api/state?sessionId=${draftId}`)).body.capabilities.harness).toBe('antigravity');
 const notice = page.locator('#harnessLifetime');
 await browserExpect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Ask Antigravity…');
 await expectAgentSelectionReady(page);
 await browserExpect(notice).toBeHidden();
 await browserExpect(page.locator('[data-agent="antigravity"]')).toHaveAccessibleDescription('Choose agent before the first prompt');
 expect((await page.locator('#sessionAgents').boundingBox())?.y).toBe(agentBefore!.y);
 await browserExpect(page.locator('#prompt')).toHaveValue('Keep my text while choosing agent and folder');
 await capture(page, `antigravity-new-${viewport.name}`);
 expect(await readdir(app.peers)).toEqual([]); // no AG process/profile/thread before explicit picker setup or a real first prompt
 expect((await app.request(`/api/state?sessionId=${draftId}`)).body.cwd).toBe(selectedFolder);
 // The server can confirm the selection while the composer is still loading.
 const releaseModels = await holdDraftCatalog(page, draftId);
 try {
  await page.locator('[data-agent="codex"]').click();
  await expect.poll(async () => (await app.request(`/api/state?sessionId=${draftId}`)).body.capabilities.harness).toBe('codex');
  await browserExpect(notice).toBeHidden();
  await browserExpect(page.locator('[data-agent="codex"]')).toHaveAccessibleDescription('Choose agent before the first prompt');
  await browserExpect(page.locator('[data-agent="codex"]')).toHaveAttribute('aria-pressed', 'true');
  await browserExpect(page.locator('#promptForm')).toHaveJSProperty('inert', true);
 } finally { releaseModels(); }
 await expectAgentSelectionReady(page);
 await page.locator('#modelSettingsButton').click();
 await browserExpect(page.locator('#modelSettingsButton')).toHaveAttribute('aria-expanded', 'true');
 await page.locator('.modelPickerChoice[data-model-key="codex/selected-model"]').click();
 await expect.poll(async () => (await app.request(`/api/state?sessionId=${draftId}`)).body.pendingModel?.id).toBe('selected-model');
 expect((await app.request(`/api/state?sessionId=${draftId}`)).body.model).toBeUndefined();
 expect(await page.locator('#modelSettingsLabel').innerText()).not.toContain('Next turn');
 expect(await countThreads(app.root)).toBe(0);
 await page.reload(); await page.locator('#sessionAgents').waitFor({ state: 'visible' });
 await browserExpect(page.locator('[data-agent="codex"]')).toHaveAttribute('aria-pressed', 'true');
 expect(new URL(page.url()).searchParams.get('sessionId')).toBe(draftId);
 await browserExpect(page.locator('#prompt')).toHaveValue('Keep my text while choosing agent and folder');
 expect((await app.request(`/api/state?sessionId=${draftId}`)).body.cwd).toBe(selectedFolder);
 expect((await app.request(`/api/state?sessionId=${draftId}`)).body.pendingModel.id).toBe('selected-model');
 expect(await countThreads(app.root)).toBe(0);
 await page.locator('#prompt').blur();
 const folder = await page.locator('#emptyCwdButton').boundingBox(), agent = await page.locator('#sessionAgents').boundingBox();
 expect(agent!.y + agent!.height).toBeLessThanOrEqual(folder!.y + 1);
 expect(agent!.x).toBeGreaterThanOrEqual(0); expect(agent!.x + agent!.width).toBeLessThanOrEqual(viewport.width);
 expect(folder!.x).toBeGreaterThanOrEqual(0); expect(folder!.x + folder!.width).toBeLessThanOrEqual(viewport.width);
 for (const button of await page.locator('#sessionAgents [data-agent]').all()) {
  const bounds = await button.boundingBox(); expect(bounds!.width).toBeGreaterThanOrEqual(44); expect(bounds!.height).toBeGreaterThanOrEqual(44);
 }
 await capture(page, `inline-new-session-${viewport.name}`);
 const submitted = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/prompt');
 await page.locator('#prompt').fill('Keep my text while choosing agent and folder'); await page.locator('#primaryButton').click(); const body = (await submitted).postDataJSON();
 await expect.poll(async () => JSON.parse(await readFile(join(app.root, 'bindings.json'), 'utf8')).bindings.find((b: any) => b.id === draftId)?.draft).toBe(false);
 const binding = JSON.parse(await readFile(join(app.root, 'bindings.json'), 'utf8')).bindings.find((b: any) => b.id === draftId);
 const peer = await peerForThread(join(app.root, 'codex-peer'), binding.nativeSession.sessionId), turn = await acceptedTurn(peer);
 expect(await countThreads(app.root)).toBe(1);
 const journal = await readObserved(peer); const start = journal.find(r => r.direction === 'client' && r.message.method === 'turn/start')!;
 expect(start.message.params.model).toBe('selected-model');
 const thread = journal.find(r => r.direction === 'client' && r.message.method === 'thread/start')!;
 expect(thread.message.params).toMatchObject({ cwd: selectedFolder, developerInstructions: webGuidance });
 expect(start.message.params.input).toMatchObject([{ type: 'text', text: 'Keep my text while choosing agent and folder' }]);
 expect((await app.request('/api/prompt', body)).status).toBe(200); // duplicate client ID is a receipt read, never replay
 expect((await readObserved(peer)).filter(r => r.direction === 'client' && r.message.method === 'turn/start')).toHaveLength(1);
 expect((await app.request('/api/session/selection', { sessionId: draftId, harnessId: 'antigravity', cwd: app.cwd })).status).toBe(409);
 await expect.poll(() => page.locator('#sessionAgents').isVisible()).toBe(false);
 await browserExpect(page.locator('#harnessSelect')).toBeHidden();
 await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...turn, item: { id: 'inline-answer', type: 'agentMessage', text: '' } } } });
 await controlPeer(peer, { action: 'emit', message: { method: 'item/agentMessage/delta', params: { ...turn, itemId: 'inline-answer', delta: 'Normal inline session — unchanged composer controls' } } });
 await expect.poll(() => page.locator('#messages').innerText()).toContain('Normal inline session');
 await capture(page, `existing-session-${viewport.name}`);
 await page.reload(); expect((await app.request(`/api/state?sessionId=${draftId}`)).body.harnessId).toBe('codex');
 expect((await readObserved(peer)).filter(r => r.direction === 'client' && r.message.method === 'turn/start')).toHaveLength(1);
 await controlPeer(peer, { action: 'complete' });
 await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`);
 await expect.poll(() => page.locator('#prompt').inputValue()).toBe('Other tab draft must stay untouched');
 await openLauncherAction(page, 'New session'); await page.locator('#sessionAgents').waitFor({ state: 'visible' });
 await browserExpect(page.locator('[data-agent="codex"]')).toHaveAttribute('aria-pressed', 'true'); expect(await countThreads(app.root)).toBe(1);
}, 40_000);

it.each([344, 411])('New switches all four agents in one tap without clipping at %ipx', async (width) => {
  const external = join(import.meta.dirname, 'fixtures/external-harness.mjs');
  const app = await startAntigravityHostApp({
    PI_WEB_HARNESSES: JSON.stringify(['pi', 'codex', 'antigravity', external]),
  });
  cleanups.push(app.stop);
  const browser = await chromium.launch();
  cleanups.push(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 344 ? 590 : 850 },
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' },
    serviceWorkers: 'block',
  });
  // Use real registered fixtures and representative external display names.
  const agents: Record<string, string> = {
    codex: 'Codex', antigravity: 'Claude Code', 'external-example': 'Kiro', pi: 'Pi',
  };
  await page.route('**/api/harnesses', async (route) => {
    const response = await route.fetch();
    const catalog = await response.json();
    for (const agent of catalog.harnesses) agent.name = agents[agent.id];
    if (width === 411) catalog.harnesses.splice(1, 0, { id: 'missing', name: 'Missing', available: false });
    await route.fulfill({ response, json: catalog });
  });
  const initial = (await app.request('/api/state')).body;
  await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`);
  await openLauncherAction(page, 'New session');
  const rail = page.getByRole('group', { name: 'Session agent' });
  await browserExpect(rail.getByRole('button')).toHaveCount(4);
  await browserExpect(page.locator('#harnessSelect')).toBeHidden();
  await browserExpect(rail.getByRole('button', { name: 'Pi', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const prompt = page.locator('#prompt');
  await prompt.fill('Keep this draft');
  await prompt.blur();
  for (const [id, name] of Object.entries(agents)) {
    const tab = rail.getByRole('button', { name, exact: true });
    await tab.tap();
    await browserExpect(tab).toHaveAttribute('aria-pressed', 'true');
    await expectAgentSelectionReady(page);
    await browserExpect(rail.locator('[aria-pressed=true]')).toHaveCount(1);
    await browserExpect(prompt).toHaveValue('Keep this draft');
    await browserExpect(prompt).not.toBeFocused();
    const sessionId = new URL(page.url()).searchParams.get('sessionId');
    const state = (await app.request(`/api/state?sessionId=${sessionId}`)).body;
    expect(state).toMatchObject({ capabilities: { harness: id }, cwd: app.cwd });
    const boxes = await rail.evaluate((row) =>
      Array.from(row.querySelectorAll('button'), (button) => {
        const { left, right, top, width, height } = button.getBoundingClientRect();
        const label = button.querySelector('span')!;
        const clipped = label.scrollWidth > label.clientWidth || !label.clientWidth;
        return { left, right, top, width, height, clipped };
      }),
    );
    for (const box of boxes) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.top).toBe(boxes[0].top);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(box.clipped).toBe(false);
    }
    expect(await rail.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
}, 40_000);

it.each(viewports)('Pi-only New stays immediate and folder selection preserves text on $name', async viewport => {
 const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["pi"]' }); cleanups.push(app.stop); const chosen = join(app.cwd, 'pi-folder'); await mkdir(chosen);
 const initial = (await app.request('/api/state')).body;
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ viewport, isMobile: viewport.name === 'mobile', hasTouch: viewport.name === 'mobile', extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
 await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`); await openLauncherAction(page, 'New session');
 await expect.poll(() => new URL(page.url()).searchParams.get('sessionId')).not.toBe(initial.sessionId);
 expect(await page.locator('.sessionCreation').count()).toBe(0); expect(await page.locator('#harnessSelect').isVisible()).toBe(false);
 await browserExpect(page.locator('#sessionAgents')).toBeHidden();
 expect(await page.locator('#sessionAgents [data-agent]').count()).toBe(1);
 await page.locator('#prompt').fill('Pi draft kept');
 await capture(page, `pi-only-${viewport.name}`);
 await page.locator('#emptyCwdButton').click(); await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
 await page.getByRole('button', { name: `Open ${chosen}`, exact: true }).click(); await page.getByRole('button', { name: `Use ${chosen}`, exact: true }).click();
 await expect.poll(() => page.locator('.folderPickerBackdrop').count()).toBe(0);
 await expect.poll(() => page.locator('#prompt').inputValue()).toBe('Pi draft kept');
 const id = new URL(page.url()).searchParams.get('sessionId')!; expect((await app.request(`/api/state?sessionId=${id}`)).body.cwd).toBe(chosen);
}, 25_000);

it.each(['accepted', 'blocked'])('reload during first admission retains text/receipt without replay when %s', async outcome => {
 const app = await startAntigravityHostApp({ PI_WEB_CODEX_PEER_START_DELAY_MS: '1500', ...(outcome === 'blocked' ? { PI_WEB_CODEX_PEER_START_FAILURE: '1' } : {}) }); cleanups.push(app.stop);
 const initial = (await app.request('/api/state')).body;
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' }); page.setDefaultTimeout(5000); page.setDefaultNavigationTimeout(5000);
 await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`); await openLauncherAction(page, 'New session'); await page.locator('#sessionAgents').waitFor({ state: 'visible' });
 const piId = new URL(page.url()).searchParams.get('sessionId'); await page.locator('[data-agent="codex"]').click();
 await expect.poll(() => new URL(page.url()).searchParams.get('sessionId')).not.toBe(piId);
 const id = new URL(page.url()).searchParams.get('sessionId')!; const text = `Recover this ${outcome} first submission`;
 // First sends must never be settled by the transient ordinary-send cache. A
 // cache miss after a restart is not proof that the native agent refused work.
 const receiptReads: string[] = [];
 page.on('request', request => {
  if (new URL(request.url()).pathname === '/api/prompt/receipt') receiptReads.push(request.url());
 });
 await expectAgentSelectionReady(page);
 await page.locator('#prompt').fill(text); await page.locator('#primaryButton').click();
 await findPeer(join(app.root, 'codex-peer'), row => row.direction === 'client' && row.message.method === 'thread/start');
 await page.reload();
 if (outcome === 'blocked') {
  await expect.poll(() => page.locator('#prompt').inputValue()).toBe(text);
  await browserExpect(page.locator('#primaryButton')).toBeEnabled();
  const draft = (await app.request(`/api/state?sessionId=${id}`)).body;
  expect(draft).toMatchObject({ creationLocked: false, isCreationDraft: true, creationRevision: 1 });
  expect(draft.creationSubmission).toBeUndefined();
  await page.reload(); await expect.poll(() => page.locator('#prompt').inputValue()).toBe(text);
  await browserExpect(page.locator('#primaryButton')).toBeEnabled();
 } else {
  await expect.poll(async () => (await app.request(`/api/state?sessionId=${id}`)).body.creationSubmission?.status, { timeout: 6000 }).toBe('accepted');
  await expect.poll(() => page.locator('#prompt').inputValue()).toBe('');
  await expect.poll(() => page.locator('#messages').innerText()).toContain(text);
  const messages = (await app.request(`/api/messages?sessionId=${id}`)).body.messages;
  expect(messages.filter((m: any) => m.role === 'user' && m.text === text)).toHaveLength(1);
 }
 expect(await countThreads(app.root)).toBe(1);
 expect(receiptReads).toEqual([]);
}, 30_000);

it('remembered creation choices must still be available and enabled', () => {
 const catalog = [{ id: 'pi', name: 'Pi', available: true }, { id: 'codex', name: 'Codex', available: false }, { id: 'antigravity', name: 'Antigravity', available: true, enabled: false }];
 expect(validCreationHarness(catalog, 'codex')).toBe('pi'); expect(validCreationHarness(catalog, 'antigravity')).toBe('pi'); expect(validCreationHarness(catalog, 'removed')).toBe('pi'); expect(validCreationHarness([])).toBeUndefined();
});
