import { expect, it } from 'vitest';
import { mkdtemp, realpath, readdir, readFile, rm } from 'node:fs/promises';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadHarnesses } from '../../server/harnesses/load.js';

async function configured(env: NodeJS.ProcessEnv) {
  const { registry } = await loadHarnesses({
    appDir: process.cwd(), agentDir: tmpdir(), bindingsFile: join(tmpdir(), 'unused.json'),
    globalCwd: () => tmpdir(), clientCount: () => 0,
    sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
  }, env);
  return registry.adapters;
}
import { captureLaunch } from '../../harnesses/antigravity/launch.js';
import { permission } from '../../harnesses/antigravity/permissions.js';

it('selects the ordered sample drivers with no profile or native process on catalog construction', async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-catalog-')));
 try {
  const env = { PI_WEB_HARNESSES: '["codex","antigravity"]', PI_WEB_CODEX_COMMAND: process.execPath, PI_WEB_CODEX_ARGS: JSON.stringify([join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')]), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_ANTIGRAVITY_COMMAND: process.execPath, PI_WEB_ANTIGRAVITY_GEMINI_DIR: join(root, 'managed-profile') };
  expect((await configured({ ...env, PI_WEB_HARNESSES: '["codex"]' })).map(a => a.harness.id)).toEqual(['codex']);
  expect((await configured({ ...env, PI_WEB_HARNESSES: '["antigravity"]' })).map(a => a.harness.id)).toEqual(['antigravity']);
  const all = await configured(env); expect(all.map(a => a.harness.id)).toEqual(['codex', 'antigravity']);
  expect(all[1].harness).toMatchObject({ available: true, capabilities: { queue: false, attachments: false, models: false, lifecycle: { coldOpen: { status: 'deferred' } } } });
  const unavailable = await configured({ ...env, PI_WEB_ANTIGRAVITY_COMMAND: join(root, 'missing') }); expect(unavailable[1].harness.available).toBe(false);
  expect(await readdir(root)).toEqual([]);
 } finally { await rm(root, { recursive: true, force: true }); }
});
it('disabling the preview preserves native ownership and leaves Pi usable across a server restart', async () => {
  let app = await startAntigravityHostApp();
  try {
    const pi = (await app.request('/api/state')).body.sessionId;
    const ids: string[] = [];
    for (const [harnessId, deferred] of [['codex', false], ['antigravity', true]] as const) {
      const created = await app.request('/api/sessions/new', { sessionId: pi, cwd: app.cwd, harnessId, deferred });
      expect(created.status).toBe(200);
      ids.push(created.body.sessionId);
    }
    const bindings = join(app.root, 'bindings.json');
    const before = await readFile(bindings, 'utf8');
    const peers = join(app.root, 'codex-peer/peers');
    const beforePeers = await readdir(peers);
    expect(beforePeers).toHaveLength(1);
    app = await app.restart({ PI_WEB_HARNESSES: '["pi"]' });
    expect((await app.request('/api/harnesses')).body.harnesses).toMatchObject([{ id: 'pi' }]);
    for (const sessionId of ids) {
      const opened = await app.request('/api/sessions/open', { sessionId });
      expect(opened.status).toBe(409);
      expect(opened.body.error).toContain('no fallback');
      const sent = await app.request('/api/prompt', { sessionId, clientMessageId: 'disabled-test', creationRevision: 0, message: 'Do not send this to Pi' });
      expect(sent.status).toBe(409);
    }
    expect((await app.request('/api/sessions/open', { sessionId: pi })).body.sessionId).toBe(pi);
    expect(JSON.stringify((await app.request(`/api/messages?sessionId=${pi}`)).body)).not.toContain('Do not send this to Pi');
    expect(await readFile(bindings, 'utf8')).toBe(before);
    expect(await readdir(peers)).toEqual(beforePeers);
    expect(await readdir(app.peers)).toEqual([]);
  } finally { await app.stop(); }
}, 30_000);

it('invalid trusted args fail before launch rather than silently falling back', async () => {
 for (const value of ['{}', '[1]', '"acp"', 'invalid']) await expect(configured({ PI_WEB_HARNESSES: '["antigravity"]', PI_WEB_ANTIGRAVITY_COMMAND: process.execPath, PI_WEB_ANTIGRAVITY_ARGS: value })).rejects.toThrow();
});
it.each(['--gemini_dir=/elsewhere', '--app_data_dir=other', '--cli_log_file=/elsewhere', '--disable_telemetry=false', '--cli-dir-name=other'])('forbids managed-isolation alias override %s', flag => {
 expect(() => captureLaunch({ command: process.execPath, args: ['acp', flag] })).toThrow('managed launch flags');
});
it('classifies broader ACP always grants so the existing host rejects them instead of treating them as once-only', () => {
 const mapped = permission({ sessionId: 'native', toolCall: { title: 'Controlled permission' }, options: [{ optionId: 'a', name: 'Once', kind: 'allow_once' }, { optionId: 'b', name: 'Always', kind: 'allow_always' }, { optionId: 'c', name: 'Reject always', kind: 'reject_always' }] }, 1, 'web', 'native', 'execution', 1000);
 expect(mapped.request.choices?.map(c => c.persistence)).toEqual(['request', 'durable', 'durable']);
});
