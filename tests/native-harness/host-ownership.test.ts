import { expect, it } from 'vitest';
import { join } from 'node:path';
import WebSocket from 'ws';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { loadHarnesses } from '../../server/harnesses/load.js';

it('an explicit switch retires only the old managed draft, never the server default entry point', async () => {
  const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["codex","pi"]' });
  try {
    const { body: initial } = await app.request('/api/state');
    expect(initial).toMatchObject({ harnessId: 'codex', isCreationDraft: true });
    const selected = await app.request('/api/session/selection', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: 'pi', creationRevision: initial.creationRevision });
    expect(selected.status).toBe(200);
    expect(selected.body.capabilities.harness).toBe('pi');
    expect(selected.body.sessionId).not.toBe(initial.sessionId);
    expect((await app.request('/api/state?sessionId=' + initial.sessionId)).status).toBe(404);
    const landing = await app.request('/api/state');
    expect(landing.status).toBe(200);
    expect(landing.body).toMatchObject({ harnessId: 'codex', isCreationDraft: true });
    expect(landing.body.sessionId).not.toBe(initial.sessionId);
    expect((await app.request('/api/new-chat', { deferred: true })).body.harnessId).toBe('codex');
    expect((await app.request('/api/state?sessionId=' + selected.body.sessionId)).body.capabilities.harness).toBe('pi');
    expect(await readdir(app.peers)).toEqual([]);
  } finally { await app.stop(); }
}, 30000);

it('deleting the initial draft leaves HTTP and a ticketed websocket on the same fresh default', async () => {
  const app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["antigravity"]' });
  try {
    const { sessionId } = (await app.request('/api/state')).body;
    expect((await app.request('/api/sessions/delete', { sessionId })).status).toBe(200);
    expect((await app.request(`/api/state?sessionId=${sessionId}`)).status).toBe(404);
    const fresh = (await app.request('/api/state')).body;
    expect(fresh).toMatchObject({ harnessId: 'antigravity', isCreationDraft: true });
    expect(fresh.sessionId).not.toBe(sessionId);
    const { ticket } = (await app.request('/api/ws-ticket', {})).body;
    const ws = new WebSocket(`${app.origin.replace('http:', 'ws:')}/ws?ticket=${ticket}`,
      { headers: { origin: app.origin, 'x-ag-fixture-user': 'synthetic-owner' } });
    try {
      const first = await new Promise<string>((resolve, reject) => {
        ws.once('message', data => resolve(data.toString()));
        ws.once('error', reject);
        ws.once('close', code => reject(new Error(`Closed before hello: ${code}`)));
      });
      expect(JSON.parse(first)).toMatchObject({ type: 'hello', sessionId: fresh.sessionId });
    } finally { ws.close(); }
    expect(await readdir(app.peers)).toEqual([]);
  } finally { await app.stop(); }
}, 30000);

it('a different default never takes over a saved ID; unmodified startup drafts are reused after reboot', async () => {
  let app = await startAntigravityHostApp({ PI_WEB_HARNESSES: '["pi"]' });
  try {
    const old = (await app.request('/api/state')).body.sessionId;
    app = await app.restart({ PI_WEB_HARNESSES: '["antigravity"]' });
    const initial = (await app.request('/api/state')).body;
    expect(initial.harnessId).toBe('antigravity');
    expect((await app.request('/api/prompt', { sessionId: old, message: 'old Pi id' })).status).toBe(404);
    app = await app.restart();
    expect((await app.request('/api/state')).body.sessionId).toBe(initial.sessionId);
    expect(await readdir(app.peers)).toEqual([]);
    app = await app.restart({ PI_WEB_HARNESSES: '["codex"]' });
    expect((await app.request('/api/sessions/open', { sessionId: initial.sessionId })).status).toBe(409);
    expect((await app.request('/api/prompt', { sessionId: initial.sessionId, message: 'old AG id' })).status).toBe(409);
    expect((await app.request('/api/session/selection', { sessionId: initial.sessionId, harnessId: 'codex', cwd: app.cwd })).status).toBe(409);
    expect((await app.request('/api/state')).body.harnessId).toBe('codex');
    expect(await readdir(app.peers)).toEqual([]);
    expect(JSON.parse(await readFile(join(app.root, 'bindings.json'), 'utf8')).drafts.find((d: {id: string}) => d.id === initial.sessionId).harnessId).toBe('antigravity');
  } finally { await app.stop(); }
}, 30000);

it('external drivers cannot claim bundled names, duplicate an owner, or register without a create method', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-modules-'));
  const deps = { appDir: dir, agentDir: dir, bindingsFile: join(dir, 'bindings.json'), globalCwd: () => dir, clientCount: () => 0,
    sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} } };
  try {
    const source = join(import.meta.dirname, 'fixtures/external-harness.mjs');
    const other = join(dir, 'other.mjs'); await copyFile(source, other);
    const load = (...specifiers: string[]) => loadHarnesses(deps, { PI_WEB_HARNESSES: JSON.stringify(specifiers) });
    await expect(load(source, other)).rejects.toThrow(/duplicate harness/);
    const bad = async (name: string) => {
      const path = join(dir, name + '.mjs');
      await writeFile(path, `export default host => host.sessions({webIdentity:'host',harness:{id:'${name}',name:'Example',enabled:true,available:true,capabilities:{harness:'${name}'}}})`);
      return load(path);
    };
    await expect(bad('pi')).rejects.toThrow(/reserved/);
    await expect(bad('incomplete')).rejects.toThrow(/create/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
