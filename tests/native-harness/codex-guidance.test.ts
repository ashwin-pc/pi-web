import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodexAdapter, type CodexAdapterOptions } from '../../harnesses/codex/index.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import { peerForThread, readObserved } from './fixtures/codex-peer-control.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const guidance = 'Shared web guidance\n  preserve whitespace  \n';
const delimiter = '\n\n--- pi-web guidance ---\n\n';
async function fixture(
  config: unknown = { config: {}, origins: {} },
  supplied: string | undefined = guidance,
  publicPeer = false,
) {
  const root = await mkdtemp(join(tmpdir(), 'codex-guidance-'));
  const handles: SessionHandle[] = [];
  cleanups.push(async () => {
    await Promise.all(handles.map((handle) => handle.dispose()));
    await rm(root, { recursive: true, force: true });
  });
  const options = {
    command: process.execPath,
    args: [
      fileURLToPath(
        new URL(
          publicPeer ? './fixtures/codex-0166-app-server-peer.mjs' : './fixtures/codex-app-server-peer.mjs',
          import.meta.url,
        ),
      ),
    ],
    env: {
      HOME: root,
      PATH: process.env.PATH,
      CODEX_HOME: join(root, 'codex-home'),
      PI_WEB_CODEX_PEER_DIR: root,
      PI_WEB_CODEX_GUIDANCE_CONFIG: JSON.stringify(config),
    },
    guidance: supplied,
  } as CodexAdapterOptions;
  const adapter = createCodexAdapter(options);
  expect(await readdir(join(root, 'peers')).catch(() => [])).toEqual([]);
  const create = async () => {
    const handle = await adapter.create({ cwd: root, sessionId: 'web' });
    handles.push(handle);
    return handle;
  };
  return { root, adapter, handles, create };
}
async function requests(root: string, handle: SessionHandle) {
  const peer = await peerForThread(root, handle.state().nativeSession.sessionId!);
  return (await readObserved(peer)).filter((row) => row.direction === 'client').map((row) => row.message);
}
describe('Codex shared guidance native wire', () => {
  it.each([undefined, null, '', '  operator text\n\n'])(
    'preserves operator developer instructions verbatim: %j',
    async (operator) => {
      const config = operator === undefined ? {} : { developer_instructions: operator };
      const { root, create } = await fixture({ config, origins: {} });
      const handle = await create();
      await handle.prompt({
        message: ' Raw user prompt\n',
        mode: 'prompt',
        attachments: [],
        executionId: 'exec',
        clientMessageId: 'client',
      });
      const wire = await requests(root, handle);
      const read = wire.find((row) => row.method === 'config/read');
      expect(read?.params).toEqual({ cwd: root, includeLayers: false });
      expect(wire.findIndex((row) => row.method === 'initialize')).toBeLessThan(wire.indexOf(read!));
      expect(wire.filter((row) => row.method === 'config/read')).toHaveLength(1);
      expect(wire.find((row) => row.method === 'thread/start')?.params).toEqual({
        cwd: root,
        developerInstructions: typeof operator === 'string' ? operator + delimiter + guidance : guidance,
      });
      const turn = wire.find((row) => row.method === 'turn/start');
      expect(turn?.params.input).toEqual([{ type: 'text', text: ' Raw user prompt\n', text_elements: [] }]);
      expect(wire.filter((row) => row.method === 'turn/start')).toHaveLength(1);
      expect(wire.some((row) => /config\/.*write|config\/.*update/.test(row.method ?? ''))).toBe(false);
    },
  );
  it('does not append guidance already present verbatim in operator text', async () => {
    const operator = 'operator prefix' + delimiter + guidance + '\noperator suffix';
    const { root, create } = await fixture({ config: { developer_instructions: operator }, origins: {} });
    const handle = await create();
    expect(
      (await requests(root, handle)).find((row) => row.method === 'thread/start')?.params
        .developerInstructions,
    ).toBe(operator);
  });
  it.each(['', ' \n\t'])('does no config lookup for blank guidance', async (blank) => {
    const { root, create } = await fixture(undefined, blank);
    const handle = await create();
    const wire = await requests(root, handle);
    expect(wire.some((row) => row.method === 'config/read')).toBe(false);
    expect(wire.find((row) => row.method === 'thread/start')?.params).toEqual({ cwd: root });
  });
  it.each([
    null,
    {},
    { config: [] },
    { config: {}, origins: [] },
    { config: { developer_instructions: 12 }, origins: {} },
    { config: { profile: 'custom', developer_instructions: 'base' }, origins: {} },
    { config: { profiles: { custom: { developer_instructions: 'profile' } } }, origins: {} },
    'unsupported',
    'error',
  ])('fails closed without overriding unknown config %j', async (config) => {
    const { root, create } = await fixture(config);
    const handle = await create();
    const wire = await requests(root, handle);
    expect(wire.filter((row) => row.method === 'config/read')).toHaveLength(1);
    expect(wire.find((row) => row.method === 'thread/start')?.params).toEqual({ cwd: root });
    expect(handle.state().error).toBeUndefined();
  });
  it('preserves transport failure instead of starting after a closed lookup', async () => {
    const { create } = await fixture('closed');
    await expect(create()).rejects.toThrow();
  });
  it('delivers guidance with the public 0.166 bootstrap contract', async () => {
    const { root, create } = await fixture(
      { config: { developer_instructions: 'operator' }, origins: {} },
      guidance,
      true,
    );
    const handle = await create();
    const wire = await requests(root, handle);
    expect(wire.find((row) => row.method === 'config/read')?.params).toEqual({
      cwd: root,
      includeLayers: false,
    });
    expect(wire.find((row) => row.method === 'thread/start')?.params).toEqual({
      cwd: root,
      historyMode: 'paginated',
      developerInstructions: 'operator' + delimiter + guidance,
    });
  });
  it('does not query config or override resume, and discovery stays read-only', async () => {
    const { root, adapter, create, handles } = await fixture();
    const handle = await create();
    await handle.prompt({
      message: 'persist',
      mode: 'prompt',
      attachments: [],
      executionId: 'exec',
      clientMessageId: 'client',
    });
    const nativeSession = handle.state().nativeSession;
    await handle.dispose();
    const resumed = await adapter.open({ cwd: root, sessionId: 'web', nativeSession });
    handles.push(resumed);
    const wire = await requests(root, resumed);
    expect(wire.find((row) => row.method === 'thread/resume')?.params).toEqual({
      threadId: nativeSession.sessionId,
    });
    expect(wire.some((row) => row.method === 'config/read' || row.method === 'thread/start')).toBe(false);
    const beforeDiscovery = new Set(await readdir(join(root, 'peers')));
    await adapter.list(root);
    await adapter.modelCatalog!(root);
    for (const pid of await readdir(join(root, 'peers'))) {
      if (beforeDiscovery.has(pid)) continue;
      const discoveryWire = (await readFile(join(root, 'peers', pid, 'observed.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const methods = discoveryWire
        .filter((row) => row.direction === 'client')
        .map((row) => row.message.method);
      expect(methods).toEqual(
        methods.includes('model/list')
          ? ['initialize', 'initialized', 'config/read', 'model/list']
          : ['initialize', 'initialized', 'thread/list'],
      );
    }
  });
});
