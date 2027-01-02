import assert from 'node:assert/strict';
import type { ModelDto, SessionAdapter, SessionHandle } from './index.js';
import { validateHandle } from './identity.js';

/**
 * Smoke-check a real driver's empty-session contract, without prompting, resuming,
 * model discovery, or creating additional sessions. Opens and retires ONE real
 * empty session and may write native state; disposal does not promise deletion.
 * Run only with an isolated fake CLI/profile fixture, never a live provider.
 * Explicit firstTurn mode also discovers/prepares and sends ONE controlled prompt.
 * It requires confirmed admission, not completion; it never selects or grants.
 *
 * @example
 * import { checkSessionAdapter } from '@ashwin-pc/pi-web/harnesses/testing';
 * await checkSessionAdapter(adapter, { cwd: isolatedWorkspace });
 */
export async function checkSessionAdapter(
  adapter: SessionAdapter,
  {
    cwd,
    firstTurn,
  }: {
    cwd: string;
    firstTurn?: { message: string; timeoutMs?: number };
  },
): Promise<void> {
  // Validate explicit intent before discovery, creation or any other adapter call.
  if (firstTurn !== undefined) {
    assert.ok(
      firstTurn && typeof firstTurn.message === 'string' && firstTurn.message.trim(),
      'firstTurn.message must be nonblank',
    );
    assert.ok(
      firstTurn.timeoutMs === undefined ||
        (Number.isSafeInteger(firstTurn.timeoutMs) &&
          firstTurn.timeoutMs > 0 &&
          firstTurn.timeoutMs <= 60_000),
      'firstTurn.timeoutMs must be an integer from 1 to 60000',
    );
  }
  const bounded = async <T>(operation: Promise<T>): Promise<T> => {
    if (!firstTurn) return operation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('First-turn contract check timed out; native outcome may be uncertain')),
            firstTurn.timeoutMs ?? 5000,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  assert.equal(adapter.webIdentity, 'host', 'adapter.webIdentity must be host');
  assert.ok(adapter.harness.id, 'descriptor must have an id');
  const sessionId = 'harness-contract-check';
  const previews: ModelDto[] = [];
  const rememberPreview = (value: ModelDto | undefined) => {
    if (value === undefined) return;
    for (const key of ['provider', 'id', 'name'] as const)
      assert.ok(
        value && typeof value[key] === 'string' && value[key].trim(),
        `draft current.${key} must be nonblank`,
      );
    // Snapshot the identity even when the driver updates DTOs in place.
    previews.push({ ...value });
  };
  if (firstTurn && adapter.modelCatalog) {
    const catalog = await bounded(adapter.modelCatalog(cwd));
    rememberPreview(catalog.current);
  }
  const creation = Promise.resolve().then(() =>
    firstTurn && adapter.prepareDraft
      ? adapter.prepareDraft({ cwd, sessionId })
      : adapter.create({ cwd, sessionId }),
  );
  let handle: SessionHandle;
  try {
    handle = await bounded(creation);
  } catch (error) {
    // A timeout cannot cancel a driver's creation; retire a late owner, never retry.
    void creation.then((late) => late.dispose()).catch(() => {});
    throw error;
  }
  let unsubscribe: (() => void) | undefined;
  try {
    assert.equal(handle.sessionId, sessionId, 'handle.sessionId must retain the injected web identity');
    const identity = { sessionId, harnessId: adapter.harness.id, cwd };
    const state = validateHandle(handle, identity);
    const nativeId = state.nativeSession.sessionId;
    assert.equal(state.phase, 'idle', 'new session must have an idle phase');
    assert.equal(state.activity, 'idle', 'empty session must be idle');
    assert.equal(state.isStreaming, false, 'empty session must not be streaming');
    assert.deepEqual(state.pendingInteractions, [], 'empty session must not request interaction');
    assert.ok(JSON.parse(JSON.stringify(state)), 'snapshot must be JSON serializable');
    assert.deepEqual(await bounded(handle.messages()), [], 'new empty session must have no messages');
    const subscription = handle.subscribe(() => {});
    assert.equal(typeof subscription, 'function', 'subscribe must return an unsubscribe function');
    unsubscribe = subscription;
    if (firstTurn) {
      if (adapter.prepareDraft) {
        rememberPreview(state.model);
        if (handle.modelOperations) rememberPreview((await bounded(handle.modelOperations.list())).current);
      }
      const executionId = 'harness-contract-first-turn';
      const receipt = await bounded(
        handle.prompt({
          executionId,
          message: firstTurn.message,
          mode: 'prompt',
          attachments: [],
          clientMessageId: 'harness-contract-first-message',
        }),
      );
      assert.equal(receipt.sessionId, sessionId, 'first-turn receipt must match sessionId');
      assert.equal(receipt.executionId, executionId, 'first-turn receipt must match executionId');
      assert.equal(receipt.acknowledgement, 'accepted', 'first turn must have confirmed native admission');
      const observed = validateHandle(handle, { ...identity, nativeId }).model;
      for (const draftModel of previews) {
        for (const key of ['provider', 'id', 'name'] as const)
          assert.equal(
            observed?.[key],
            draftModel[key],
            `first accepted turn model.${key} must match draft current`,
          );
      }
    }
  } finally {
    try {
      unsubscribe?.();
    } finally {
      await bounded(handle.dispose());
    }
  }
}
