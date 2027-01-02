import { expect, it } from 'vitest';
import { listeningOrigin, startAntigravityHostApp } from './fixtures/antigravityHostApp.js';

it('waits for a complete loopback port from the owned server before probing it', () => {
  const partial = 'pi-web listening on http://127.0.0.1:4321';
  expect(listeningOrigin('', 0, 0)).toBeUndefined();
  expect(listeningOrigin(partial, 0, 0)).toBeUndefined();
  expect(listeningOrigin(`${partial}0\n`, 0, 0)).toBe('http://127.0.0.1:43210');
  expect(listeningOrigin('pi-web listening on http://127.0.0.2:43210\n', 0, 0)).toBeUndefined();
});

it('only probes a packaged supervisor after both configured listeners are ready', () => {
  const supervisor = '[supervisor] listening on http://127.0.0.1:41000\n';
  const server = '[server] pi-web listening on http://127.0.0.1:42000\n';
  expect(listeningOrigin(server, 41000, 42000)).toBeUndefined();
  expect(listeningOrigin(supervisor, 41000, 42000)).toBeUndefined();
  expect(listeningOrigin(supervisor + server, 41000, 42001)).toBeUndefined();
  expect(listeningOrigin(supervisor + server, 41000, 42000)).toBe('http://127.0.0.1:41000');
});

it('owns distinct kernel-assigned source ports and keeps normal origin authentication', async () => {
  const apps: Awaited<ReturnType<typeof startAntigravityHostApp>>[] = [];
  try {
    const starts = await Promise.allSettled([0, 1].map(async () => {
      apps.push(await startAntigravityHostApp({ PI_WEB_HARNESSES: '["pi"]' }));
    }));
    for (const result of starts) if (result.status === 'rejected') throw result.reason;
    expect(apps).toHaveLength(2);
    expect(new Set(apps.map(app => app.origin)).size).toBe(2);
    for (const app of apps) {
      expect(Number(new URL(app.origin).port)).toBeGreaterThan(0);
      const state = await app.request('/api/state');
      expect(state.status).toBe(200);
      expect(state.body.cwd).toBe(app.cwd);
      const rejected = await fetch(app.origin + '/api/sessions/new', {
        method: 'POST', headers: {
          origin: 'http://untrusted.example', 'content-type': 'application/json',
          'x-ag-fixture-user': 'synthetic-owner',
        }, body: JSON.stringify({ sessionId: state.body.sessionId, cwd: app.cwd, harnessId: 'pi' }),
      });
      expect(rejected.status).toBe(403);
    }
  } finally { await Promise.all(apps.map(app => app.stop())); }
}, 30_000);
