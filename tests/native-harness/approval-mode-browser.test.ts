import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import { dirname, join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { antigravityPeerPath, commandAntigravityPeer, readAntigravityPeerJournal, waitAntigravityPeerReady } from './fixtures/antigravityPeerControl.js';
import { findPeer, readObserved, controlPeer, waitObserved } from './fixtures/codex-peer-control.js';
import { object } from '../../examples/pi-web-harnesses/antigravity/protocol.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });
async function fixture() {
  const overrides: NodeJS.ProcessEnv = {};
  const app = await startAntigravityHostApp(overrides, async home => {
    overrides.PI_WEB_ANTIGRAVITY_ARGS = JSON.stringify([antigravityPeerPath, `--control-dir=${join(dirname(home), 'peers')}`, '--mode=controlHold', '--model-options=ack', '--approval-modes=ack']);
  });
  cleanup.push(app.stop);
  return app;
}
async function openSettings(page: Page) {
  await browserExpect(page.locator('#modelSettingsButton')).toBeEnabled();
  if (!(await page.locator('.modelSettingsContent').isVisible())) await page.locator('#modelSettingsButton').click();
}
async function evidence(page: Page, name: string) {
  if (!process.env.PI_WEB_APPROVAL_EVIDENCE) return;
  const directory = resolve(import.meta.dirname, '../../.pi/web/artifacts/resume/browser');
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `approval-mode-${name}.png`), fullPage: true });
}
for (const mobile of [false, true]) for (const harness of ['codex', 'antigravity'] as const) {
  it(`${harness} ${mobile ? 'mobile' : 'desktop'} approval policy is explicit, session-local, idle-only and faithfully sent to native`, async () => {
    const app = await fixture();
    const initial = (await app.request('/api/state')).body;
    const created = await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: harness, deferred: true });
    expect(created.status).toBe(200);
    const sessionId = created.body.sessionId;
    const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
    const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: mobile, hasTouch: mobile });
    const state = async () => (await app.request(`/api/state?sessionId=${sessionId}`)).body;
    await page.goto(`${app.origin}/?sessionId=${sessionId}`);
    await openSettings(page);
    const select = page.locator('.modelSettingsContent #approvalModeSelect');
    await browserExpect(select).toBeVisible();
    await expect.poll(async () => (await state()).approvalMode?.choices?.length ?? 0).toBeGreaterThan(0);
    const before = (await state()).approvalMode;
    expect(before.timing).toBe(harness === 'codex' ? 'next-turn' : 'immediate');
    expect(before.choices.map((choice: { id: string }) => choice.id)).toEqual(harness === 'codex' ? ['untrusted', 'on-request', 'never'] : ['default', 'accept-edits', 'plan']);
    await browserExpect(page.locator('#approvalModeDescription')).not.toHaveText('');
    await browserExpect(page.locator('#approvalModeContext')).not.toHaveText('');
    const target = harness === 'codex' ? 'never' : 'accept-edits';
    const changed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session/approval-mode' && response.request().method() === 'POST');
    await select.selectOption(target);
    const response = await changed;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({ sessionId, revision: before.revision, mode: target });
    const selectedPolicy = (await response.json()).approvalMode;
    expect(selectedPolicy).toMatchObject(harness === 'codex' ? { pending: target } : { current: target });
    if (harness === 'codex') expect(selectedPolicy.current).toBe(before.current);
    expect((await app.request('/api/session/approval-mode', { sessionId, revision: before.revision, mode: target })).status).toBe(409);
    for (const mode of ['danger-full-access', 'workspace-write', 'read-only', 'not-an-advertised-policy']) {
      const invalid = await app.request('/api/session/approval-mode', { sessionId, revision: selectedPolicy.revision, mode });
      expect(invalid.status, `${mode}: ${JSON.stringify(invalid.body)}`).toBe(409);
      expect((await state()).approvalMode).toEqual(selectedPolicy);
    }
    await openSettings(page);
    await browserExpect(select).toHaveValue(target);
    await evidence(page, `${harness}-${mobile ? 'mobile' : 'desktop'}`);
    // The complete control, explanation and native context must fit the viewport.
    for (const selector of ['#approvalModeSelect', '#approvalModeDescription', '#approvalModeContext']) {
      const box = await page.locator(selector).boundingBox();
      expect(box, selector).not.toBeNull();
      expect(box!.x, selector).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, selector).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(box!.y + box!.height, selector).toBeLessThanOrEqual(page.viewportSize()!.height);
    }
    const ag = harness === 'antigravity' ? await waitAntigravityPeerReady(app.peers) : undefined;
    const policyFrames = async () => ag ? (await readAntigravityPeerJournal(ag.directory)).filter(row => row.event === 'frame_received' && object(row.frame)?.method === 'session/set_config_option' && object(object(row.frame)?.params)?.configId !== 'model') : [];
    if (ag) {
      expect((await policyFrames()).map(row => object(object(row.frame)?.params)?.value)).toEqual([target]);
      expect((await readAntigravityPeerJournal(ag.directory)).filter(row => row.event === 'prompt_received')).toHaveLength(0);
    }
    // Navigation and opening/closing the menu must not submit a policy mutation.
    const mutations: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/session/approval-mode' && request.method() === 'POST') mutations.push(request.postData() ?? ''); });
    await page.locator('#modelSettingsButton').click();
    await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
    const other = await app.request('/api/sessions/new', { sessionId, cwd: app.cwd, harnessId: harness, deferred: true });
    expect(other.status).toBe(200);
    await page.goto(`${app.origin}/?sessionId=${other.body.sessionId}`);
    const otherPolicy = (await app.request(`/api/state?sessionId=${other.body.sessionId}`)).body.approvalMode;
    expect(otherPolicy?.pending).toBeUndefined();
    expect(otherPolicy?.current).not.toBe(target);
    await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`);
    await page.goto(`${app.origin}/?sessionId=${sessionId}`);
    await openSettings(page);
    await browserExpect(select).toHaveValue(target);
    expect(mutations).toEqual([]);
    if (ag) expect(await policyFrames()).toHaveLength(1);
    await page.locator('#modelSettingsButton').click();
    await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
    await page.locator('#prompt').fill('synthetic approval policy coverage only');
    await browserExpect(page.locator('#primaryButton')).toBeEnabled();
    await page.locator('#primaryButton').click();
    await evidence(page, `${harness}-${mobile ? 'mobile' : 'desktop'}-after-send`);
    await expect.poll(async () => ({ streaming: (await state()).isStreaming, messages: await page.locator('#messages').innerText() })).toMatchObject({ streaming: true });
    const busy = await state();
    await openSettings(page);
    await browserExpect(select).toBeDisabled();
    const refused = await app.request('/api/session/approval-mode', { sessionId, revision: busy.approvalMode.revision, mode: harness === 'codex' ? 'untrusted' : 'plan' });
    expect(refused.status).toBe(409);
    expect((await state()).approvalMode).toEqual(busy.approvalMode);
    if (ag) {
      expect(await policyFrames()).toHaveLength(1);
      await commandAntigravityPeer(ag.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
    } else {
      const peer = await findPeer(join(app.root, 'codex-peer'), row => row.direction === 'client' && row.message.method === 'turn/start');
      const turn = await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/start');
      expect(turn.message.params).toMatchObject({ approvalPolicy: target });
      expect(turn.message.params).not.toHaveProperty('sandboxPolicy');
      expect(turn.message.params).not.toHaveProperty('approvalsReviewer');
      expect((await readObserved(peer)).filter(row => row.direction === 'client' && row.message.method === 'turn/start')).toHaveLength(1);
      await controlPeer(peer, { action: 'complete', status: 'completed' });
    }
    await expect.poll(async () => (await state()).isStreaming).toBe(false);
  }, 45000);
}
it('Pi does not expose native approval policy controls or advertise native policy state', async () => {
  const app = await fixture();
  const initial = (await app.request('/api/state')).body;
  const created = await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: 'pi', deferred: true });
  expect(created.status).toBe(200);
  const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
  const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
  await page.goto(`${app.origin}/?sessionId=${created.body.sessionId}`);
  await openSettings(page);
  await browserExpect(page.locator('#approvalModeSelect')).toHaveCount(0);
  expect((await app.request(`/api/state?sessionId=${created.body.sessionId}`)).body.approvalMode).toBeUndefined();
}, 30000);
