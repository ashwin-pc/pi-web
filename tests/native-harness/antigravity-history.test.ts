import { expect, it } from 'vitest';
import { initialSnapshot } from '../../server/bundled/antigravity/capabilities.js';
import { AntigravityHistory } from '../../server/bundled/antigravity/history.js';
import type { AcpTransport } from '../../server/bundled/antigravity/transport.js';

// These non-restoring paths must not make any transport request.
const noRpc = new Proxy({} as AcpTransport, {
  get() {
    throw new Error('Unexpected native transport access');
  },
});
async function completedHistory(loadSession = true) {
  const snapshot = initialSnapshot('/synthetic/workspace', 'host-id', 'antigravity');
  const history = new AntigravityHistory(snapshot);
  await history.prepare({ agentCapabilities: { loadSession } }, noRpc, snapshot.cwd, '/synthetic/profile');
  await history.finish('native-id', '/synthetic/profile');
  history.projection.begin('execution', 'Synthetic question');
  history.projection.update(
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Synthetic answer' } },
    'execution',
  );
  history.projection.finish('end_turn');
  return { history, snapshot };
}
it('retains exact witness while transient invalidation allows a later verified refresh', async () => {
  const { history, snapshot } = await completedHistory();
  history.refreshWitness();
  const witness = snapshot.nativeSession.replayWitness;
  expect(witness).toMatch(/^v1:[0-9a-f]{64}$/);
  history.invalidateWitness();
  expect(snapshot.nativeSession).toMatchObject({ status: 'live-only' });
  expect(snapshot.nativeSession.replayWitness).toBeUndefined();
  history.refreshWitness();
  expect(snapshot.nativeSession.replayWitness).toBe(witness);
});
it('permanent invalidation cannot mint a witness again', async () => {
  const { history, snapshot } = await completedHistory();
  history.refreshWitness();
  history.invalidateWitness(true);
  history.refreshWitness();
  expect(snapshot.nativeSession.replayWitness).toBeUndefined();
  expect(snapshot.nativeSession.status).toBe('live-only');
});
it('does not certify completed text when native load support is absent', async () => {
  const { history, snapshot } = await completedHistory(false);
  history.refreshWitness();
  expect(snapshot.nativeSession.replayWitness).toBeUndefined();
});
it('rejects unadvertised restore before issuing a native request or replacing identity', async () => {
  const snapshot = initialSnapshot('/synthetic/workspace', 'host-id', 'antigravity');
  const history = new AntigravityHistory(snapshot);
  await expect(
    history.prepare({}, noRpc, snapshot.cwd, '/synthetic/profile', {
      harnessId: 'antigravity',
      sessionId: 'retained-id',
      persistence: 'persistent',
      status: 'resumable',
      replayWitness: 'retained-witness',
    }),
  ).rejects.toThrow(/load replay is not advertised/);
  expect(snapshot.nativeSession.sessionId).toBeUndefined();
  expect(history.restoring).toBeUndefined();
});
