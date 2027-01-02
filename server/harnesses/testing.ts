import assert from 'node:assert/strict';
import type { ModelDto, SessionAdapter, SessionHandle, SessionSnapshotDto } from './index.js';
import { validateHandle, type ExpectedIdentity } from './identity.js';

type FirstTurnOptions = { message: string; timeoutMs?: number };
type FirstTurnCheck = Required<FirstTurnOptions> & { previews: ModelDto[] };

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
  { cwd, firstTurn }: { cwd: string; firstTurn?: FirstTurnOptions },
): Promise<void> {
  const check = validateFirstTurnOptions(firstTurn);
  assert.equal(adapter.webIdentity, 'host', 'adapter.webIdentity must be host');
  assert.ok(adapter.harness.id, 'descriptor must have an id');
  const sessionId = 'harness-contract-check';
  const handle = check
    ? await prepareFirstTurn(adapter, { cwd, sessionId }, check)
    : await adapter.create({ cwd, sessionId });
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
    const messages = await withDeadline(handle.messages(), check?.timeoutMs);
    assert.deepEqual(messages, [], 'new empty session must have no messages');
    const subscription = handle.subscribe(() => {});
    assert.equal(typeof subscription, 'function', 'subscribe must return an unsubscribe function');
    unsubscribe = subscription;
    if (check) {
      const prepared = adapter.prepareDraft ? state : undefined;
      await checkFirstTurn(handle, { ...identity, nativeId }, check, prepared);
    }
  } finally {
    try {
      unsubscribe?.();
    } finally {
      await withDeadline(handle.dispose(), check?.timeoutMs);
    }
  }
}

/** Validate and snapshot explicit intent before any adapter call. */
function validateFirstTurnOptions(firstTurn?: FirstTurnOptions): FirstTurnCheck | undefined {
  if (firstTurn === undefined) return;
  const message = firstTurn?.message;
  assert.ok(typeof message === 'string' && message.trim(), 'firstTurn.message must be nonblank');
  const { timeoutMs = 5000 } = firstTurn;
  assert.ok(
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60_000,
    'firstTurn.timeoutMs must be an integer from 1 to 60000',
  );
  return { message, timeoutMs, previews: [] };
}

async function withDeadline<T>(operation: Promise<T>, ms?: number): Promise<T> {
  if (ms === undefined) return operation;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('First-turn contract check timed out; native outcome may be uncertain')),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const modelIdentity = ['provider', 'id', 'name'] as const;
function rememberPreview(previews: ModelDto[], value: ModelDto | undefined) {
  if (value === undefined) return;
  for (const key of modelIdentity)
    assert.ok(
      value && typeof value[key] === 'string' && value[key].trim(),
      `draft current.${key} must be nonblank`,
    );
  // Snapshot the identity even when the driver updates DTOs in place.
  previews.push({ ...value });
}

async function prepareFirstTurn(
  adapter: SessionAdapter,
  input: { cwd: string; sessionId: string },
  { previews, timeoutMs }: FirstTurnCheck,
): Promise<SessionHandle> {
  if (adapter.modelCatalog) {
    const catalog = await withDeadline(adapter.modelCatalog(input.cwd), timeoutMs);
    rememberPreview(previews, catalog.current);
  }
  const creation = adapter.prepareDraft ? adapter.prepareDraft(input) : adapter.create(input);
  try {
    return await withDeadline(creation, timeoutMs);
  } catch (error) {
    // A timeout cannot cancel a driver's creation; retire a late owner, never retry.
    void creation.then((late) => late.dispose()).catch(() => {});
    throw error;
  }
}

async function checkFirstTurn(
  handle: SessionHandle,
  identity: ExpectedIdentity,
  { message, timeoutMs, previews }: FirstTurnCheck,
  prepared: SessionSnapshotDto | undefined,
) {
  if (prepared) {
    rememberPreview(previews, prepared.model);
    if (handle.modelOperations) {
      const catalog = await withDeadline(handle.modelOperations.list(), timeoutMs);
      rememberPreview(previews, catalog.current);
    }
  }
  const executionId = 'harness-contract-first-turn';
  const receipt = await withDeadline(
    handle.prompt({
      executionId,
      message,
      mode: 'prompt',
      attachments: [],
      clientMessageId: 'harness-contract-first-message',
    }),
    timeoutMs,
  );
  assert.equal(receipt.sessionId, identity.sessionId, 'first-turn receipt must match sessionId');
  assert.equal(receipt.executionId, executionId, 'first-turn receipt must match executionId');
  assert.equal(receipt.acknowledgement, 'accepted', 'first turn must have confirmed native admission');
  const observed = validateHandle(handle, identity).model;
  for (const draftModel of previews) {
    for (const key of modelIdentity)
      assert.equal(
        observed?.[key],
        draftModel[key],
        `first accepted turn model.${key} must match draft current`,
      );
  }
}
