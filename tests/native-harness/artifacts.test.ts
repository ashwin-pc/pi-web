import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHarnesses } from '../../server/harnesses/load.js';
import { HarnessSessionService } from '../../server/session/harnessService.js';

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
