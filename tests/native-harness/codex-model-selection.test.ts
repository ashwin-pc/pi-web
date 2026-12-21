import { it, expect } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { peerForThread, readObserved, controlPeer } from './fixtures/codex-peer-control.js';

it('166 catalog selection is session-local, persists host intent, and overrides only the next native turn', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-models-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root }, requestTimeoutMs: 2000 });
 const bindings = join(root, 'bindings.json');
 let registry = new HarnessRegistry([adapter], bindings);
 try {
  await registry.initialize();
  const a = await registry.create('codex', root), b = await registry.create('codex', root);
  expect(a.capabilities?.models).toBe(true);
  const catalog = await registry.models(a.sessionId);
  expect(catalog.models.map(m => m.id)).toEqual(['selected-model']);
  await expect(registry.setModel(a.sessionId, 'pi', 'selected-model')).rejects.toThrow(/Unsupported native/);
  await expect(registry.setModel(a.sessionId, 'codex', 'selected-model', 'unsupported')).rejects.toThrow(/effort is not supported/);
  await expect(registry.setModel(a.sessionId, 'codex', 'catalog-row')).rejects.toThrow(/catalog/);
  await registry.setModel(a.sessionId, 'codex', 'selected-model', 'high');
  expect((await registry.state(b.sessionId)).thinkingLevel).not.toBe('high');
  expect((await registry.state(b.sessionId)).model?.id).toBe('observed-model');
  const initialRows = JSON.parse(await readFile(bindings, 'utf8')).bindings;
  const initialPeer = await peerForThread(root, initialRows.find((r: { id: string }) => r.id === a.sessionId).nativeSession.sessionId);
  expect((await readObserved(initialPeer)).some(r => r.direction === 'client' && r.message.method === 'turn/start')).toBe(false);
  await registry.dispose();
  registry = new HarnessRegistry([adapter], bindings); await registry.initialize();
  const reopened = await registry.open(a.sessionId);
  expect(reopened.model?.id).toBe('observed-model');
  expect(reopened.pendingModel?.id).toBe('selected-model');
  expect(reopened.thinkingLevel).toBe('high');
  await registry.prompt(a.sessionId, { message: 'controlled only', attachments: [] });
  expect((await registry.state(a.sessionId)).model?.id).toBe('selected-model');
  expect((await registry.state(a.sessionId)).pendingModel).toBeNull();
  // Locate the controlled peer by the adapter's native thread binding, not host ID.
  const rows = JSON.parse(await readFile(bindings, 'utf8')).bindings;
  const peer = await peerForThread(root, rows.find((r: {id: string}) => r.id === a.sessionId).nativeSession.sessionId);
  const requests = (await readObserved(peer)).filter(r => r.direction === 'client');
  expect(requests.filter(r => r.message.method === 'turn/start').map(r => r.message.params)).toEqual([expect.objectContaining({ model: 'selected-model', effort: 'high' })]);
  expect(requests.some(r => /settings\/update|config\/write/.test(r.message.method || ''))).toBe(false);
  await expect(registry.setModel(a.sessionId, 'codex', 'selected-model')).rejects.toThrow(/idle/);
  await controlPeer(peer, { action: 'complete' });
  await expect.poll(async () => (await registry.state(a.sessionId)).isStreaming).toBe(false);
  await registry.dispose();
  registry = new HarnessRegistry([adapter], bindings); await registry.initialize();
  const acknowledged = await registry.open(a.sessionId);
  expect(acknowledged.model?.id).toBe('selected-model');
  expect(acknowledged.pendingModel).toBeNull();
 } finally { await registry.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('obsolete saved model does not hide history or prevent correction, but blocks silent fallback prompts', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-obsolete-model-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root }, requestTimeoutMs: 2000 });
 const bindings = join(root, 'bindings.json');
 let registry = new HarnessRegistry([adapter], bindings);
 try {
  await registry.initialize();
  const session = await registry.create('codex', root);
  await registry.prompt(session.sessionId, { message: 'retained history', attachments: [] });
  const initialStored = JSON.parse(await readFile(bindings, 'utf8'));
  const peer = await peerForThread(root, initialStored.bindings[0].nativeSession.sessionId);
  await controlPeer(peer, { action: 'complete' });
  await expect.poll(async () => (await registry.state(session.sessionId)).isStreaming).toBe(false);
  await registry.dispose();
  const stored = JSON.parse(await readFile(bindings, 'utf8'));
  stored.bindings[0].selectedModel = 'removed-from-catalog';
  await writeFile(bindings, JSON.stringify(stored));
  registry = new HarnessRegistry([adapter], bindings); await registry.initialize();
  const opened = await registry.open(session.sessionId);
  expect(opened.model?.id).toBe('observed-model');
  expect(opened.error).toContain('Saved model selection is unavailable');
  expect((await registry.messages(session.sessionId))[0].text).toBe('retained history');
  await expect(registry.prompt(session.sessionId, { message: 'must not fallback', attachments: [] })).rejects.toThrow(/no request submitted/);
  expect((await registry.models(session.sessionId)).models[0].id).toBe('selected-model');
  await registry.setModel(session.sessionId, 'codex', 'selected-model');
  const corrected = await registry.state(session.sessionId);
  expect(corrected.error).toBeUndefined();
  expect(corrected.model?.id).toBe('observed-model');
  expect(corrected.pendingModel?.id).toBe('selected-model');
  await registry.prompt(session.sessionId, { message: 'corrected model', attachments: [] });
 } finally { await registry.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('166 native turn model rejection is surfaced without retrying or corrupting idle admission', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-model-error-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_REJECT_MODEL: '1' }, requestTimeoutMs: 2000 });
 const handle = await adapter.create({ cwd: root });
 try {
  await handle.modelOperations!.select({ kind: 'native', model: 'selected-model' });
  const peer = await peerForThread(root, handle.state().nativeSession.sessionId!);
  await expect(handle.prompt({ message: 'controlled rejection', mode: 'prompt', attachments: [], executionId: 'error' })).rejects.toThrow(/Synthetic model rejected/);
  expect(handle.state().phase).toBe('idle');
  expect(handle.state().model?.id).toBe('observed-model');
  expect(handle.state().pendingModel?.id).toBe('selected-model');
  expect(handle.state().error).toContain('Synthetic model rejected');
  expect((await readObserved(peer)).filter(r => r.direction === 'client' && r.message.method === 'turn/start')).toHaveLength(1);
 } finally { await handle.dispose(); await rm(root, { recursive: true, force: true }); }
});
