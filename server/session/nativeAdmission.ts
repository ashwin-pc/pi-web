import {
  NativePromptRejectedError,
  type AdapterCreateInput,
  type SessionAdapter,
  type SessionHandle,
} from './native/adapter.js';
import type { SessionServiceEvent } from './native/dto.js';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';
import { SessionServiceError } from './errors.js';

/** The portion of a binding owned by the admission checkpoint. */
export interface AdmissionState {
  admissions?: Record<string, 'pending' | 'accepted'>;
  firstSubmissionId?: string;
  pendingPromptId?: string;
  materializing?: boolean;
  revision?: number;
}

/** Durable deduplication is checked before opening or mutating a native owner. */
export function admissionAlreadyAccepted(
  row: AdmissionState & { draft?: boolean; editReceipts?: Record<string, string> },
  input: { clientMessageId?: string; creationRevision?: number },
): boolean {
  if (!row.admissions) return false; // Legacy directly-created sessions allow id-less sends.
  const id = input.clientMessageId;
  if (!id && (row.draft || row.firstSubmissionId)) {
    throw new SessionServiceError('A clientMessageId is required for deferred-session admission', 400);
  }
  if (id && row.admissions[id] === 'accepted') {
    if (row.editReceipts && Object.hasOwn(row.editReceipts, id)) {
      throw new PromptNotSubmittedError(
        'That submission ID belongs to an unavailable earlier-message replacement. Check the conversation.',
      );
    }
    return true;
  }
  if (Object.values(row.admissions).includes('pending') || row.materializing) {
    throw new SessionServiceError('Previous admission is pending or uncertain; do not resubmit', 409);
  }
  if (!row.draft && input.creationRevision !== undefined) {
    throw new SessionServiceError(
      'The first prompt is already admitted; refresh before submitting a new prompt',
      409,
    );
  }
  if (Object.keys(row.admissions).length >= 4096) {
    throw new SessionServiceError('Admission history is full; create a new session', 409);
  }
  return false;
}

/** Only inside the serialized ledger write that owns this exact pending send. */
export function releaseRefusedAdmission(row: AdmissionState, id: string): void {
  if (row.admissions?.[id] !== 'pending') throw new Error('Missing pending native admission');
  if (row.materializing) {
    if (row.firstSubmissionId !== id) throw new Error('Different native draft admission');
    delete row.materializing;
    // A double-click queued behind the failed creation must not start another
    // process. Only an explicit Send from the refreshed draft can try again.
    row.revision = (row.revision ?? 0) + 1;
  }
  if (row.firstSubmissionId === id) delete row.firstSubmissionId;
  if (row.pendingPromptId === id) delete row.pendingPromptId;
  delete row.admissions[id];
}

/** Ephemeral proof for one dispatch on one live handle. Never reconstruct it
 * from a transcript prefix, a later execution or an idle status. */
export class NativeAdmission {
  private echo?: { execution: string; native: string };
  private terminal?: { native?: string };
  private pending?: { native?: string };
  private conflicting = false;

  constructor(
    readonly sessionId: string,
    readonly executionId: string,
    readonly checkpoint: string,
    readonly retainReceipt: boolean,
    readonly firstMessage: string,
  ) {}

  async send(handle: SessionHandle, message: string, sourceClientId?: string) {
    let receipt;
    try {
      receipt = await handle.prompt({
        message,
        mode: 'prompt',
        attachments: [],
        executionId: this.executionId,
        clientMessageId: this.checkpoint,
        sourceClientId,
      });
    } catch (error) {
      if (NativePromptRejectedError.is(error)) throw error;
      if (this.defer()) return 'confirmed';
      throw error;
    }
    if (receipt?.sessionId !== this.sessionId || receipt.executionId !== this.executionId) return 'invalid';
    if (receipt.acknowledgement === 'accepted' || receipt.acknowledgement === 'not-exposed')
      return 'confirmed';
    if (receipt.acknowledgement !== 'pending') return 'invalid';
    return this.defer(receipt.nativeExecutionId) ? 'confirmed' : 'pending';
  }

  /** Native events can precede the RPC result, even the whole turn. */
  observe(event: SessionServiceEvent): boolean {
    if (
      event.type === 'message_replace' &&
      event.final &&
      event.sessionId === this.sessionId &&
      event.message.role === 'user' &&
      event.executionId &&
      event.nativeExecutionId &&
      event.clientMessageId
    ) {
      // A turn that starts after the RPC times out may have its own execution
      // guard. Link it only by the owner's exact echoed client ID and turn.
      if (event.clientMessageId === this.checkpoint) {
        if (
          this.echo &&
          (this.echo.execution !== event.executionId || this.echo.native !== event.nativeExecutionId)
        ) {
          this.conflicting = true;
        }
        this.echo = { execution: event.executionId, native: event.nativeExecutionId };
      } else if (event.executionId === this.executionId) {
        this.conflicting = true;
      }
    }
    if (event.type !== 'execution_terminal') return false;
    const t = event.terminal;
    if (
      t.sessionId !== this.sessionId ||
      !t.executionId ||
      !['succeeded', 'failed', 'interrupted'].includes(t.outcome)
    )
      return false;
    if (t.executionId !== this.executionId && this.echo?.execution !== t.executionId) return false;
    if (this.echo && (this.echo.execution !== t.executionId || this.echo.native !== t.nativeExecutionId))
      return false;
    if (this.terminal && this.terminal.native !== t.nativeExecutionId) this.conflicting = true;
    this.terminal = { native: t.nativeExecutionId };
    return this.proven();
  }

  defer(nativeExecutionId?: string): boolean {
    this.pending = { native: nativeExecutionId };
    return this.proven();
  }

  proven(): boolean {
    return (
      !this.conflicting &&
      !!this.pending &&
      !!this.terminal &&
      (this.pending.native === undefined || this.pending.native === this.terminal.native)
    );
  }
}

/** Creation receives no prompt text. Once a handle is registered or returned,
 * identity checks and setup belong to the owner, not this refusal path. */
export async function createForAdmission(
  adapter: SessionAdapter,
  input: Pick<AdapterCreateInput, 'cwd' | 'sessionId'>,
  release: () => Promise<void>,
) {
  let registered = false;
  try {
    return await adapter.create({
      ...input,
      onRegistered: () => {
        registered = true;
      },
    });
  } catch (error) {
    if (registered) throw error;
    await release();
    throw new PromptNotSubmittedError(
      error instanceof Error ? error.message : 'Native session setup failed. No prompt was submitted.',
    );
  }
}
