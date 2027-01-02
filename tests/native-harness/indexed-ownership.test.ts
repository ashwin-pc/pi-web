import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { loadHarnesses } from '../../server/harnesses/load.js';
import { HarnessSessionService } from '../../server/session/harnessService.js';

const reserved = 'd3660000-0000-8000-8000-000000000000';
const legacy = 'd3660000-0000-4000-8000-000000000000';
const disabled = 'cab79540-c6d8-4c76-8b14-496c3f9aee8e';
const retired = '22f84191-f5b8-4f34-bb77-bf77b5423560';

// Independent indexes exercise exactly the same host.sessions call as the bundled
// SDK owner. A lookup that reaches either index for a reserved ID is a failure.
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'independent-index-'));
  const modules = await Promise.all(
    ['orchard', 'meadow'].map(async (id) => {
      const path = join(root, `${id}.mjs`);
      await writeFile(
        path,
        `export default host => {
      if (!Object.isFrozen(host) || Object.keys(host).sort().join() !== 'agentDir,appDir,env,globalCwd,guidance,sessions') throw Error('privileged host');
      const id = '${id}', cwd = host.globalCwd();
      const harness = { id, name: id, capabilities: { harness: id }, available: true, enabled: true };
      const state = async sessionId => ({ sessionId, cwd, sessionFile: id + ':' + sessionId, capabilities: harness.capabilities });
      return host.sessions(Object.freeze({
        webIdentity: 'provider', harness,
        locate: async sessionId => {
          if (['${reserved}', '${disabled}', '${retired}'].includes(sessionId)) throw Error('index must not be probed');
          return [id, 'both', ...(id === 'orchard' ? ['${legacy}'] : [])].includes(sessionId) ? { cwd } : undefined;
        },
        list: async () => [id, 'both', '${reserved}', '${retired}'].map(key => ({ id: key, cwd, path: id + ':' + key, modified: '2026-01-01' })),
        start: async () => ({ sessionId: id }), create: async () => state(id), open: state, state,
        messages: async () => [], prompt: async sessionId => ({ sessionId }), abort: async sessionId => ({ sessionId }),
      }));
    }`,
      );
      return path;
    }),
  );
  const bindingsFile = join(root, 'bindings.json');
  const drafts = [disabled, retired].map((id) => ({
    id,
    cwd: root,
    draft: true,
    revision: 0,
    retired: id === retired,
    created: '2026-01-01',
    modified: '2026-01-01',
    harnessId: 'uninstalled',
    admissions: {},
    nativeSession: { harnessId: 'uninstalled', persistence: 'persistent', status: 'unmaterialized' },
  }));
  await writeFile(bindingsFile, JSON.stringify({ version: 1, bindings: [], drafts }));
  const load = async (order: string[]) => {
    const service = new HarnessSessionService(
      await loadHarnesses(
        {
          agentDir: root,
          appDir: process.cwd(),
          bindingsFile,
          globalCwd: () => root,
          clientCount: () => 0,
          sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
        },
        { PI_WEB_HARNESSES: JSON.stringify(order) },
      ),
    );
    await service.initialize();
    return service;
  };
  return { load, modules, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('independent immutable indexes are peers: changing the default changes New but never an existing owner', async () => {
  const { load, modules, cleanup } = await fixture();
  try {
    for (const tokens of [modules, [...modules].reverse()]) {
      const service = await load(tokens);
      try {
        const expected = tokens === modules ? 'orchard' : 'meadow';
        expect(service.landingId).toBe(expected);
        expect((await service.create()).sessionId).toBe(expected);
        expect((await service.create('missing-source')).sessionId).toBe(expected);
        await expect(service.create('missing-source', undefined, 'orchard')).rejects.toMatchObject({
          status: 404,
        });
        await expect(service.create(reserved)).rejects.toMatchObject({ status: 404 });
        await expect(service.create(disabled)).rejects.toMatchObject({ status: 409 });
        expect((await service.open('meadow')).capabilities.harness).toBe('meadow');
        expect((await service.open(legacy)).capabilities.harness).toBe('orchard');
        expect((await service.list()).map((row) => row.id).sort()).toEqual(
          [disabled, 'orchard', 'meadow'].sort(),
        );
        for (const [id, status] of [
          [reserved, 404],
          [retired, 404],
          [disabled, 409],
          ['both', 409],
          ['unknown', 404],
        ] as const) {
          await expect(service.open(id)).rejects.toMatchObject({ status });
          await expect(
            service.prompt(id, { message: 'never delivered', attachments: [], mode: 'prompt' }),
          ).rejects.toMatchObject({ status });
          await expect(service.web.forSession(id)).rejects.toMatchObject({ status });
        }
        await expect(service.web.forSession('meadow')).rejects.toMatchObject({ status: 501 });
      } finally {
        await service.disposeAll();
      }
    }
  } finally {
    await cleanup();
  }
});
