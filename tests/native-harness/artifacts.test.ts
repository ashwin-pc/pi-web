import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHarnesses } from '../../server/harnesses/load.js';
import { HarnessSessionService } from '../../server/session/harnessService.js';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createSettingsStore } from '../../server/settings.js';

it('reads cold Pi Files workspace and artifact associations without loading its SDK session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-files-cold-'));
  const id = 'cold-pi-files';
  const path = join(root, `${id}.jsonl`);
  const create = vi.fn(async () => { throw new Error('Files must not load a cold Pi session'); });
  // Keep the real Pi plugin and store, but never discover credentials or create a provider.
  const runtime = vi.spyOn(ModelRuntime, 'create').mockResolvedValue({
    getError: () => undefined,
  } as unknown as ModelRuntime);
  let host: Awaited<ReturnType<typeof loadHarnesses>> | undefined;
  try {
    await mkdir(join(root, '.pi/web/artifacts'), { recursive: true });
    await writeFile(join(root, '.pi/web/artifacts/result.txt'), 'Synthetic Pi artifact');
    const timestamp = new Date().toISOString();
    await writeFile(path, [
      { type: 'session', version: 3, id, cwd: root, timestamp },
      { type: 'message', id: 'ask', parentId: null, timestamp, message: { role: 'user', content: 'Show the result' } },
      { type: 'message', id: 'answer', parentId: 'ask', timestamp, message: { role: 'assistant', content: [{ type: 'text', text: '[result](/api/artifacts/result.txt)' }] } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    host = await loadHarnesses({
      appDir: process.cwd(), agentDir: root, bindingsFile: join(root, 'bindings.json'),
      globalCwd: () => root, clientCount: () => 0,
      sessionFactory: { create, list: async () => [{ id, path, cwd: root, created: new Date(timestamp), modified: new Date(timestamp), messageCount: 2, name: '', firstMessage: 'Show the result', allMessagesText: 'Show the result' }] },
      sessionConfig: { settingsStore: createSettingsStore(join(root, 'settings.json')), defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
    }, { PI_WEB_HARNESSES: '["pi"]' });
    await host.registry.initialize();
    const service = new HarnessSessionService(host);
    expect(await service.cwdForSessionId(id)).toBe(root);
    expect((await service.artifacts(id)).turns).toMatchObject([{ ask: 'Show the result', linked: [{ name: 'result.txt' }] }]);
    expect((await service.folderArtifacts(id)).sessions).toMatchObject([{ sessionId: id, linked: [{ name: 'result.txt' }] }]);
    await expect(service.cwdForSessionId('unknown-owner')).rejects.toMatchObject({ status: 404 });
    expect(create).not.toHaveBeenCalled();
    expect(host.store!.sessions.sessionForId(id)).toBeUndefined();
  } finally {
    await host?.store?.sessions.disposeAll();
    await host?.registry.dispose();
    runtime.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('projects native artifacts without launching a cold provider from the Files panel', async () => {
  const root = await mkdtemp(join(tmpdir(), 'harness-artifacts-'));
  const deps = {
    appDir: process.cwd(), agentDir: root, bindingsFile: join(root, 'bindings.json'),
    globalCwd: () => root, clientCount: () => 0,
    sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
  };
  const env = { PI_WEB_HARNESSES: JSON.stringify([join(import.meta.dirname, 'fixtures/external-harness.mjs')]) };
  const host = await loadHarnesses(deps, env);
  let cold: Awaited<ReturnType<typeof loadHarnesses>> | undefined;
  try {
    await host.registry.initialize();
    const service = new HarnessSessionService(host);
    const session = await service.create(undefined, root, 'external-example');
    const id = session.sessionId;
    await mkdir(join(root, '.pi/web/artifacts'), { recursive: true });
    await writeFile(join(root, '.pi/web/artifacts/result.txt'), 'Synthetic artifact');
    await service.prompt(id, { message: 'Show [result](/api/artifacts/result.txt)', attachments: [], mode: 'prompt' });
    const artifacts = await service.artifacts(id);
    expect(artifacts.turns).toMatchObject([{ ask: 'Show [result](/api/artifacts/result.txt)', linked: [{ name: 'result.txt' }] }]);
    expect((await service.folderArtifacts(id)).sessions).toMatchObject([{ sessionId: id, title: 'Show [result](/api/artifacts/result.txt)', linked: [{ name: 'result.txt' }] }]);
    await host.registry.dispose();
    cold = await loadHarnesses(deps, env);
    await cold.registry.initialize();
    const open = vi.spyOn(cold.registry.adapters[0]!, 'open');
    const coldService = new HarnessSessionService(cold);
    expect((await coldService.artifacts(id)).turns).toEqual([]);
    expect((await coldService.folderArtifacts(id)).unlinked).toMatchObject([{ name: 'result.txt' }]);
    expect(open).not.toHaveBeenCalled();
    await coldService.open(id);
    expect(open).toHaveBeenCalledOnce();
    expect((await coldService.artifacts(id)).turns).toHaveLength(1);
  } finally {
    await cold?.registry.dispose();
    await host.registry.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
