import { randomUUID } from 'node:crypto';
import { validateHandle, type ExpectedIdentity } from '../harnesses/identity.js';
import type { Binding } from './bindingLedger.js';
import { applyApprovalMode } from './approvalModes.js';
import { SessionServiceError } from './errors.js';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';
import {
  admissionAlreadyAccepted,
  createForAdmission,
  NativeAdmission,
  releaseRefusedAdmission,
} from './nativeAdmission.js';
import { pendingAdmission, recoverPendingAdmission } from './nativeAdmissionRecovery.js';
import { NativePromptRejectedError, type SessionHandle } from './native/adapter.js';
import type { SessionServiceEvent } from './native/dto.js';
import type { JsonValue } from './dto.js';
import type { NativeBindingPort, NativeEventPort, NativeInput } from './nativeRegistryPorts.js';
import type { NativeSettings } from './nativeSettings.js';

interface AdmissionPort extends NativeBindingPort, NativeEventPort {
  currentHandle(id: string): SessionHandle | undefined;
  hasHandle(id: string): boolean;
  isQuarantined(id: string): boolean;
  quarantine(id: string): void;
  hasFollowUps(id: string): boolean;
  isStopping(id: string): boolean;
  expected(binding: Binding): ExpectedIdentity;
  accepted(handle: SessionHandle, expected: ExpectedIdentity): Promise<SessionHandle>;
  get(id: string): Promise<SessionHandle>;
  attach(handle: SessionHandle): void;
  publish(handle: SessionHandle): Promise<void>;
}
type AdmissionSetup = Pick<
  NativeSettings,
  'prepared' | 'policies' | 'invalidSelections' | 'preparedFor' | 'preparedSelectionApplied' | 'draftState'
>;

