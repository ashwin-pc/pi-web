import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { createCodexAdapter } from '../../server/bundled/codex/index.js';
import { controlPeer, peerForThread, readObserved } from './fixtures/codex-peer-control.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-admission-reopen-')));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'bindings.json');
  const adapter = createCodexAdapter({
    command: process.execPath,
    args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')],
    env: { HOME: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root },
  });
  const create = adapter.create.bind(adapter);
  adapter.create = async (input) => {
    const handle = await create(input);
    const subscribe = handle.subscribe.bind(handle);
    handle.subscribe = (listener) =>
      subscribe((event) => {
        if (event.type !== 'execution_terminal') listener(event);
      });
    const prompt = handle.prompt.bind(handle);
    handle.prompt = async (input) => ({ ...(await prompt(input)), acknowledgement: 'pending' });
    return handle;
  };
  const load = async () => {
    const registry = new HarnessRegistry([adapter], file);
    cleanup.push(() => registry.dispose());
    await registry.initialize();
    return registry;
  };
  const registry = await load();
  const { sessionId: id } = await registry.createDraft('codex', root);
  const input = {
    message: 'first native prompt',
    clientMessageId: 'exact-checkpoint',
    creationRevision: 0,
    attachments: [],
  };
  await expect(registry.prompt(id, input)).rejects.toThrow('uncertain');
  const binding = async () =>
    JSON.parse(await readFile(file, 'utf8')).bindings.find((b: { id: string }) => b.id === id);
  const peer = await peerForThread(root, (await binding()).nativeSession.sessionId);
  await controlPeer(peer, { action: 'complete' });
  await expect.poll(() => registry.runtime(id).isRunning).toBe(false);
  expect((await binding()).admissions).toEqual({ 'exact-checkpoint': 'pending' });
  const starts = async () => {
    const peers = await readdir(join(root, 'peers'));
    const observations = (
      await Promise.all(peers.map((name) => readObserved({ pid: 0, directory: join(root, 'peers', name) })))
    ).flat();
    return observations.filter((row) => row.direction === 'client' && row.message.method === 'turn/start');
  };
  return { registry, load, adapter, id, input, binding, peer, file, starts };
}

it('retired drafts retain namespace ownership without advertising a usable harness owner', async () => {
  const f = await fixture();
  const draft = await f.registry.createDraft('codex', f.registry.identity(f.id).cwd);
  await f.registry.discardDraft(draft.sessionId);
  expect(f.registry.owns(draft.sessionId)).toBe(true);
  expect(f.registry.owner(draft.sessionId)).toBeUndefined();
  await f.registry.dispose();
  const saved = JSON.parse(await readFile(f.file, 'utf8'));
  saved.bindings.find((row: { id: string }) => row.id === f.id).retired = true;
  await writeFile(f.file, JSON.stringify(saved));
  const cold = await f.load();
  expect(cold.owns(f.id)).toBe(true);
  expect(cold.owner(f.id)).toBeUndefined();
});

it('explicit reopen confirms exact native evidence, persists it and deduplicates retries across restart without replay', async () => {
  const f = await fixture();
  await f.registry.dispose();
  const cold = await f.load();
  // Passive reads and retry never reconcile an uncertain checkpoint.
  await cold.state(f.id);
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'pending' });
  await expect(cold.prompt(f.id, f.input)).rejects.toThrow('pending or uncertain');
  expect((await cold.open(f.id)).creationLocked).toBe(false);
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'accepted' });
  expect((await f.binding()).firstMessage).toBe(f.input.message);
  expect((await f.binding()).pendingPromptId).toBeUndefined();
  await expect(cold.prompt(f.id, f.input)).resolves.toMatchObject({ admission: 'confirmed' });
  await cold.dispose();
  const restarted = await f.load();
  await expect(restarted.prompt(f.id, f.input)).resolves.toMatchObject({ admission: 'confirmed' });
  expect(await f.starts()).toHaveLength(1);
  await expect(
    restarted.prompt(f.id, { message: 'continue deliberately', clientMessageId: 'next', attachments: [] }),
  ).resolves.toMatchObject({ admission: 'confirmed' });
  expect(await f.starts()).toHaveLength(2);
});

