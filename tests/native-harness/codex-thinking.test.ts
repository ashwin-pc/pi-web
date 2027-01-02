import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { peerForThread, readObserved } from './fixtures/codex-peer-control.js';
import { createCodexAdapter } from '../../harnesses/codex/index.js';

it('166 exposes per-model efforts and stages selection without changing observed native settings', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-effort-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_ALT_MODEL: '1', PI_WEB_CODEX_GUIDANCE_CONFIG: JSON.stringify({ config: { model: 'selected-model' }, origins: {} }) } });
 const draft = await adapter.modelCatalog!(root);
 expect(draft.current?.id).toBe('selected-model');
 expect(draft.thinkingLevel).toBe('medium');
 const handle = await adapter.create({ cwd: root });
 try {
  const ops = handle.modelOperations!;
  const catalog = await ops.list();
  expect(catalog.models[0]).toMatchObject({ thinkingLevels: ['low', 'medium', 'high'], defaultThinkingLevel: 'medium' });
  expect((await handle.state()).capabilities.thinkingLevel).toBe(true);
  await ops.select({ kind: 'native', model: 'selected-model', thinkingLevel: 'high' });
  expect(await ops.list()).toMatchObject({ thinkingLevel: 'high', thinkingLevels: ['low', 'medium', 'high'] });
  expect(await handle.state()).toMatchObject({ thinkingLevel: 'high', nativeSettings: { reasoningEffort: 'medium' } });
  await expect(ops.select({ kind: 'native', model: 'alternate-model', thinkingLevel: 'high' })).rejects.toThrow(/effort/i);
  expect((await ops.list()).thinkingLevel).toBe('high');
  await handle.prompt({ mode: 'prompt', executionId: 'effort-turn', message: 'controlled only', attachments: [] });
  expect((await handle.state()).pendingModel).toBeNull();
  const peer = await peerForThread(root, (await handle.state()).nativeSession!.sessionId!);
  const requests = (await readObserved(peer)).filter(row => row.direction === 'client');
  expect(requests.find(row => row.message.method === 'turn/start')?.message.params).toMatchObject({ model: 'selected-model', effort: 'high' });
  expect(requests.some(row => /settings\/update|config\/write/.test(row.message.method ?? ''))).toBe(false);
  await expect(ops.select({ kind: 'native', model: 'alternate-model', thinkingLevel: 'low' })).rejects.toThrow(/idle/);
 } finally { await handle.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('native turn rejection retains staged effort and previously observed model', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-effort-reject-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_REJECT_MODEL: '1' } });
 const handle = await adapter.create({ cwd: root });
 try {
  await handle.modelOperations!.select({ kind: 'native', model: 'selected-model', thinkingLevel: 'high' });
  await expect(handle.prompt({ mode: 'prompt', executionId: 'rejected', message: 'controlled only', attachments: [] })).rejects.toThrow(/rejected/);
  expect(await handle.state()).toMatchObject({ model: { id: 'observed-model' }, pendingModel: { id: 'selected-model' }, thinkingLevel: 'high', nativeSettings: { reasoningEffort: 'medium' } });
 } finally { await handle.dispose(); await rm(root, { recursive: true, force: true }); }
});
