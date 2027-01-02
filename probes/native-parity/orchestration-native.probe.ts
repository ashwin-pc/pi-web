import { it, expect } from 'vitest';
import { join } from 'node:path';
import { findPeer, readObserved } from '../../tests/native-harness/fixtures/codex-peer-control.js';
import { waitAntigravityPeerReady, readAntigravityPeerJournal } from '../../tests/native-harness/fixtures/antigravityPeerControl.js';
import { extensionHost } from './extensionHost.js';

// A registration prerequisite, not proof that a worker ran. Do not inject a
// successful call or assert an unavailable endpoint as the expected outcome.
for (const harness of ['codex', 'antigravity'] as const) {
  it(`${harness}: installed orchestration and Notepad tools remain available`, async () => {
    const app = await extensionHost();
    try {
      const initial = (await app.request('/api/state')).body.sessionId;
      const required = expect.arrayContaining(['notepad', 'sessions']);
      const pi = await app.request(`/api/session/context?sessionId=${initial}`);
      expect(pi.status).toBe(200);
      expect(pi.body.tools.activeNames).toEqual(required);
      const created = await app.request('/api/sessions/new', { sessionId: initial, cwd: app.cwd, harnessId: harness });
      expect(created.status).toBe(200);
      const id = created.body.sessionId;
      let registration: Record<string, unknown>;
      if (harness === 'codex') {
        const peer = await findPeer(join(app.root, 'codex-peer'), r => r.direction === 'client' && r.message.method === 'thread/start');
        const start = (await readObserved(peer)).find(r => r.direction === 'client' && r.message.method === 'thread/start');
        expect(start).toBeDefined();
        registration = { dynamicTools: start!.message.params.dynamicTools?.length ?? 0 };
      } else {
        const peer = await waitAntigravityPeerReady(app.peers);
        const journal = await readAntigravityPeerJournal(peer.directory);
        const start = journal.find(r => r.event === 'frame_received' && (r.frame as { method?: string }).method === 'session/new');
        expect(start).toBeDefined();
        registration = { mcpServers: (start!.frame as { params: { mcpServers: unknown[] } }).params.mcpServers.length };
      }
      const health = await app.request(`/api/extensions/status?sessionId=${id}`);
      const inventory = await app.request(`/api/session/context?sessionId=${id}`);
      const panel = await app.request('/api/web-contributions/invoke', { sessionId: id, key: 'global-notepad', slot: 'panel' });
      const evidence = { harness, ...registration, extensionStatus: health.status, context: inventory.status, notepadPanel: panel.status };
      expect.soft(inventory.body.tools?.activeNames ?? [], JSON.stringify(evidence)).toEqual(required);
      expect.soft(health.status).toBe(200);
      expect.soft(panel.body.ok).toBe(true);
    } finally { await app.stop(); }
  }, 60_000);
}
