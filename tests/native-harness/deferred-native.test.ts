import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { createCodexAdapter } from '../../harnesses/codex/index.js';
import { controlPeer, peerForThread, readObserved } from './fixtures/codex-peer-control.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(extra: NodeJS.ProcessEnv = {}) {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'deferred-native-'))); cleanups.push(() => rm(root, { recursive: true, force: true }));
 const folder = join(root, 'chosen'); await mkdir(folder);
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { HOME: root, PI_WEB_CODEX_PEER_DIR: root, ...extra } });
 const file = join(root, 'bindings.json'), registry = new HarnessRegistry([adapter], file); await registry.initialize(); cleanups.push(() => registry.dispose());
 const requests = async (method: string) => (await Promise.all((await readdir(join(root, 'peers')).catch(() => [])).map(async pid => { const directory = join(root, 'peers', pid); return readObserved({ pid: Number(pid), directory }); }))).flat().filter(r => r.direction === 'client' && r.message.method === method);
 return { root, folder, file, adapter, registry, requests };
}
it('keeps the effective workspace model and effort together through an untouched first send', async () => {
  const f = await fixture({
    PI_WEB_CODEX_PEER_ALT_MODEL: '1',
    PI_WEB_CODEX_GUIDANCE_CONFIG: JSON.stringify({ config: { model: 'alternate-model', model_reasoning_effort: 'medium' }, origins: {} }),
  });
  const { sessionId, creationRevision } = await f.registry.createDraft('codex', f.folder);
  const preview = await f.registry.models(sessionId);
  expect(preview.current).toMatchObject({ provider: 'codex', id: 'alternate-model', name: 'Alternate model', defaultThinkingLevel: 'low' });
  expect(preview.thinkingLevel).toBe('medium');
  expect(await f.requests('thread/start')).toEqual([]);
  await f.registry.prompt(sessionId, { message: 'first', attachments: [], clientMessageId: 'first', creationRevision });
  const observed = await f.registry.state(sessionId);
  expect(observed.model).toMatchObject({ provider: preview.current!.provider, id: preview.current!.id, name: preview.current!.name });
  expect(observed.thinkingLevel).toBe(preview.thinkingLevel);
  const turns = await f.requests('turn/start');
  expect(turns).toHaveLength(1);
  expect(turns[0].message.params).not.toHaveProperty('model');
  expect(turns[0].message.params).not.toHaveProperty('effort');
});
it('empty configuration/catalog create zero native threads; first submit uses exact cwd/model once across double send and reload', async () => {
 const f = await fixture(); const empty = await f.registry.createDraft('codex', f.root);
 expect(empty.isCreationDraft).toBe(true); expect(empty.model).toBeUndefined(); expect(await f.requests('thread/start')).toHaveLength(0);
 const stored = JSON.parse(await readFile(f.file, 'utf8')); expect(stored.bindings).toEqual([]); expect(stored.drafts[0].id).toBe(empty.sessionId); // old native readers ignore additive drafts, not fail on missing native IDs
 const catalog = await f.registry.models(empty.sessionId); expect(catalog.models.some(m => m.id === 'selected-model')).toBe(true);
 const selected = await f.registry.setModel(empty.sessionId, 'codex', 'selected-model');
 const configured = await f.registry.configureDraft(empty.sessionId, 'codex', f.folder, selected.creationRevision);
 expect(configured.pendingModel?.id).toBe('selected-model'); expect(configured.cwd).toBe(f.folder);
 expect(await f.requests('thread/start')).toHaveLength(0); expect(await f.requests('turn/start')).toHaveLength(0);
 const input = { message: 'one admission', attachments: [], clientMessageId: '__proto__', creationRevision: configured.creationRevision };
 await expect(f.registry.prompt(empty.sessionId, { ...input, creationRevision: 0 })).rejects.toThrow('configuration changed');
 await Promise.all([f.registry.prompt(empty.sessionId, input), f.registry.prompt(empty.sessionId, input)]);
 expect(await f.requests('thread/start')).toHaveLength(1); expect(await f.requests('turn/start')).toHaveLength(1);
 expect((await f.requests('thread/start'))[0].message.params.cwd).toBe(f.folder);
 expect((await f.requests('turn/start'))[0].message.params.model).toBe('selected-model');
 const binding = JSON.parse(await readFile(f.file, 'utf8')).bindings.find((b: any) => b.id === empty.sessionId);
 expect(binding.draft).toBe(false); expect(binding.admissions.__proto__).toBe('accepted');
 const peer = await peerForThread(f.root, binding.nativeSession.sessionId); await controlPeer(peer, { action: 'complete' });
 await expect(f.registry.prompt(empty.sessionId, { ...input, clientMessageId: 'second-first-submit' })).rejects.toThrow('first prompt is already admitted');
 await f.registry.dispose(); const cold = new HarnessRegistry([f.adapter], f.file); await cold.initialize(); cleanups.push(() => cold.dispose());
 await cold.prompt(empty.sessionId, input);
 expect(await f.requests('thread/start')).toHaveLength(1); expect(await f.requests('turn/start')).toHaveLength(1);
 await expect(cold.configureDraft(empty.sessionId, 'codex', f.root)).rejects.toThrow('no longer editable');
});
it('unmaterialized configuration survives cold reopen and safe retirement creates no native session', async () => {
 const f = await fixture(); const empty = await f.registry.createDraft('codex', f.folder);
 const cold = new HarnessRegistry([f.adapter], f.file); await cold.initialize(); cleanups.push(() => cold.dispose());
 expect((await cold.open(empty.sessionId)).isCreationDraft).toBe(true); expect((await cold.state(empty.sessionId)).cwd).toBe(f.folder);
 expect(await f.requests('thread/start')).toHaveLength(0);
 await cold.discardDraft(empty.sessionId); expect(cold.owns(empty.sessionId)).toBe(true); expect(cold.list()).toEqual([]);
 await expect(cold.open(empty.sessionId)).rejects.toThrow('retired'); expect(await f.requests('thread/start')).toHaveLength(0);
});
it('first admission and empty configuration share one ownership fence', async () => {
 const f = await fixture(); const a = await f.registry.createDraft('codex', f.root);
 const first = await Promise.allSettled([f.registry.prompt(a.sessionId, { message: 'once', attachments: [], clientMessageId: 'one', creationRevision: 0 }), f.registry.configureDraft(a.sessionId, 'codex', f.folder, 0)]);
 expect(first.map(r => r.status)).toEqual(['fulfilled', 'rejected']); expect((await f.requests('thread/start'))[0].message.params.cwd).toBe(f.root);
 const other = await fixture(); const b = await other.registry.createDraft('codex', other.root);
 await other.registry.configureDraft(b.sessionId, 'codex', other.folder, 0);
 await expect(other.registry.prompt(b.sessionId, { message: 'stale configuration', attachments: [], clientMessageId: 'one', creationRevision: 0 })).rejects.toThrow('configuration changed');
 expect(await other.requests('thread/start')).toHaveLength(0);
});
it('a refused setup leaves the unsent draft editable across reload without replaying a stale Send', async () => {
 const f = await fixture({ PI_WEB_CODEX_PEER_START_FAILURE: '1' }); const empty = await f.registry.createDraft('codex', f.root);
 const input = { message: 'attempt once', attachments: [], clientMessageId: 'first', creationRevision: empty.creationRevision };
 await expect(f.registry.prompt(empty.sessionId, input)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/configuration blocked/i) });
 expect(await f.requests('thread/start')).toHaveLength(1); expect(await f.requests('turn/start')).toHaveLength(0);
 await f.registry.dispose();
 const cold = new HarnessRegistry([f.adapter], f.file); await cold.initialize(); cleanups.push(() => cold.dispose());
 const draft = await cold.state(empty.sessionId);
 expect(draft).toMatchObject({ isCreationDraft: true, creationLocked: false, creationRevision: 1 });
 expect(draft.creationSubmission).toBeUndefined();
 await expect(cold.prompt(empty.sessionId, input)).rejects.toThrow('configuration changed');
 await expect(cold.configureDraft(empty.sessionId, 'codex', f.folder, draft.creationRevision)).resolves.toMatchObject({ cwd: f.folder });
 await cold.discardDraft(empty.sessionId);
 expect(cold.list()).toEqual([]);
 expect(await f.requests('thread/start')).toHaveLength(1); expect(await f.requests('turn/start')).toHaveLength(0);
});
it('a returned handle with invalid identity is not a proven pre-creation refusal', async () => {
 const f = await fixture(); const draft = await f.registry.createDraft('codex', f.root);
 const create = f.adapter.create.bind(f.adapter);
 f.adapter.create = input => create({ ...input, sessionId: 'substituted-owner' });
 const send = { message: 'never submit', attachments: [], clientMessageId: 'once', creationRevision: draft.creationRevision };
 await expect(f.registry.prompt(draft.sessionId, send)).rejects.toThrow('identity');
 expect((await f.registry.state(draft.sessionId)).creationLocked).toBe(true);
 await expect(f.registry.prompt(draft.sessionId, send)).rejects.toThrow('pending or uncertain');
 expect(await f.requests('thread/start')).toHaveLength(1); expect(await f.requests('turn/start')).toHaveLength(0);
});
it('a failed accepted-receipt checkpoint cannot replay a native prompt after reopening', async () => {
 const f = await fixture(); const empty = await f.registry.createDraft('codex', f.root);
 const original = Reflect.get(f.registry, 'persist').bind(f.registry) as (change: (rows: Map<string, any>) => void) => Promise<void>;
 Reflect.set(f.registry, 'persist', async (change: (rows: Map<string, any>) => void) => {
  const stored = JSON.parse(await readFile(f.file, 'utf8')); const rows = new Map<string, any>([...stored.bindings, ...(stored.drafts || [])].map((b: any) => [b.id, b])); change(rows);
  if (Object.values(rows.get(empty.sessionId).admissions || {}).includes('accepted')) throw new Error('Controlled receipt persistence failure');
  return original(change);
 });
 await expect(f.registry.prompt(empty.sessionId, { message: 'accepted once', attachments: [], clientMessageId: 'owned', creationRevision: empty.creationRevision })).rejects.toThrow('may have been accepted');
 expect(await f.requests('turn/start')).toHaveLength(1);
 const cold = new HarnessRegistry([f.adapter], f.file); await cold.initialize(); cleanups.push(() => cold.dispose());
 await expect(cold.prompt(empty.sessionId, { message: 'accepted once', attachments: [], clientMessageId: 'owned' })).rejects.toThrow('pending or uncertain');
 expect(await f.requests('thread/start')).toHaveLength(1); expect(await f.requests('turn/start')).toHaveLength(1);
});