/** Owns dispatch proof and durable checkpoint transitions, never the ledger. */
export class NativePromptAdmission {
  private readonly dispatches = new WeakMap<SessionHandle, NativeAdmission>();
  constructor(
    private readonly host: AdmissionPort,
    private readonly settings: AdmissionSetup,
  ) {}
  observe(handle: SessionHandle, event: SessionServiceEvent): void {
    const dispatch = this.dispatches.get(handle);
    if (!dispatch?.observe(event)) return;
    void this.host
      .serial(handle.sessionId, async () => {
        if (
          this.host.currentHandle(handle.sessionId) !== handle ||
          this.dispatches.get(handle) !== dispatch ||
          !dispatch.proven()
        )
          return;
        await this.confirmAdmission(handle, dispatch);
      })
      .catch(() => {
        if (!this.host.closing())
          this.host.emit({
            type: 'error',
            sessionId: handle.sessionId,
            error: 'Could not save native completion. Check the conversation; do not resubmit.',
          });
      });
  }
  async admit(id: string, input: NativeInput, executionId: string) {
    let b = this.host.binding(id);
    const receiptId = input.clientMessageId;
    if (admissionAlreadyAccepted(b, input)) return { sessionId: id, admission: 'confirmed' as const };
    if (b.draft) {
      if (
        input.creationRevision !== (b.revision || 0) ||
        input.attachments.length ||
        !input.message.trim() ||
        input.message.length > 64000
      )
        throw new SessionServiceError(
          'Creation configuration changed or input is unsupported; no native thread was created',
          409,
        );
      const policy = this.settings.policies.draft(id);
      if (
        this.host.adapter(b.harnessId).prepareDraft &&
        (this.settings.prepared.peek(id) || b.selectedModel || policy)
      ) {
        try {
          await this.settings.preparedFor(b);
          if (this.settings.invalidSelections.has(id))
            throw new SessionServiceError(
              'Saved model is unavailable; choose an advertised model before sending',
              409,
            );
        } catch (error) {
          throw new PromptNotSubmittedError(
            error instanceof Error ? error.message : String(error),
            error instanceof SessionServiceError ? error.status : 409,
          );
        } finally {
          this.settings.prepared.idle(id);
        }
      }
      await this.host.persist((rows) => {
        const row = rows.get(id)!;
        row.materializing = true;
        row.firstSubmissionId = receiptId;
        row.pendingPromptId = receiptId;
        row.admissions = { ...row.admissions, [receiptId!]: 'pending' };
      });
      const retained = this.settings.prepared.take(id);
      const owner =
        retained?.handle ??
        (await createForAdmission(this.host.adapter(b.harnessId), { sessionId: id, cwd: b.cwd }, async () => {
          await this.host.persist((rows) => releaseRefusedAdmission(rows.get(id)!, receiptId!));
          const draft = this.settings.draftState(this.host.binding(id));
          this.host.emit({
            type: 'wire',
            value: { type: 'state_changed', ...draft } as unknown as JsonValue,
          });
        }));
      const h = await this.host.accepted(owner, this.host.expected(b));
      try {
        await this.host.persist((rows) => {
          const row = rows.get(id)!;
          row.nativeSession = structuredClone(h.state().nativeSession);
          row.draft = false;
          delete row.materializing;
          delete row.draftModel;
        });
        this.settings.policies.forget(id);
        this.host.attach(h);
        if (policy) await applyApprovalMode(h, policy);
        if (b.selectedModel && !this.settings.preparedSelectionApplied(b, retained)) {
          if (!h.modelOperations?.supportsSelection())
            throw new SessionServiceError('Selected model cannot be applied by this adapter', 409);
          await h.modelOperations.select({
            kind: 'native',
            model: b.selectedModel,
            thinkingLevel: b.selectedThinkingLevel,
          });
        }
      } catch (error) {
        this.host.quarantine(id);
        if (!this.host.hasHandle(id)) {
          this.host.attach(h);
        }
        throw error;
      }
      b = this.host.binding(id);
    }
    const h = await this.host.get(id);
    if (
      this.settings.invalidSelections.has(id) ||
      input.attachments.length ||
      h.state().phase !== 'idle' ||
      !input.message.trim() ||
      this.host.isQuarantined(id)
    )
      throw new SessionServiceError(
        'Native prompt requires an idle, reconciled session and plain text; no request submitted',
        409,
      );
    if (b.nativeSession.replayWitness) {
      // Invalidate before any native mutation. A process crash
      // must never turn yesterday's valid prefix into proof of today's history.
      await this.host.persist((rows) => {
        const ref = rows.get(id)!.nativeSession;
        delete ref.replayWitness;
        ref.status = 'live-only';
      });
    }
    // A deferred first send already reserved its ID before creating the owner.
    // Direct-created legacy sessions may lack a caller ID. Give the driver a
    // real correlation ID too, separate from the stale-execution guard.
    const checkpoint = receiptId ?? randomUUID();
    if (b.admissions?.[checkpoint] !== 'pending')
      await this.host.persist((rows) => {
        const row = rows.get(id)!;
        row.pendingPromptId = checkpoint;
        row.admissions = { ...row.admissions, [checkpoint]: 'pending' };
      });
    const dispatch = new NativeAdmission(
      id,
      executionId,
      checkpoint,
      !!receiptId,
      input.message.slice(0, 240),
    );
    return this.dispatchAdmitted(h, dispatch, input);
  }
  private async dispatchAdmitted(h: SessionHandle, dispatch: NativeAdmission, input: NativeInput) {
    const { sessionId: id, checkpoint } = dispatch;
    this.dispatches.set(h, dispatch);
    let outcome;
    try {
      outcome = await dispatch.send(h, input.message, input.sourceClientId);
    } catch (error) {
      if (!NativePromptRejectedError.is(error)) {
        await this.host.publish(h);
        throw error;
      }
      this.dispatches.delete(h);
      // No native turn was started. Never discard another receipt or turn an
      // already-created thread back into a draft.
      await this.host.persist((rows) => releaseRefusedAdmission(rows.get(id)!, checkpoint));
      await this.host.publish(h);
      throw new PromptNotSubmittedError(error.message);
    }
    if (outcome !== 'confirmed') {
      if (outcome === 'invalid') this.dispatches.delete(h);
      // A 2xx response would discard the composer's recovery copy. Leave the
      // checkpoint pending across reopen and do not infer success from activity.
      await this.host.publish(h);
      throw new SessionServiceError(
        'Native prompt acceptance is uncertain. Check the conversation; do not resubmit.',
        409,
      );
    }
    return this.confirmAdmission(h, dispatch);
  }
  private async confirmAdmission(h: SessionHandle, dispatch: NativeAdmission) {
    const { sessionId: id, checkpoint, firstMessage } = dispatch;
    this.dispatches.delete(h);
    try {
      await this.host.persist((rows) => {
        const b = rows.get(id)!;
        if (b.admissions?.[checkpoint] !== 'pending') throw new Error('Missing native admission checkpoint');
        b.modified = new Date().toISOString();
        b.firstMessage ??= firstMessage;
        b.nativeSession = structuredClone(validateHandle(h, this.host.expected(b)).nativeSession);
        delete b.pendingPromptId;
        if (dispatch.retainReceipt) b.admissions[checkpoint] = 'accepted';
        else delete b.admissions[checkpoint];
      });
      await this.host.publish(h);
      return { sessionId: id, admission: 'confirmed' as const };
    } catch {
      this.host.quarantine(id);
      throw new SessionServiceError(
        'Native prompt may have been accepted but metadata persistence failed. Do not resubmit; explicitly reopen to reconcile.',
        500,
      );
    }
  }
  async reconcilePending(binding: Binding, handle: SessionHandle): Promise<void> {
    const checkpoint = pendingAdmission(binding);
    if (!checkpoint) return;
    const isCurrent = () => {
      if (
        this.host.closing() ||
        this.host.currentHandle(binding.id) !== handle ||
        this.host.hasFollowUps(binding.id) ||
        this.host.isStopping(binding.id)
      )
        return false;
      const current = this.host.binding(binding.id);
      if (
        current.harnessId !== binding.harnessId ||
        current.cwd !== binding.cwd ||
        current.nativeSession.sessionId !== binding.nativeSession.sessionId ||
        current.firstSubmissionId !== binding.firstSubmissionId ||
        pendingAdmission(current) !== checkpoint
      )
        return false;
      try {
        const state = validateHandle(handle, this.host.expected(current));
        return (
          state.phase === 'idle' &&
          !state.activeExecution &&
          !state.pendingInteractions.length &&
          !state.isStreaming &&
          !state.outputStreaming &&
          !state.isRetrying &&
          !state.isCompacting &&
          (!handle.modelOperations || handle.modelOperations.mutationState() === 'idle')
        );
      } catch {
        return false;
      }
    };
    const proof = await recoverPendingAdmission(binding, handle, isCurrent);
    if (!proof) return;
    try {
      await this.host.persist((rows) => {
        if (!isCurrent()) throw new Error('Native admission owner or checkpoint changed');
        const row = rows.get(binding.id)!;
        if (pendingAdmission(row) !== proof.checkpoint)
          throw new Error('Native admission checkpoint changed');
        delete row.pendingPromptId;
        row.admissions![proof.checkpoint] = 'accepted';
        row.firstMessage ??= proof.firstMessage;
        row.modified = new Date().toISOString();
        row.nativeSession = structuredClone(validateHandle(handle, this.host.expected(row)).nativeSession);
      });
      this.dispatches.delete(handle);
    } catch {
      this.host.quarantine(binding.id);
      throw new SessionServiceError(
        'Could not persist native admission evidence. Do not resubmit; explicitly reopen to reconcile.',
        500,
      );
    }
  }
}