it('reconciles a later pending follow-up without replacing the first-message title or replaying it', async () => {
  const f = await fixture();
  await f.registry.open(f.id);
  await expect(
    f.registry.prompt(f.id, { message: 'later follow-up', clientMessageId: 'later', attachments: [] }),
  ).rejects.toThrow('uncertain');
  await controlPeer(f.peer, { action: 'complete' });
  await expect.poll(() => f.registry.runtime(f.id).isRunning).toBe(false);
  await f.registry.dispose();
  const cold = await f.load();
  expect((await cold.open(f.id)).creationLocked).toBe(false);
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'accepted', later: 'accepted' });
  expect((await f.binding()).firstMessage).toBe(f.input.message);
  expect(await f.starts()).toHaveLength(2);
});

it('gives a legacy ID-less pending send an exact-ID reopen exit without replay', async () => {
  const f = await fixture();
  const { sessionId } = await f.registry.create('codex', f.registry.identity(f.id).cwd);
  await expect(
    f.registry.prompt(sessionId, { message: 'legacy ID-less send', attachments: [] }),
  ).rejects.toThrow('uncertain');
  const readBinding = async () =>
    JSON.parse(await readFile(f.file, 'utf8')).bindings.find((row: { id: string }) => row.id === sessionId);
  const pending = Object.keys((await readBinding()).admissions)[0];
  expect(pending).toEqual(expect.any(String));
  const peer = await peerForThread(
    f.registry.identity(f.id).cwd,
    (await readBinding()).nativeSession.sessionId,
  );
  await controlPeer(peer, { action: 'complete' });
  await expect.poll(() => f.registry.runtime(sessionId).isRunning).toBe(false);
  await f.registry.dispose();
  const cold = await f.load();
  expect((await cold.open(sessionId)).creationLocked).toBe(false);
  expect((await readBinding()).admissions[pending]).toBe('accepted');
  expect(await f.starts()).toHaveLength(2);
  await expect(
    cold.prompt(sessionId, { message: 'deliberate new legacy send', attachments: [] }),
  ).resolves.toMatchObject({ admission: 'confirmed' });
  expect(await f.starts()).toHaveLength(3);
});

it('never converts an untyped legacy replacement into an ordinary accepted receipt', async () => {
  const f = await fixture();
  await f.registry.open(f.id);
  const later = { message: 'later text', clientMessageId: 'later', attachments: [] };
  await expect(f.registry.prompt(f.id, later)).rejects.toThrow('uncertain');
  await controlPeer(f.peer, { action: 'complete' });
  await expect.poll(() => f.registry.runtime(f.id).isRunning).toBe(false);
  await f.registry.dispose();
  const saved = JSON.parse(await readFile(f.file, 'utf8'));
  const row = saved.bindings.find((r: { id: string }) => r.id === f.id);
  // Older builds attached an edit fingerprint only *after* confirmation. The
  // durable native ID proves execution but not which operation it replaced.
  delete row.pendingPromptId;
  await writeFile(f.file, JSON.stringify(saved));
  const cold = await f.load();
  expect((await cold.open(f.id)).creationLocked).toBe(true);
  await expect(cold.prompt(f.id, later)).rejects.toThrow('pending or uncertain');
  expect((await f.binding()).admissions.later).toBe('pending');
  expect(await f.starts()).toHaveLength(2);
});

