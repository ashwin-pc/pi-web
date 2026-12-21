import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { PreparedDrafts } from '../../server/session/preparedDrafts.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import { AcpTransport } from '../../examples/pi-web-harnesses/antigravity/transport.js';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import { object } from '../../examples/pi-web-harnesses/antigravity/protocol.js';
import { antigravityPeerPath, commandAntigravityPeer, readAntigravityPeerJournal, waitAntigravityPeerReady, waitAntigravityPeerJournal } from './fixtures/antigravityPeerControl.js';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const stop of cleanup.splice(0).reverse()) await stop(); });
async function fixture(mode = 'ack', limits: { preparedDraftIdleMs?: number; maxPreparedDrafts?: number } = {}, extraArgs: string[] = []) {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'prepared-ag-'))), cwd = join(root, 'work'), peers = join(root, 'peers');
 await mkdir(cwd); await mkdir(peers); cleanup.push(() => rm(root, { recursive: true, force: true }));
 const adapter = createAntigravityAdapter({ command: process.execPath, args: [antigravityPeerPath, `--control-dir=${peers}`, '--mode=controlHold', ...(mode ? [`--model-options=${mode}`] : []), ...extraArgs], geminiDir: join(root, 'profile'), requestTimeoutMs: 500 });
 const file = join(root, 'bindings.json'), registry = new HarnessRegistry([adapter], file, limits); await registry.initialize(); cleanup.push(() => registry.dispose());
 const draft = await registry.createDraft('antigravity', cwd);
 return { root, cwd, peers, adapter, file, registry, draft };
}
async function methods(directory: string) { return (await readAntigravityPeerJournal(directory)).filter(row => row.event === 'frame_received').map(row => object(row.frame)?.method); }
it('unconfirmed retirement retains a bounded physical slot and blocks replacements', async () => {
 const drafts = new PreparedDrafts(10, 1), dispose = vi.fn(async () => { throw new Error('unknown retirement'); });
 const handle = { dispose, retirementConfirmed: () => false, nativeOwnershipUnconfirmed: vi.fn() } as unknown as SessionHandle;
 await drafts.acquire('first', 'scope', async () => handle); drafts.idle('first');
 await expect(drafts.release('first')).rejects.toThrow(/unconfirmed/); drafts.idle('first'); expect(drafts.peek('first')?.retirementUnconfirmed).toBe(true);
 const replacement = vi.fn(async () => handle);
 await expect(drafts.acquire('second', 'scope', replacement)).rejects.toThrow(/busy/);
 await expect(drafts.acquire('first', 'scope', replacement)).rejects.toThrow(/unconfirmed/);
 expect(replacement).not.toHaveBeenCalled(); await drafts.dispose(); expect(dispose).toHaveBeenCalledOnce();
});
it('failed initial setup cannot keep spawning after its process retirement becomes uncertain', async () => {
 const f = await fixture('ack', {}, ['--protocol-version=2']);
 const dispose = AcpTransport.prototype.dispose; let faulted: AcpTransport | undefined;
 const fault = vi.spyOn(AcpTransport.prototype, 'dispose').mockImplementationOnce(async function (this: AcpTransport) { faulted = this; await dispose.call(this); this.reaped = false; throw new Error('synthetic retirement unconfirmed'); });
 try {
  await expect(f.registry.prepareModels(f.draft.sessionId, 0)).rejects.toThrow(/unconfirmed/);
  fault.mockRestore();
  await expect(f.registry.prepareModels(f.draft.sessionId, 0)).rejects.toThrow(/retirement is unconfirmed/);
  expect(await readdir(join(f.peers, 'peers'))).toHaveLength(1);
 } finally { fault.mockRestore(); if (faulted) { faulted.reaped = true; await dispose.call(faulted); } }
});
it('explicit setup retains the exact native identity, ACKs before first prompt, and admits a repeated client once', async () => {
 const f = await fixture();
 expect((await f.registry.models(f.draft.sessionId)).models).toEqual([]); expect(await readdir(f.peers)).toEqual([]);
 await f.registry.prepareModels(f.draft.sessionId, 0); const peer = await waitAntigravityPeerReady(f.peers);
 await f.registry.prepareModels(f.draft.sessionId, 0);
 const selected = await f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 0);
 expect(f.registry.isCurrentDraftState(f.draft)).toBe(false); expect(f.registry.isCurrentDraftState(selected)).toBe(true);
 expect(selected.isCreationDraft).toBe(true); expect(selected.model?.id).toBe('synthetic-model-b'); expect(selected.pendingModel).toBeNull();
 expect(await methods(peer.directory)).not.toContain('session/prompt'); expect((await methods(peer.directory)).filter(method => method === 'session/new')).toHaveLength(1);
 const input = { message: 'real first message', attachments: [], clientMessageId: 'first-once', creationRevision: selected.creationRevision };
 await Promise.all([f.registry.prompt(f.draft.sessionId, input), f.registry.prompt(f.draft.sessionId, input)]);
 await waitAntigravityPeerJournal(peer.directory, row => row.event === 'prompt_received');
 const frames = await methods(peer.directory); expect(frames.filter(method => method === 'session/prompt')).toHaveLength(1);
 expect(frames.indexOf('session/set_config_option')).toBeLessThan(frames.indexOf('session/prompt'));
 const stored = JSON.parse(await readFile(f.file, 'utf8')); expect(stored.bindings[0].nativeSession.sessionId).toBe(`synthetic-acp-${peer.pid}`); expect(stored.drafts).toBeUndefined();
 expect(await readdir(join(f.peers, 'peers'))).toHaveLength(1); expect(f.registry.isCurrentDraftState(selected)).toBe(false);
 await expect(f.registry.cancelPreparation(f.draft.sessionId, selected.creationRevision!)).rejects.toThrow(/admission/);
});
it('two unsubmitted drafts keep separate native IDs and ACKs, and cancelling one cannot reap the other', async () => {
 const f = await fixture(); await f.registry.prepareModels(f.draft.sessionId, 0); const first = await waitAntigravityPeerReady(f.peers);
 await f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 0);
 const other = await f.registry.createDraft('antigravity', f.cwd); await f.registry.prepareModels(other.sessionId, 0); const second = await waitAntigravityPeerReady(f.peers, { excludePids: [first.pid] });
 expect((await f.registry.models(other.sessionId)).current?.id).toBe('synthetic-model-a');
 await f.registry.setModel(other.sessionId, 'antigravity', 'synthetic-model-a', undefined, 0);
 expect((await f.registry.models(f.draft.sessionId)).current?.id).toBe('synthetic-model-b');
 await f.registry.cancelPreparation(f.draft.sessionId, 1); await waitAntigravityPeerJournal(first.directory, row => row.event === 'session_closed');
 expect((await f.registry.models(other.sessionId)).current?.id).toBe('synthetic-model-a'); expect((await readAntigravityPeerJournal(second.directory)).some(row => row.event === 'session_closed')).toBe(false);
 expect(await methods(first.directory)).not.toContain('session/prompt'); expect(await methods(second.directory)).not.toContain('session/prompt');
});
it('cwd changes close old preparation, reject stale model/setup revisions and reapply explicit intent', async () => {
 const f = await fixture(); await f.registry.prepareModels(f.draft.sessionId, 0); const first = await waitAntigravityPeerReady(f.peers);
 await f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 0);
 const cwd = join(f.root, 'other'); await mkdir(cwd); const next = await f.registry.configureDraft(f.draft.sessionId, 'antigravity', cwd, 1);
 await waitAntigravityPeerJournal(first.directory, row => row.event === 'session_closed');
 await expect(f.registry.prepareModels(f.draft.sessionId, 0)).rejects.toThrow(/changed/);
 await expect(f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-a', undefined, 1)).rejects.toThrow(/changed/);
 expect(await readdir(join(f.peers, 'peers'))).toHaveLength(1);
 const restored = await f.registry.prepareModels(f.draft.sessionId, next.creationRevision!);
 const second = await waitAntigravityPeerReady(f.peers, { excludePids: [first.pid] });
 expect(restored.model?.id).toBe('synthetic-model-b');
 expect((await readAntigravityPeerJournal(second.directory)).find(row => row.event === 'session_new')?.cwd).toBe(cwd);
 expect(await methods(first.directory)).not.toContain('session/prompt'); expect(await methods(second.directory)).not.toContain('session/prompt');
 await f.registry.discardDraft(f.draft.sessionId); await waitAntigravityPeerJournal(second.directory, row => row.event === 'session_closed');
});
it('idle/count eviction and cold reload preserve explicit choice without resuming an abandoned native session', async () => {
 const f = await fixture('ack', { maxPreparedDrafts: 1 }); await f.registry.prepareModels(f.draft.sessionId, 0); const first = await waitAntigravityPeerReady(f.peers);
 await f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 0);
 const other = await f.registry.createDraft('antigravity', f.cwd); await f.registry.prepareModels(other.sessionId, 0);
 await waitAntigravityPeerJournal(first.directory, row => row.event === 'session_closed');
 expect((await f.registry.models(f.draft.sessionId)).models).toEqual([]);
 await f.registry.dispose();
 const cold = new HarnessRegistry([f.adapter], f.file, { preparedDraftIdleMs: 100 }); await cold.initialize(); cleanup.push(() => cold.dispose());
 const before = await readdir(join(f.peers, 'peers')); expect((await cold.open(f.draft.sessionId)).pendingModel?.id).toBe('synthetic-model-b'); expect(await readdir(join(f.peers, 'peers'))).toEqual(before);
 const state = await cold.prepareModels(f.draft.sessionId, 1); expect(state.model?.id).toBe('synthetic-model-b');
 const latest = await waitAntigravityPeerReady(f.peers, { excludePids: before.map(Number) });
 await waitAntigravityPeerJournal(latest.directory, row => row.event === 'session_closed');
 expect((await cold.models(f.draft.sessionId)).pendingModel?.id).toBe('synthetic-model-b'); expect(await methods(latest.directory)).not.toContain('session/prompt');
});
it('missing catalog and uncertain/rejected ACK never fabricate availability or send a prompt', async () => {
 const missing = await fixture(''); await expect(missing.registry.prepareModels(missing.draft.sessionId, 0)).rejects.toThrow(/catalog/);
 const missingPeer = await waitAntigravityPeerReady(missing.peers); await waitAntigravityPeerJournal(missingPeer.directory, row => row.event === 'session_closed');
 expect((await missing.registry.models(missing.draft.sessionId)).models).toEqual([]); expect(await methods(missingPeer.directory)).not.toContain('session/prompt');
 const held = await fixture('hold'); await held.registry.prepareModels(held.draft.sessionId, 0); const peer = await waitAntigravityPeerReady(held.peers);
 await expect(held.registry.setModel(held.draft.sessionId, 'antigravity', 'invented', undefined, 0)).rejects.toThrow(/authoritative/);
 expect((await held.registry.state(held.draft.sessionId)).modelSelectionInvalid).toBe(true);
 await expect(held.registry.prompt(held.draft.sessionId, { message: 'no default fallback', attachments: [], clientMessageId: 'invalid-model', creationRevision: 1 })).rejects.toThrow(/unavailable/);
 await expect(held.registry.setModel(held.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 1)).rejects.toThrow();
 const state = await held.registry.state(held.draft.sessionId); expect(state.isCreationDraft).toBe(true); expect(state.modelSelectionInvalid).toBe(true); expect(state.creationRevision).toBe(2);
 expect((await held.registry.models(held.draft.sessionId)).pendingModel?.id).toBe('synthetic-model-b');
 expect(await methods(peer.directory)).not.toContain('session/prompt');
 const stored = JSON.parse(await readFile(held.file, 'utf8')); expect(stored.drafts[0].admissions).toEqual({});
});
it('a disappeared explicit model blocks first send and stays recoverable through an advertised choice', async () => {
 const f = await fixture(); await f.registry.prepareModels(f.draft.sessionId, 0); const peer = await waitAntigravityPeerReady(f.peers);
 await f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 0);
 await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: 'synthetic-model-a', options: [{ value: 'synthetic-model-a', name: 'Model A' }] }] } });
 await expect.poll(async () => (await f.registry.models(f.draft.sessionId)).models.length).toBe(1);
 const invalid = await f.registry.prepareModels(f.draft.sessionId, 1); expect(invalid.modelSelectionInvalid).toBe(true); expect(invalid.pendingModel?.id).toBe('synthetic-model-b');
 await expect(f.registry.prompt(f.draft.sessionId, { message: 'must not fall back', attachments: [], clientMessageId: 'blocked', creationRevision: 1 })).rejects.toThrow(/unavailable/);
 expect((await f.registry.state(f.draft.sessionId)).creationLocked).toBe(false);
 const repaired = await f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-a', undefined, 1); expect(repaired.modelSelectionInvalid).toBe(false); expect(repaired.creationRevision).toBe(2);
 expect(await methods(peer.directory)).not.toContain('session/prompt');
});
it('explicit cancellation reaps an in-flight model ACK but retains the chosen intent', async () => {
 const f = await fixture('hold'); await f.registry.prepareModels(f.draft.sessionId, 0); const peer = await waitAntigravityPeerReady(f.peers);
 const selection = f.registry.setModel(f.draft.sessionId, 'antigravity', 'synthetic-model-b', undefined, 0).catch(error => error);
 await waitAntigravityPeerJournal(peer.directory, row => row.event === 'frame_received' && object(row.frame)?.method === 'session/set_config_option');
 const cancelled = await f.registry.cancelPreparation(f.draft.sessionId, 1); expect(await selection).toBeInstanceOf(Error);
 expect(cancelled.isCreationDraft).toBe(true); expect(cancelled.pendingModel?.id).toBe('synthetic-model-b'); expect(cancelled.creationLocked).toBe(false);
 await waitAntigravityPeerJournal(peer.directory, row => row.event === 'session_closed'); expect(await methods(peer.directory)).not.toContain('session/prompt');
});
it('cancelled late setup is disposed instead of attaching to a changed draft', async () => {
 const f = await fixture(); const real = f.adapter.prepareDraft!.bind(f.adapter);
 let release!: () => void, entered!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
 vi.spyOn(f.adapter, 'prepareDraft').mockImplementation(async input => { entered(); await gate; return real({ ...input, signal: undefined }); });
 const setup = f.registry.prepareModels(f.draft.sessionId, 0); const outcome = setup.catch(error => error); await started;
 const changed = f.registry.configureDraft(f.draft.sessionId, 'antigravity', f.cwd, 0); release();
 expect(await outcome).toBeInstanceOf(Error); expect((await changed).creationRevision).toBe(1);
 const peer = await waitAntigravityPeerReady(f.peers); await waitAntigravityPeerJournal(peer.directory, row => row.event === 'session_closed');
 expect((await f.registry.models(f.draft.sessionId)).models).toEqual([]); expect(await methods(peer.directory)).not.toContain('session/prompt');
});
