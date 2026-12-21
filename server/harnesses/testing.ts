import assert from 'node:assert/strict';
import type { SessionAdapter } from './index.js';
import { validateHandle } from './identity.js';

/**
 * Smoke-check a real driver's empty-session contract, without prompting, resuming,
 * model discovery, or creating additional sessions. Opens and retires ONE real
 * empty session and may write native state; disposal does not promise deletion.
 * Run only with an isolated fake CLI/profile fixture, never a live provider.
 *
 * @example
 * import { checkSessionAdapter } from '@ashwin-pc/pi-web/harnesses/testing';
 * await checkSessionAdapter(adapter, { cwd: isolatedWorkspace });
 */
export async function checkSessionAdapter(adapter: SessionAdapter, { cwd }: { cwd: string }): Promise<void> {
  assert.equal(adapter.webIdentity, 'host', 'adapter.webIdentity must be host');
  assert.ok(adapter.harness.id, 'descriptor must have an id');
  const sessionId = 'harness-contract-check';
  const handle = await adapter.create({ cwd, sessionId });
  let unsubscribe: (() => void) | undefined;
  try {
    assert.equal(handle.sessionId, sessionId, 'handle.sessionId must retain the injected web identity');
    const state = validateHandle(handle, { sessionId, harnessId: adapter.harness.id, cwd });
    assert.equal(state.phase, 'idle', 'new session must have an idle phase');
    assert.equal(state.activity, 'idle', 'empty session must be idle');
    assert.equal(state.isStreaming, false, 'empty session must not be streaming');
    assert.deepEqual(state.pendingInteractions, [], 'empty session must not request interaction');
    assert.ok(JSON.parse(JSON.stringify(state)), 'snapshot must be JSON serializable');
    assert.deepEqual(await handle.messages(), [], 'new empty session must have no messages');
    const subscription = handle.subscribe(() => {});
    assert.equal(typeof subscription, 'function', 'subscribe must return an unsubscribe function');
    unsubscribe = subscription;
  } finally {
    try { unsubscribe?.(); } finally { await handle.dispose(); }
  }
}
