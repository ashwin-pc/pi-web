import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { acceptedTurn, controlPeer, peerForThread, readObserved } from './fixtures/codex-peer-control.js';
import { reusableEmptySession } from '../../src/sessions/newSession.js';
import type { AppState } from '../../src/app/types.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'pi-harness-registry-')); cleanups.push(() => rm(root, { recursive: true, force: true }));
 const adapter = createCodexAdapter({ registrationId: 'third', command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { HOME: root, PI_WEB_CODEX_PEER_DIR: root } });
 const file = join(root, 'bindings.json'), registry = new HarnessRegistry([adapter], file); await registry.initialize(); cleanups.push(() => registry.dispose()); return { root, adapter, registry, file };
}
it('supports a third registered adapter with persistent owner identity and no Pi-specific dispatch', async () => {
 const f = await fixture(), session = await f.registry.create('third', f.root); expect(session.capabilities.harness).toBe('third'); expect(session.harnessId).toBe('third'); expect(f.registry.identity(session.sessionId).sessionFile).toBe(`native:${session.sessionId}`);
 await f.registry.dispose(); const cold = new HarnessRegistry([f.adapter], f.file); await cold.initialize(); cleanups.push(() => cold.dispose()); const reopened = await cold.open(session.sessionId); expect(reopened.harnessId).toBe('third'); expect(reopened.capabilities.models).toBe(true); expect(reopened.stats.cost).toBeUndefined(); expect(reopened.stats.tokens).toBeUndefined();
});
it('rejects a driver that substitutes web identity on create before changing any saved bindings', async () => {
 const f = await fixture();
 const create = f.adapter.create.bind(f.adapter);
 f.adapter.create = async input => { const h = await create(input); cleanups.push(() => h.dispose()); return h; };
 const existing = await f.registry.create('third', f.root);
 const before = await readFile(f.file, 'utf8');
 f.adapter.create = input => create({ ...input, sessionId: existing.sessionId });
 await expect(f.registry.create('third', f.root)).rejects.toThrow(/identity/);
 expect(await readFile(f.file, 'utf8')).toBe(before);
});
it('refuses to attach a replacement native thread returned by a driver on reopen', async () => {
 const f = await fixture();
 const existing = await f.registry.create('third', f.root);
 await f.registry.dispose();
 const before = await readFile(f.file, 'utf8');
 const cold = new HarnessRegistry([{ ...f.adapter, open: input => f.adapter.create({ sessionId: input.sessionId, cwd: input.cwd }) }], f.file);
 await cold.initialize(); cleanups.push(() => cold.dispose());
 await expect(cold.open(existing.sessionId)).rejects.toThrow(/identity/);
 expect(await readFile(f.file, 'utf8')).toBe(before);
 expect(cold.runtime(existing.sessionId).loaded).toBe(false);
});
it('retains ownership and refuses reopen when an adapter is absent, without creating another session', async () => {
 const f = await fixture(), session = await f.registry.create('third', f.root); await f.registry.dispose(); const before = await readFile(f.file, 'utf8'); const cold = new HarnessRegistry([], f.file); await cold.initialize(); expect(cold.owns(session.sessionId)).toBe(true); await expect(cold.open(session.sessionId)).rejects.toThrow('no fallback'); expect(await readFile(f.file, 'utf8')).toBe(before);
});
it('retains a local name through cold reopen without renaming the provider thread', async () => {
 const f = await fixture(); const { sessionId } = await f.registry.create('third', f.root);
 await f.registry.rename(sessionId, 'Project notes');
 await f.registry.dispose(); const cold = new HarnessRegistry([f.adapter], f.file); cleanups.push(() => cold.dispose()); await cold.initialize();
 expect(cold.list()).toMatchObject([{ id: sessionId, name: 'Project notes' }]);
 expect(await cold.open(sessionId)).toMatchObject({ sessionTitle: 'Project notes', sessionName: 'Project notes' });
 expect((await cold.rename(sessionId, '')).sessionTitle).not.toBe('Project notes');
});
it.each(['completed', 'interrupted', 'failed'])('guards queued follow-ups and drains only on successful completion (%s)', async status => {
 const f = await fixture(); const { sessionId: id } = await f.registry.create('third', f.root);
 const peer = await peerForThread(f.root, JSON.parse(await readFile(f.file, 'utf8')).bindings[0].nativeSession.sessionId);
 const starts = async () => (await readObserved(peer)).filter(r => r.direction === 'client' && r.message.method === 'turn/start').map(r => r.message.params.input[0].text);
 await f.registry.prompt(id, { message: 'first', attachments: [] });
 const active = (await f.registry.state(id)).activeExecution!.id;
 const queued = { message: 'second', mode: 'followUp', attachments: [], clientMessageId: 'second', expectedExecutionId: active };
 await expect(f.registry.prompt(id, { ...queued, expectedExecutionId: 'stale' })).rejects.toThrow();
 await expect(f.registry.prompt(id, { ...queued, mode: 'steer' })).rejects.toThrow();
 await f.registry.prompt(id, queued); await f.registry.prompt(id, queued);
 await f.registry.prompt(id, { ...queued, message: 'third', clientMessageId: 'third' });
 expect((await f.registry.state(id)).queue?.followUp).toEqual(['second', 'third']);
 expect(f.registry.runtime(id).pendingMessageCount).toBe(2);
 expect(await starts()).toEqual(['first']);
 if (status === 'interrupted') await f.registry.stop(id, active);
 await controlPeer(peer, { action: 'complete', status });
 if (status === 'completed') {
  await expect.poll(starts).toEqual(['first', 'second']);
  await controlPeer(peer, { action: 'complete', status });
  await expect.poll(starts).toEqual(['first', 'second', 'third']);
  await controlPeer(peer, { action: 'complete', status });
 }
 await expect.poll(() => f.registry.runtime(id).isRunning).toBe(false);
 expect((await f.registry.state(id)).queue?.followUp).toEqual([]);
 await expect(f.registry.prompt(id, queued)).rejects.toThrow();
 expect(await starts()).toEqual(status === 'completed' ? ['first', 'second', 'third'] : ['first']);
});
it('keeps a read-classified command and its original arguments while running and after completion', async () => {
 const { registry, root, file } = await fixture();
 const { sessionId } = await registry.create('third', root);
 await registry.prompt(sessionId, { message: 'read', attachments: [] });
 const peer = await peerForThread(root, JSON.parse(await readFile(file, 'utf8')).bindings[0].nativeSession.sessionId);
 const turn = await acceptedTurn(peer);
 const command = 'cat shared-tool.txt';
 const base = { id: 'item-read', type: 'commandExecution', command, cwd: root,
  commandActions: [{ type: 'read', name: 'shared-tool.txt', path: 'shared-tool.txt', command }] };
 const call = { toolName: 'command', args: { command, cwd: root } };
 for (const completed of [false, true]) {
  const item = { ...base, ...(completed ? { status: 'completed', aggregatedOutput: 'The file', exitCode: 0 } : { status: 'inProgress' }) };
  await controlPeer(peer, { action: 'emit', message: { method: completed ? 'item/completed' : 'item/started', params: { ...turn, item } } });
  await expect.poll(async () => (await registry.messages(sessionId)).at(-1)?.role).toBe(completed ? 'toolResult' : 'assistant');
  const messages = await registry.messages(sessionId);
  expect(messages.at(completed ? -2 : -1)).toMatchObject({ content: [call], toolCalls: [call] });
  if (completed) expect(messages.at(-1)).toMatchObject({ toolName: call.toolName, toolArgs: call.args, text: 'The file' });
 }
});
it('preserves legacy replacement evidence without treating it as an ordinary-send receipt', async () => {
 const f = await fixture(), { sessionId } = await f.registry.create('third', f.root);
 await f.registry.dispose();
 const saved = JSON.parse(await readFile(f.file, 'utf8'));
 const binding = saved.bindings.find((row: { id: string }) => row.id === sessionId);
 binding.admissions = { 'legacy-edit': 'accepted' };
 binding.editReceipts = { 'legacy-edit': 'a'.repeat(64) };
 await writeFile(f.file, JSON.stringify(saved));
 const cold = new HarnessRegistry([f.adapter], f.file); cleanups.push(() => cold.dispose()); await cold.initialize();
 await expect(cold.prompt(sessionId, { message: 'not a replacement', attachments: [], clientMessageId: 'legacy-edit' })).rejects.toThrow(/unavailable earlier-message replacement/);
 await cold.rename(sessionId, 'Legacy evidence retained');
 expect(JSON.parse(await readFile(f.file, 'utf8')).bindings[0].editReceipts).toEqual(binding.editReceipts);
 binding.editReceipts['legacy-edit'] = 'invalid';
 await writeFile(f.file, JSON.stringify(saved));
 await expect(new HarnessRegistry([f.adapter], f.file).initialize()).rejects.toThrow(/Invalid legacy edit receipt/);
});
it('rejects corrupt bindings instead of silently losing owner identity', async () => {
 const f = await fixture(); await writeFile(f.file, JSON.stringify({ version: 1, bindings: [{ id: 'not-a-web-id' }] })); await expect(new HarnessRegistry([], f.file).initialize()).rejects.toThrow('Invalid');
});
it('empty-session reuse cannot cross harness identity, including explicit cold listing identities', () => {
 const pi = { id: 'pi-empty', cwd: '/workspace', stats: { conversationMessages: 0 }, runtime: { isRunning: false } }, third = { ...pi, id: 'third-empty', harnessId: 'third' };
 const state = { currentSessionId: pi.id, sessionsById: { [pi.id]: pi, [third.id]: third }, lanes: [{ sessionId: third.id, lane: 'pinned' }], sessionOrigins: [] } as unknown as AppState;
 expect(reusableEmptySession(state, '/workspace', () => false, 'pinned', 'third')?.id).toBe(third.id); expect(reusableEmptySession(state, '/workspace', () => false, 'pinned')?.id).toBe(pi.id);
});
