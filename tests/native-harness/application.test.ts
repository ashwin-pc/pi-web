import { afterEach, expect, it } from 'vitest';
import { chromium } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { acceptedTurn, controlPeer, peerForThread, readObserved, waitObserved } from './fixtures/codex-peer-control.js';
import { stopScriptedChild } from '../fixtures/scriptedHostShutdown.js';
import { openLauncherAction } from '../e2e/helpers/actionLauncher.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const headers = { 'x-native-fixture-user': 'synthetic-owner', 'content-type': 'application/json', 'x-pi-web-client-id': 'native-fixture-client', 'x-pi-web-test-client-intent': 'playwright-test' };
async function freePort() { const s = createServer(); await new Promise<void>(r => s.listen(0, '127.0.0.1', r)); const port = (s.address() as { port: number }).port; await new Promise<void>(r => s.close(() => r())); return port; }
async function host(root: string, reusePort?: number) {
 const port = reusePort ?? await freePort(), origin = `http://127.0.0.1:${port}`, project = resolve(import.meta.dirname, '../..');
 let output = '';
 const child = spawn(process.execPath, ['--import', join(project, 'node_modules/tsx/dist/loader.mjs'), join(project, 'server.ts')], { cwd: join(root, 'workspace'), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), TMPDIR: join(root, 'tmp'), NODE_ENV: 'test', TSX_TSCONFIG_PATH: join(project, 'tsconfig.json'), PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1',
  PI_CODING_AGENT_DIR: join(root, 'agent'), PI_WEB_HOME: join(root, 'web'), PI_WEB_CWD: join(root, 'workspace'), PI_WEB_DEV: '0', PI_WEB_MOCK: '1', HOST: '127.0.0.1', PORT: String(port),
  PI_WEB_AUTH_MODE: 'external', PI_WEB_AUTH_TRUSTED_HEADER: 'x-native-fixture-user', PI_WEB_HARNESSES: '["pi","codex","antigravity"]', PI_WEB_CODEX_COMMAND: process.execPath, PI_WEB_CODEX_ARGS: JSON.stringify([join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')]), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_COMPLETE_HISTORY_TOOL: '1',
 } });
 for (const channel of ['stdout', 'stderr'] as const) child[channel].on('data', d => { output = (output + d).slice(-64_000); });
 const closed = new Promise<void>(r => child.once('close', () => r())); let stopped = false;
 const stop = async () => { if (!stopped) { stopped = true; await stopScriptedChild(child, closed); } }; cleanups.push(stop);
 for (let attempt = 0; attempt < 200; attempt++) {
  if (child.exitCode !== null) throw Error(`App exited: ${output}`);
  try { if ((await fetch(origin + '/api/state', { headers })).ok) return { origin, stop, diagnostics: () => output }; } catch {}
  await delay(25);
 }
 throw Error(`App startup timeout: ${output}`);
}
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'pi-mixed-app-')); cleanups.push(() => rm(root, { recursive: true, force: true })); for (const name of ['home', 'agent', 'web', 'workspace', 'tmp']) await mkdir(join(root, name)); await writeFile(join(root, 'agent/auth.json'), '{}'); return root; }
async function json(origin: string, path: string, body?: unknown) { const response = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: { ...headers, ...(body ? { origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); const data = await response.json(); if (!response.ok) throw Error(`${response.status}: ${JSON.stringify(data)}`); return data; }

it('normal authenticated app selects mixed sessions, streams native output, guards Stop and reopens exact native history after cold restart', async () => {
 const root = await fixture(), app = await host(root);
 expect((await fetch(app.origin + '/api/state')).status).toBe(401);
 const pi = await json(app.origin, '/api/state'); expect(pi.capabilities.harness).toBe('pi');
 const browser = await chromium.launch({ headless: true }); cleanups.push(() => browser.close());
 const context = await browser.newContext({ extraHTTPHeaders: { 'x-native-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' }); const page = await context.newPage();
 await page.goto(app.origin + '/?sessionId=' + pi.sessionId);
 await openLauncherAction(page, 'New session');
 await page.locator('#sessionAgents').waitFor({ state: 'visible' });
 const emptyPiId = new URL(page.url()).searchParams.get('sessionId');
 await page.locator('[data-agent="codex"]').click();
 await expect.poll(async () => new URL(page.url()).searchParams.get('sessionId')).not.toBe(emptyPiId);
 const nativeId = new URL(page.url()).searchParams.get('sessionId')!;
 await expect.poll(async () => (await json(app.origin, `/api/state?sessionId=${nativeId}`)).capabilities.harness).toBe('codex');
 expect((await json(app.origin, '/api/sessions')).sessions.map((s: any) => s.id)).toEqual(expect.arrayContaining([pi.sessionId, nativeId]));
 expect(await page.locator('#attachButton').isVisible()).toBe(false);
 const bindings = JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'web/pi-web-native-bindings.json'), 'utf8'));
 let binding = [...bindings.bindings, ...(bindings.drafts || [])].find((b: any) => b.id === nativeId); expect(binding.harnessId).toBe('codex'); expect(binding.draft).toBe(true); expect(binding.nativeSession.sessionId).toBeUndefined();
 await page.locator('#modelSettingsButton').click();
 await page.locator('.modelPickerChoice[data-model-key="codex/selected-model"]').click();
 await expect.poll(async () => (await json(app.origin, `/api/state?sessionId=${nativeId}`)).pendingModel?.id).toBe('selected-model');
 expect((await json(app.origin, `/api/state?sessionId=${nativeId}`)).model).toBeUndefined();
 await expect.poll(() => page.locator('#modelSettingsButton').getAttribute('aria-label')).toContain('Next turn');
 expect(await page.locator('.modelSettingsNextTurn').count()).toBe(0);
 await page.locator('#prompt').fill('plain native input'); await page.locator('#primaryButton').click();
 // Check the first actionable frame, not just the settled compact layout.
 await page.locator('#stopButton').waitFor({ state: 'visible' });
 const launcherClear = await page.evaluate(() => {
   const stop = document.querySelector('#stopButton')!.getBoundingClientRect();
   const fab = document.querySelector('.actionLauncherToggle')!.getBoundingClientRect();
   return fab.left >= stop.right || fab.bottom <= stop.top || fab.top >= stop.bottom || fab.right <= stop.left;
 });
 expect(launcherClear).toBe(true);
 await expect.poll(async () => JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'web/pi-web-native-bindings.json'), 'utf8')).bindings.find((b: any) => b.id === nativeId)?.draft).toBe(false);
 binding = JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'web/pi-web-native-bindings.json'), 'utf8')).bindings.find((b: any) => b.id === nativeId);
 const peer = await peerForThread(root, binding.nativeSession.sessionId), turn = await acceptedTurn(peer);
 await expect.poll(() => page.locator('#modelSettingsButton').getAttribute('aria-label')).not.toContain('Next turn');
 expect((await json(app.origin, `/api/state?sessionId=${nativeId}`)).model.id).toBe('selected-model');
 await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...turn, item: { id: 'stream-item', type: 'agentMessage', text: '' } } } });
 await controlPeer(peer, { action: 'emit', message: { method: 'item/agentMessage/delta', params: { ...turn, itemId: 'stream-item', delta: 'Actual app native streaming text' } } });
 await expect.poll(() => page.locator('#messages').innerText()).toContain('Actual app native streaming text');
 await controlPeer(peer, { action: 'emit', message: { id: 'owned-approval', method: 'item/commandExecution/requestApproval', params: { ...turn, itemId: 'command-approval', command: 'printf approved-once', cwd: join(root, 'workspace') } } });
 await page.getByRole('button', { name: 'Decline action', exact: true }).waitFor();
 const pending = await json(app.origin, `/api/interactions?sessionId=${nativeId}`), requestId = pending.interactions[0].id;
 const foreign = await fetch(app.origin + '/api/interactions/respond', { method: 'POST', headers: { ...headers, origin: app.origin }, body: JSON.stringify({ sessionId: pi.sessionId, id: requestId, choiceID: 'accept' }) }); expect(foreign.status).toBe(404);
 await page.getByRole('button', { name: 'Decline action', exact: true }).click();
 await waitObserved(peer, r => r.direction === 'client' && r.message.id === 'owned-approval' && r.message.result?.decision === 'decline');
 if (process.env.PI_WEB_CAPTURE_HARNESS === '1') { await mkdir(resolve('.pi/web/artifacts/native-harness'), { recursive: true }); await page.screenshot({ path: resolve('.pi/web/artifacts/native-harness/normal-app.png'), fullPage: true }); }
 const stale = await fetch(app.origin + '/api/abort', { method: 'POST', headers: { ...headers, origin: app.origin }, body: JSON.stringify({ sessionId: nativeId, expectedExecutionId: 'stale' }) }); expect(stale.status).toBe(409);
 expect((await readObserved(peer)).filter(r => r.direction === 'client' && r.message.method === 'turn/interrupt')).toHaveLength(0);
 await page.locator('#stopButton').click();
 await waitObserved(peer, r => r.direction === 'client' && r.message.method === 'turn/interrupt' && r.message.params.turnId === turn.turnId);
 expect((await json(app.origin, `/api/state?sessionId=${nativeId}`)).isStreaming).toBe(true); // interrupt acknowledgement is not settlement
 await controlPeer(peer, { action: 'complete' });
 await expect.poll(async () => (await json(app.origin, `/api/state?sessionId=${nativeId}`)).isStreaming).toBe(false);
 await expect.poll(() => page.locator('#messages').innerText()).toContain('persisted controlled assistant');
 // Native rewind remains a driver capability, not an exposed Edit action.
 expect(await page.getByRole('button', { name: 'Edit message from here', exact: true }).count()).toBe(0);
 expect(await page.locator('.composerEditNotice').count()).toBe(0);
 const transcript = await json(app.origin, `/api/messages?sessionId=${nativeId}`);
 expect(transcript.editTargets).toBeUndefined();
 expect(transcript.messages.every((row: Record<string, unknown>) => row.editTarget === undefined)).toBe(true);
 const replacement = { sessionId: nativeId, clientMessageId: 'unavailable-edit', message: 'must not replace', editTarget: { sessionId: nativeId, reference: 'stale' } };
 for (const [path, status] of [['/api/prompt/edit', 404], ['/api/prompt', 409]] as const) {
  const refused = await fetch(app.origin + path, { method: 'POST', headers: { ...headers, origin: app.origin }, body: JSON.stringify(replacement) });
  expect(refused.status).toBe(status);
 }
 expect(await json(app.origin, `/api/messages?sessionId=${nativeId}`)).toEqual(transcript);
 expect((await readObserved(peer)).filter(r => r.direction === 'client' && r.message.method === 'thread/revert')).toHaveLength(0);
 // Normal picker routes back to Pi without changing native identity or falling back.
 await openLauncherAction(page, 'New session');
 await page.locator('#sessionAgents').waitFor({ state: 'visible' });
 const nativeDraftId = new URL(page.url()).searchParams.get('sessionId');
 await page.locator('[data-agent="pi"]').click();
 await expect.poll(async () => new URL(page.url()).searchParams.get('sessionId')).not.toBe(nativeDraftId);
 const piAgain = new URL(page.url()).searchParams.get('sessionId')!;
 expect((await json(app.origin, `/api/state?sessionId=${piAgain}`)).capabilities.harness).toBe('pi');
 await app.stop(); const cold = await host(root, Number(new URL(app.origin).port));
 const reopened = await json(cold.origin, '/api/sessions/open', { sessionId: nativeId }); expect(reopened.sessionId).toBe(nativeId); expect(reopened.capabilities.harness).toBe('codex');
 const history = await json(cold.origin, `/api/messages?sessionId=${nativeId}`); expect(history.messages.map((m: any) => m.text).join('\n')).toContain('persisted controlled assistant');
 const resumed = await peerForThread(root, binding.nativeSession.sessionId); expect((await readObserved(resumed)).filter(r => r.direction === 'client' && r.message.method === 'turn/start')).toHaveLength(0);
 await cold.stop();
}, 45_000);
