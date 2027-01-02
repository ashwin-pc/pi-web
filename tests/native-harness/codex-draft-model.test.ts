import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createCodexAdapter } from '../../harnesses/codex/index.js';
import { checkSessionAdapter } from '../../server/harnesses/testing.js';
import { readObserved } from './fixtures/codex-peer-control.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(config: unknown, version = '0.166.0') {
  const legacy = version === '0.155.0-alpha.16';
  const cwd = await mkdtemp(join(tmpdir(), 'codex-draft-model-'));
  roots.push(cwd);
  const adapter = createCodexAdapter({
    command: process.execPath,
    registrationId: 'workspace-agent',
    args: [
      join(
        import.meta.dirname,
        'fixtures',
        legacy ? 'codex-app-server-peer.mjs' : 'codex-0166-app-server-peer.mjs',
      ),
    ],
    env: {
      HOME: cwd,
      CODEX_HOME: join(cwd, 'profile'),
      PI_WEB_CODEX_PEER_DIR: cwd,
      PI_WEB_CODEX_PEER_ALT_MODEL: '1',
      PI_WEB_CODEX_PEER_VERSION: version,
      PI_WEB_CODEX_GUIDANCE_CONFIG: JSON.stringify(config),
    },
  });
  return { cwd, adapter };
}

it.each(['0.166.0', '0.180.0'])(
  '%s resolves the workspace model, not the catalog recommendation, without forcing a selection',
  async (version) => {
    const { cwd, adapter } = await fixture(
      {
        config: {
          model: 'alternate-model',
          model_reasoning_effort: 'medium',
          developer_instructions: 'private operator text',
        },
        origins: {},
      },
      version,
    );
    const catalog = await adapter.modelCatalog!(cwd);
    expect(catalog.current).toMatchObject({
      id: 'alternate-model',
      provider: 'workspace-agent',
      name: 'Alternate model',
    });
    expect(catalog.thinkingLevels).toEqual(['low', 'medium']);
    expect(catalog.thinkingLevel).toBe('medium');
    expect(JSON.stringify(catalog)).not.toContain('private operator text');
    expect(await readdir(join(cwd, 'threads'))).toEqual([]);
    await checkSessionAdapter(adapter, { cwd, firstTurn: { message: 'scripted default model' } });
    const peers = join(cwd, 'peers');
    const rows = (
      await Promise.all(
        (await readdir(peers)).map((pid) => readObserved({ pid: Number(pid), directory: join(peers, pid) })),
      )
    ).flat();
    const requests = rows.filter((r) => r.direction === 'client').map((r) => r.message);
    const reads = requests.filter((r) => r.method === 'config/read');
    expect(reads).toHaveLength(2);
    for (const read of reads) expect(read.params).toEqual({ cwd, includeLayers: false });
    for (const method of ['thread/start', 'turn/start']) {
      const starts = requests.filter((r) => r.method === method);
      expect(starts).toHaveLength(1);
      expect(starts[0].params).not.toHaveProperty('model');
    }
    expect(requests.some((r) => /update|write/.test(r.method))).toBe(false);
  },
);

it.each([
  { config: {}, origins: {} },
  { config: { model: 'alternate-model', profile: 'custom' }, origins: {} },
  { config: { model: 'alternate-model', default_profile: 'custom' }, origins: {} },
  { config: { model: 'alternate-model', profiles: { custom: {} } }, origins: {} },
  { config: { model: 'alternate-model' }, origins: [] },
  { config: { model: 'alternate-model' }, origins: {}, layers: 'invalid' },
  { config: { model: 'private-not-advertised' }, origins: {} },
  { config: { model: 42 }, origins: {} },
])('does not infer a model for ambiguous config %j', async (config) => {
  const { cwd, adapter } = await fixture(config);
  const result = await adapter.modelCatalog!(cwd);
  expect(result.current).toBeUndefined();
  expect(result.thinkingLevels).toEqual([]);
  expect(result.models.map((model) => model.id)).toEqual(['selected-model', 'alternate-model']);
});

it('does not highlight an arbitrary effort when workspace reasoning is unsupported', async () => {
  const { cwd, adapter } = await fixture({
    config: { model: 'alternate-model', model_reasoning_effort: 'high' },
    origins: {},
  });
  const result = await adapter.modelCatalog!(cwd);
  expect(result).toMatchObject({ current: { id: 'alternate-model' }, thinkingLevel: '', thinkingLevels: [] });
  expect(result.current?.thinkingLevels).toEqual(['low', 'medium']);
});

it('preserves the catalog but omits current when native config/read is unsupported', async () => {
  const { cwd, adapter } = await fixture('unsupported', '0.155.0-alpha.16');
  const result = await adapter.modelCatalog!(cwd);
  expect(result.current).toBeUndefined();
  expect(result.models).toHaveLength(1);
});

it('keeps the legacy native model identity stable across the first accepted turn', async () => {
  const { cwd, adapter } = await fixture(
    { config: { model: 'native-fixture-model' }, origins: {} },
    '0.155.0-alpha.16',
  );
  expect((await adapter.modelCatalog!(cwd)).current?.id).toBe('native-fixture-model');
  await checkSessionAdapter(adapter, { cwd, firstTurn: { message: 'legacy controlled default' } });
});
