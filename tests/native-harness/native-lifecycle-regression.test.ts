import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import { assistantParts, transcriptRuntimeState } from '../../server/shared/transcriptPresentation.js';
import { toolErrorPresentation } from '../../server/shared/errorPresentation.js';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { chromium, expect as browserExpect } from '@playwright/test';
import { ScriptedHost } from '../fixtures/scriptedHost.js';
import { gate, text } from '../fixtures/scriptedModel.js';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'native-lifecycle-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { HOME: root, PI_WEB_CODEX_PEER_DIR: root } });
 let handle!: SessionHandle; const create = adapter.create.bind(adapter);
 vi.spyOn(adapter, 'create').mockImplementation(async input => { handle = await create(input); return handle; });
 const file = join(root, 'bindings.json'), registry = new HarnessRegistry([adapter], file); await registry.initialize(); cleanup.push(() => registry.dispose());
 const session = await registry.create('codex', root);
 return { root, adapter, registry, session, handle, file };
}
it('native ordered content keeps thinking out of prose and renders an empty tool error without its JSON envelope', async () => {
 const f = await fixture();
 vi.spyOn(f.handle, 'messages').mockResolvedValue([{ role: 'assistant', id: 'native-message', text: '', isError: false, status: 'completed', parts: [
  { type: 'text', id: 'before', text: 'Before tool' }, { type: 'thinking', id: 'reasoning', text: 'Private reasoning' },
  { type: 'toolCall', id: 'part-id', toolCallId: 'actual-call', toolName: 'native-tool', args: { path: '/example' }, status: 'error', result: { isError: true, parts: [] } },
  { type: 'text', id: 'after', text: 'Actual final response' },
 ] }]);
 const rows = await f.registry.messages(f.session.sessionId);
 expect(rows[0].text).toBe('Before tool\nActual final response');
 expect(assistantParts(rows[0]).map(part => part.kind)).toEqual(['text', 'thinking', 'tool', 'text']);
 const call = assistantParts(rows[0]).find(part => part.kind === 'tool'); expect(call?.kind === 'tool' && call.call.id).toBe('actual-call');
 expect(toolErrorPresentation(rows[1]).title).toBe('Tool failed without returning output.');
 expect(toolErrorPresentation(rows[1]).title).not.toContain('toolResult');
 expect(toolErrorPresentation(rows[1]).technicalDetails).toBe('Tool failed without returning output.');
 expect(transcriptRuntimeState(rows)).toEqual({}); // final prose followed the actual native tool call
});
it('Pi rehydrates an SDK partial and continues into that same bubble after reconnect', async () => {
 const app = await ScriptedHost.start(); cleanup.push(() => app.close());
 const id = await app.create({ turns: [[text('Live prefix'), gate('tail'), text(' continued'), gate('finish'), text(' end')]] });
 const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: app.browserHeaders, serviceWorkers: 'block' });

 await page.goto(`${app.origin}/?sessionId=${id}`); await browserExpect(page.locator('#connectionStatus')).toBeHidden();
 await page.locator('#prompt').fill('continue after reconnect'); await page.locator('#primaryButton').click(); await app.wait('hold', id);
 await browserExpect(page.locator('#messages')).toContainText('Live prefix');
 await browserExpect(page.locator('#messages .message.user')).toHaveCount(1); // Browser owns echo correlation before a history refresh can mask duplication.
 await page.reload();
 await browserExpect(page.locator('#messages')).toContainText('Live prefix'); app.release('tail');
 await browserExpect(page.locator('#messages .message.assistant')).toHaveCount(1);
 await browserExpect(page.locator('#messages .message.assistant')).toContainText('Live prefix continued');
 app.release('finish'); await app.idle(id);
 await browserExpect(page.locator('#messages .message.assistant')).toHaveCount(1);
 await browserExpect(page.locator('#messages .message.assistant')).toContainText('Live prefix continued end');
}, 30_000);
it('normal-app native status avoids Pi require and unsupported history controls stay absent', async () => {
 const app = await startAntigravityHostApp(); cleanup.push(app.stop);
 const initial = (await app.request('/api/state')).body.sessionId;
 const created = await app.request('/api/sessions/new', { sessionId: initial, cwd: app.cwd, harnessId: 'codex' });
 expect(created.status).toBe(200); const id = created.body.sessionId;
 const idle = await app.request(`/api/sessions/${id}/status`); expect(idle.status).toBe(200); expect(idle.body.state).toBe('idle'); expect(idle.body.settled).toBe(true);
 const prompt = await app.request('/api/prompt', { sessionId: id, message: 'status observation', clientMessageId: 'status-first', creationRevision: created.body.creationRevision });
 expect(prompt.status).toBe(200);
 const running = await app.request(`/api/sessions/${id}/status`); expect(running.status).toBe(200); expect(running.body.state).toBe('running'); expect(running.body.settled).toBe(false);
 const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
 const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' }, serviceWorkers: 'block' });
 await page.goto(`${app.origin}/?sessionId=${id}`); await browserExpect(page.locator('#messages')).toContainText('status observation');
 await browserExpect(page.locator('#conversationTreeButton')).toBeHidden(); await browserExpect(page.locator('#conversationTreeButton')).toBeDisabled();
 await browserExpect(page.locator('.messageActionButton[data-menu-label="Edit"]')).toHaveCount(0);
 await browserExpect(page.locator('.messageActionButton[data-menu-label="Rerun"]')).toHaveCount(0);
 await browserExpect(page.locator('.messageActionButton[data-menu-label="Copy link"]')).toHaveCount(0);
 await browserExpect(page.locator('#messages .message.user .messageActionButton[data-menu-label="Copy"]')).toHaveCount(1);
 await page.getByRole('button', { name: 'Open session actions', exact: true }).click();
 await browserExpect(page.locator('.actionLauncherMenu')).not.toContainText('Conversation tree');
}, 30_000);
it('native tool-only completion does not borrow Pi incomplete inference; Pi behavior is unchanged', () => {
 const rows = [{ role: 'toolResult', toolName: 'native-tool', toolCallId: 'call' }];
 expect(transcriptRuntimeState(rows).incomplete?.reason).toBe('toolResult');
 expect(transcriptRuntimeState(rows, { streaming: false, retrying: false, settled: true, inferIncomplete: false })).toEqual({});
});
it('status observes native activity/unavailability without starting cold native ownership', async () => {
 const f = await fixture(); expect(f.registry.settlementRuntime(f.session.sessionId)?.isRunning).toBe(false);
 const snapshot = f.handle.state(), state = vi.spyOn(f.handle, 'state');
 state.mockReturnValue({ ...snapshot, phase: 'running' }); expect(f.registry.settlementRuntime(f.session.sessionId)?.isRunning).toBe(true);
 state.mockReturnValue({ ...snapshot, phase: 'unavailable' }); expect(f.registry.settlementRuntime(f.session.sessionId)).toBeUndefined();
 const cold = new HarnessRegistry([f.adapter], f.file); await cold.initialize(); cleanup.push(() => cold.dispose()); const open = vi.spyOn(f.adapter, 'open');
 expect(cold.settlementRuntime(f.session.sessionId)).toBeUndefined(); expect(open).not.toHaveBeenCalled();
});
