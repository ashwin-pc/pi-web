import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { checkSessionAdapter } from '../../server/harnesses/testing.js';
import type { SessionAdapter, SessionHandle, SessionSnapshotDto } from '../../server/harnesses/index.js';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import { antigravityPeerPath } from './fixtures/antigravityPeerControl.js';

it.each(['codex', 'antigravity'] as const)('checks the stock %s driver with an isolated controlled CLI', async kind => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'harness-contract-')));
  try {
    const cwd = join(root, 'workspace'); await mkdir(cwd);
    const adapter = kind === 'codex'
      ? createCodexAdapter({ command: process.execPath, args: [fileURLToPath(new URL('./fixtures/codex-app-server-peer.mjs', import.meta.url))], env: { HOME: root, CODEX_HOME: join(root, 'profile'), PI_WEB_CODEX_PEER_DIR: root } })
      : createAntigravityAdapter({ command: process.execPath, args: [antigravityPeerPath, `--control-dir=${root}`, '--mode=controlHold'], geminiDir: join(root, 'profile') });
    const originalCreate = adapter.create.bind(adapter);
    const dispose = vi.fn();
    const unsubscribe = vi.fn();
    const prompt = vi.fn();
    const create = vi.spyOn(adapter, 'create').mockImplementation(async input => {
      const handle = await originalCreate(input);
      dispose.mockImplementation(handle.dispose.bind(handle));
      vi.spyOn(handle, 'dispose').mockImplementation(dispose);
      const subscribe = handle.subscribe.bind(handle);
      vi.spyOn(handle, 'subscribe').mockImplementation(listener => {
        unsubscribe.mockImplementation(subscribe(listener));
        return unsubscribe;
      });
      vi.spyOn(handle, 'prompt').mockImplementation(prompt);
      return handle;
    });
    const open = vi.spyOn(adapter, 'open');
    await checkSessionAdapter(adapter, { cwd });
    expect(create).toHaveBeenCalledExactlyOnceWith({ cwd, sessionId: 'harness-contract-check' });
    expect(open).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['serialization', 'subscription', 'unsubscribe'] as const)('guarantees retirement after %s failure', async failure => {
  const state = {
    sessionId: 'harness-contract-check', harnessId: 'fake', cwd: '/isolated',
    nativeSession: { harnessId: 'fake', sessionId: 'native' }, capabilities: { harness: 'fake' },
    phase: 'idle', activity: 'idle', isStreaming: false, pendingInteractions: [],
  } as unknown as SessionSnapshotDto;
  if (failure === 'serialization') Object.assign(state, { circular: state });
  const dispose = vi.fn(async () => {});
  const unsubscribe = vi.fn(() => { if (failure === 'unsubscribe') throw new Error('unsubscribe failed'); });
  const handle = {
    sessionId: state.sessionId, harnessId: 'fake', state: () => state,
    messages: async () => [], subscribe: () => failure === 'subscription' ? undefined : unsubscribe, dispose,
  } as unknown as SessionHandle;
  const adapter = { webIdentity: 'host', harness: { id: 'fake' }, create: async () => handle } as unknown as SessionAdapter;
  await expect(checkSessionAdapter(adapter, { cwd: '/isolated' })).rejects.toThrow();
  expect(dispose).toHaveBeenCalledOnce();
});

it('rejects a driver that ignores the injected web identity, and still retires it', async () => {
  const dispose = vi.fn(async () => {});
  const adapter = {
    webIdentity: 'host', harness: { id: 'broken' },
    create: vi.fn(async () => ({ sessionId: 'native-id-not-web-id', harnessId: 'broken', dispose })),
    open: vi.fn(), list: vi.fn(),
  } as unknown as SessionAdapter;
  await expect(checkSessionAdapter(adapter, { cwd: '/isolated' })).rejects.toThrow(/sessionId/);
  expect(dispose).toHaveBeenCalledOnce();
  expect(adapter.open).not.toHaveBeenCalled();
});
