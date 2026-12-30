import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { loadHarnesses } from '../../server/harnesses/load.js';
import { HarnessSessionService } from '../../server/session/harnessService.js';
import { createSettingsStore } from '../../server/settings.js';
import * as sdk from '../../server/harnesses/index.js';

// No process launch, model discovery or real session data. The only existing
// owner is a file index. Resolving an unknown ID must never try an SDK session.
test('an unbound ID requires a positive claim; SDK features do not confer ownership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-web-provider-'));
  const runtime = vi
    .spyOn(ModelRuntime, 'create')
    .mockResolvedValue({ getError: () => undefined } as unknown as ModelRuntime);
  const create = vi.fn(async () => {
    throw Error('unexpected session load');
  });
  try {
    const host = await loadHarnesses(
      {
        appDir: process.cwd(),
        agentDir: root,
        bindingsFile: join(root, 'bindings.json'),
        globalCwd: () => root,
        clientCount: () => 0,
        sessionFactory: { create, list: async () => [] },
        sessionConfig: {
          settingsStore: createSettingsStore(join(root, 'settings.json')),
          defaultsFor: async () => ({}),
          finalizeCreatedSession: async () => {},
        },
      },
      { PI_WEB_HARNESSES: '["pi"]' },
    );
    await host.registry.initialize();
    const service = new HarnessSessionService(host);
    try {
      await expect(service.interactions('foreign')).rejects.toMatchObject({ status: 404 });
      await expect(service.open('foreign')).rejects.toMatchObject({ status: 404 });
      expect(create).not.toHaveBeenCalled();
      expect(host).not.toHaveProperty('storeOwner');
      expect(host).not.toHaveProperty('store');
    } finally {
      await service.disposeAll();
    }
  } finally {
    runtime.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

test('driver SDK exposes no process supervision, executable discovery or host registration internals', () => {
  expect(Object.keys(sdk).sort()).toEqual([
    'DEFAULT_APPROVAL_TIMEOUT_MS',
    'NativePromptRejectedError',
    'validQuestionResponse',
  ]);
});

test('a driver cannot return a hand-written registration that bypasses host validation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pi-web-provider-'));
  try {
    const path = join(root, 'fake.mjs');
    await writeFile(
      path,
      `export default host => ({descriptor: {id:'fake',name:'Fake',enabled:true,available:true,capabilities:{harness:'fake'}}})`,
    );
    await expect(
      loadHarnesses(
        {
          appDir: process.cwd(),
          agentDir: root,
          bindingsFile: join(root, 'bindings.json'),
          globalCwd: () => root,
          clientCount: () => 0,
          sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
        },
        { PI_WEB_HARNESSES: JSON.stringify([path]) },
      ),
    ).rejects.toThrow(/registration|sessions\(driver\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
