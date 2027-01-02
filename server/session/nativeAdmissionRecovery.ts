import type { Binding } from './bindingLedger.js';
import type { SessionHandle } from './native/adapter.js';

export interface RecoveredAdmission {
  checkpoint: string;
  nativeExecutionId: string;
  firstMessage?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function identifier(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

/** Snapshot one unambiguous checkpoint, not text, idle status or a lost lock. */
export function pendingAdmission(binding: Binding): string | undefined {
  if (binding.draft || binding.retired || binding.materializing || !binding.nativeSession.sessionId) return;
  const pending = Object.entries(binding.admissions ?? {}).filter(([, status]) => status === 'pending');
  if (pending.length !== 1 || !identifier(pending[0][0], 128)) return;
  const [checkpoint] = pending[0];
  // A legacy first submission is necessarily a prompt. Later opaque receipts
  // could instead be replacements whose fingerprints were lost with the owner.
  if (binding.pendingPromptId !== checkpoint && binding.firstSubmissionId !== checkpoint) return;
  return checkpoint;
}

/** Adapter history establishes exact client identity; the host independently
 * checks its current owner/checkpoint and the unique projected native user turn.
 * No negative result releases a checkpoint or authorizes another native send. */
export async function recoverPendingAdmission(
  binding: Binding,
  handle: SessionHandle,
  isCurrent: () => boolean,
): Promise<RecoveredAdmission | undefined> {
  const checkpoint = pendingAdmission(binding);
  if (!checkpoint || !handle.findAdmission || !isCurrent()) return;
  let proof: Record<string, unknown> | undefined;
  let messages;
  try {
    proof = record(await handle.findAdmission(checkpoint));
    if (
      !isCurrent() ||
      !proof ||
      proof.clientMessageId !== checkpoint ||
      !identifier(proof.nativeExecutionId, 4096) ||
      (proof.firstMessage !== undefined &&
        (typeof proof.firstMessage !== 'string' ||
          !proof.firstMessage.trim() ||
          proof.firstMessage.length > 64000))
    )
      return;
    messages = await handle.messages();
  } catch {
    return; // A failed read is uncertainty, never a definitive native refusal.
  }
  if (!isCurrent() || !Array.isArray(messages)) return;
  const users = messages.filter((message) => message?.role === 'user');
  const matching = users.filter((message) => message.nativeExecutionId === proof.nativeExecutionId);
  if (matching.length !== 1) return;
  if (proof.firstMessage !== undefined && users[0] !== matching[0]) return;
  return {
    checkpoint,
    nativeExecutionId: proof.nativeExecutionId,
    ...(typeof proof.firstMessage === 'string' ? { firstMessage: proof.firstMessage.slice(0, 240) } : {}),
  };
}