it('does not guess between multiple pending checkpoints', async () => {
  const f = await fixture();
  await f.registry.dispose();
  const saved = JSON.parse(await readFile(f.file, 'utf8'));
  saved.bindings.find((row: { id: string }) => row.id === f.id).admissions.another = 'pending';
  await writeFile(f.file, JSON.stringify(saved));
  const open = f.adapter.open.bind(f.adapter);
  const find = vi.fn();
  f.adapter.open = async (input) => Object.assign(await open(input), { findAdmission: find });
  const cold = await f.load();
  expect((await cold.open(f.id)).creationLocked).toBe(true);
  expect(find).not.toHaveBeenCalled();
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'pending', another: 'pending' });
  expect(await f.starts()).toHaveLength(1);
});

it('failed evidence persistence leaves the checkpoint pending until a later explicit reopen commits it', async () => {
  const f = await fixture();
  await f.registry.dispose();
  const cold = await f.load();
  await cold.state(f.id);
  await rename(f.file, `${f.file}.saved`);
  await mkdir(f.file);
  await expect(cold.open(f.id)).rejects.toMatchObject({ status: 500 });
  await rm(f.file, { recursive: true });
  await rename(`${f.file}.saved`, f.file);
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'pending' });
  await expect(cold.prompt(f.id, f.input)).rejects.toThrow('pending or uncertain');
  expect((await cold.open(f.id)).creationLocked).toBe(false);
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'accepted' });
  expect(await f.starts()).toHaveLength(1);
});

it.each([
  'absent',
  'wrong ID',
  'wrong turn',
  'malformed',
  'ambiguous',
  'throws',
  'duplicate turn',
  'active',
  'owner changes',
  'wrong harness',
  'wrong session',
  'stale phase',
  'lost lock',
])('reopen leaves the checkpoint locked for %s evidence', async (kind) => {
  const f = await fixture();
  await f.registry.dispose();
  const open = f.adapter.open.bind(f.adapter);
  f.adapter.open = async (input) => {
    const handle = await open(input);
    const original = (
      handle as typeof handle & { findAdmission?(id: string): Promise<unknown> }
    ).findAdmission?.bind(handle);
    const find = vi.fn(async (id: string) => {
      const evidence = (await original?.(id)) as Record<string, unknown> | undefined;
      if (kind === 'absent') return undefined;
      if (kind === 'throws') throw new Error('read failed');
      if (kind === 'wrong ID') return { ...evidence, clientMessageId: 'other' };
      if (kind === 'wrong turn') return { ...evidence, nativeExecutionId: 'other-turn' };
      if (kind === 'malformed') return { ...evidence, firstMessage: 42 };
      if (kind === 'ambiguous') return [evidence, evidence];
      if (kind === 'lost lock') return { clientMessageId: id, outcome: 'lost' };
      if (kind === 'stale phase') {
        const state = handle.state.bind(handle);
        handle.state = () => ({ ...state(), phase: 'running' });
      }
      if (kind === 'wrong harness' || kind === 'wrong session') {
        const state = handle.state.bind(handle);
        handle.state = () => ({
          ...state(),
          ...(kind === 'wrong harness' ? { harnessId: 'foreign' } : { sessionId: 'foreign' }),
        });
      }
      if (kind === 'duplicate turn') {
        const rows = await handle.messages();
        handle.messages = async () => [...rows, ...rows];
      }
      if (kind === 'owner changes') {
        const state = handle.state.bind(handle);
        handle.state = () => ({
          ...state(),
          nativeSession: { ...state().nativeSession, sessionId: 'replacement' },
        });
      }
      return evidence;
    });
    Object.assign(handle, { findAdmission: find });
    if (kind === 'active') {
      const state = handle.state.bind(handle);
      handle.state = () => ({ ...state(), phase: 'running' });
    }
    return handle;
  };
  const cold = await f.load();
  await cold.open(f.id).catch(() => {});
  expect((await f.binding()).admissions).toEqual({ 'exact-checkpoint': 'pending' });
  expect((await f.binding()).firstMessage).toBeUndefined();
  await expect(cold.prompt(f.id, f.input)).rejects.toThrow('pending or uncertain');
  expect(await f.starts()).toHaveLength(1);
});
