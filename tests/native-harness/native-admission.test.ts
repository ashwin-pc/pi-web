import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { PromptNotSubmittedError } from '../../server/session/promptNotSubmitted.js';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { controlPeer, findPeer, peerForThread, readObserved, waitObserved } from './fixtures/codex-peer-control.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(prompt: 'reject' | 'defer' | 'accept') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-admission-')));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'bindings.json');
  const adapter = createCodexAdapter({ command: process.execPath,
    args: [join(import.meta.dirname, 'fixtures/codex-app-server-peer.mjs')],
    env: { HOME: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root },
    requestTimeoutMs: 10_000 });
  const create = adapter.create.bind(adapter);
  adapter.create = async input => {
    const handle = await create(input);
    const peer = await peerForThread(root, handle.state().nativeSession.sessionId!);
    await controlPeer(peer, { action: 'configure', prompt });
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
  const binding = async () => JSON.parse(await readFile(file, 'utf8')).bindings[0];
  const input = { clientMessageId: 'initial', creationRevision: 0, message: 'first attempt', attachments: [] };
  return { registry, load, id, input, root, binding, adapter };
}

it('a deferred turn/start timeout never reports accepted, clears recovery or replays on retry or restart', async () => {
  const { registry, id, input, root, binding, load } = await fixture('defer');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const result = Promise.allSettled([registry.prompt(id, input)]);
  const peer = await findPeer(root);
  await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/start');
  await vi.advanceTimersByTimeAsync(10_001);
  vi.useRealTimers();
  expect(await result).toMatchObject([{ status: 'rejected', reason: { status: 409, message: expect.stringMatching(/uncertain/i) } }]);
  expect(await registry.state(id)).toMatchObject({ creationLocked: true, creationSubmission: { id: 'initial', status: 'pending' } });
  expect(await registry.messages(id)).toEqual([]);
  expect((await binding()).admissions).toEqual({ initial: 'pending' });
  expect((await binding()).firstMessage).toBeUndefined();
  await expect(registry.prompt(id, input)).rejects.toThrow('pending or uncertain');
  await registry.dispose();
  const cold = await load();
  await expect(cold.prompt(id, { ...input, clientMessageId: 'different' })).rejects.toThrow('pending or uncertain');
  expect((await readObserved(peer)).filter(row => row.message.method === 'turn/start')).toHaveLength(1);
});

it('a definitive refusal releases only that checkpoint; retry stays on the same native thread', async () => {
  const { registry, id, input, root, binding, load } = await fixture('reject');
  await expect(registry.prompt(id, input)).rejects.toBeInstanceOf(PromptNotSubmittedError);
  const initial = await binding();
  expect(initial.admissions).toEqual({});
  expect(initial.firstSubmissionId).toBeUndefined();
  expect((await registry.open(id)).creationLocked).toBe(false);
  const peer = await peerForThread(root, initial.nativeSession.sessionId);
  await controlPeer(peer, { action: 'configure', prompt: 'accept' });
  const retry = { clientMessageId: 'retry', message: 'corrected', attachments: [] };
  await expect(registry.prompt(id, retry)).resolves.toMatchObject({ admission: 'confirmed' });
  await controlPeer(peer, { action: 'complete' });
  await expect.poll(() => registry.runtime(id).isRunning).toBe(false);
  await controlPeer(peer, { action: 'configure', prompt: 'reject' });
  await expect(registry.prompt(id, { ...retry, clientMessageId: 'later' })).rejects.toBeInstanceOf(PromptNotSubmittedError);
  expect((await binding()).admissions).toEqual({ retry: 'accepted' });
  expect((await binding()).nativeSession.sessionId).toBe(initial.nativeSession.sessionId);
  await registry.dispose();
  const cold = await load();
  expect((await cold.open(id)).creationLocked).toBe(false);
  await expect(cold.prompt(id, retry)).resolves.toMatchObject({ admission: 'confirmed' });
  expect((await readObserved(peer)).filter(row => row.message.method === 'turn/start')).toHaveLength(3);
});

it.each(['wrong session', 'wrong execution', 'generic failure'])('does not release or confirm a dispatch on %s', async kind => {
  const { registry, id, input, adapter, binding } = await fixture('accept');
  const create = adapter.create.bind(adapter);
  adapter.create = async data => {
    const handle = await create(data);
    handle.prompt = async request => {
      if (kind === 'generic failure') throw new Error('connection lost');
      return { sessionId: kind === 'wrong session' ? 'other' : id,
        executionId: kind === 'wrong execution' ? 'other' : request.executionId, acknowledgement: 'accepted' };
    };
    return handle;
  };
  const [result] = await Promise.allSettled([registry.prompt(id, input)]);
  expect(result.status).toBe('rejected');
  if (result.status === 'rejected') expect(result.reason).not.toBeInstanceOf(PromptNotSubmittedError);
  expect((await binding()).admissions).toEqual({ initial: 'pending' });
  await expect(registry.prompt(id, input)).rejects.toThrow('pending or uncertain');
});
