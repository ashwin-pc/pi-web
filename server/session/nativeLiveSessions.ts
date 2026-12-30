import { validateHandle, type ExpectedIdentity } from '../harnesses/identity.js';
import type { Binding } from './bindingLedger.js';
import { SessionServiceError } from './errors.js';
import { validQuestionResponse } from './native/questions.js';
import type { SessionHandle } from './native/adapter.js';
import type { SessionSnapshotDto, SessionServiceEvent as NativeServiceEvent } from './native/dto.js';
import type { BaseSessionStateDto, InteractionResponseDto, JsonValue } from './dto.js';
import { nativeRuntime } from './nativeProjection.js';
import type { NativeBindingPort, NativeEventPort } from './nativeRegistryPorts.js';

interface LivePort extends NativeBindingPort, NativeEventPort {
  owns(id: string): boolean;
  projectState(state: SessionSnapshotDto): BaseSessionStateDto;
  pendingCount(id: string): number;
  hasFollowUps(id: string): boolean;
  cancelFollowUps(id: string): void;
  observeAdmission(handle: SessionHandle, event: NativeServiceEvent): void;
  observeQueue(handle: SessionHandle, event: NativeServiceEvent): void;
  invalidateSelection(id: string): void;
  forgetPolicy(id: string): void;
}

/** Owns attached processes, ingress subscriptions, quarantine and live controls. */
export class NativeLiveSessions {
  private readonly live = new Map<string, SessionHandle>();
  private readonly subscriptions = new Map<string, () => void>();
  private readonly quarantined = new Set<string>();
  private readonly stopping = new Map<string, string>();
  constructor(private readonly host: LivePort) {}
  current(id: string): SessionHandle | undefined {
    return this.live.get(id);
  }
  has(id: string): boolean {
    return this.live.has(id);
  }
  isQuarantined(id: string): boolean {
    return this.quarantined.has(id);
  }
  quarantine(id: string): void {
    this.quarantined.add(id);
  }
  clearQuarantine(id: string): void {
    this.quarantined.delete(id);
  }
  isStopping(id: string): boolean {
    return this.stopping.has(id);
  }
  async reopen(id: string): Promise<SessionHandle> {
    const live = this.live.get(id);
    if (live && (live.state().phase === 'unavailable' || this.quarantined.has(id))) {
      if (
        live.state().activeExecution ||
        live.state().pendingInteractions.length ||
        this.host.hasFollowUps(id)
      ) {
        throw new SessionServiceError('This session still has pending work.', 409);
      }
      this.subscriptions.get(id)?.();
      this.subscriptions.delete(id);
      await live.dispose();
      if (live.retirementConfirmed?.() === false)
        throw new SessionServiceError('Could not confirm the original agent stopped.', 409);
      this.live.delete(id);
      this.host.forgetPolicy(id);
    }
    return this.get(id, true);
  }
  detachAll(): void {
    this.stopping.clear();
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
  }
  async dispose(): Promise<void> {
    await Promise.allSettled([...this.live.values()].map((handle) => handle.dispose()));
    this.live.clear();
  }
  attach(handle: SessionHandle) {
    this.subscriptions.get(handle.sessionId)?.();
    this.live.set(handle.sessionId, handle);
    let pending = false,
      dirty = false;
    this.subscriptions.set(
      handle.sessionId,
      handle.subscribe((event) => {
        if (this.host.closing() || this.live.get(handle.sessionId) !== handle) return;
        this.host.observeAdmission(handle, event);
        if (
          event.type === 'execution_terminal' &&
          this.stopping.get(handle.sessionId) === event.terminal.executionId
        ) {
          this.stopping.delete(handle.sessionId);
        }
        this.host.observeQueue(handle, event);
        if (event.type === 'error')
          this.host.emit({ type: 'error', sessionId: handle.sessionId, error: event.error });
        if (event.type === 'interaction' || event.type === 'interaction_resolved')
          this.host.emit({
            type: 'wire',
            value: { type: 'interactions_changed', sessionId: handle.sessionId },
          });
        dirty = true;
        if (pending) return;
        pending = true;
        void (async () => {
          try {
            while (dirty) {
              dirty = false;
              await this.publish(handle);
            }
          } catch {
            this.quarantined.add(handle.sessionId);
            this.host.emit({
              type: 'error',
              sessionId: handle.sessionId,
              error: 'Native state persistence failed. Do not resubmit; explicitly reopen this session.',
            });
          } finally {
            pending = false;
          }
        })();
      }),
    );
  }
  expected(b: Binding): ExpectedIdentity {
    return { sessionId: b.id, harnessId: b.harnessId, cwd: b.cwd, nativeId: b.nativeSession.sessionId };
  }
  async accepted(handle: SessionHandle, expected: ExpectedIdentity) {
    try {
      validateHandle(handle, expected);
      return handle;
    } catch (error) {
      if (this.live.get(handle.sessionId) !== handle) await handle.dispose();
      throw error;
    }
  }
  async get(id: string, explicit = false) {
    const live = this.live.get(id);
    if (live) return live;
    const b = this.host.binding(id),
      adapter = this.host.adapter(b.harnessId);
    const coldOpen = adapter.harness.capabilities.lifecycle?.coldOpen;
    // A driver with no blanket reopen guarantee may have verified this particular
    // completed history. Never probe legacy or in-flight sessions by ID alone.
    const witness = b.nativeSession.replayWitness;
    const verifyReplay =
      coldOpen?.status === 'deferred' &&
      b.nativeSession.status === 'resumable' &&
      typeof witness === 'string' &&
      witness.length > 0 &&
      witness.length <= 128 &&
      !Object.values(b.admissions ?? {}).includes('pending');
    // A lost first execution predating witnesses requires independent native
    // corroboration. Only explicit open (including saved-URL viewer bootstrap)
    // may attempt it, never state, Send or a retry.
    let recover = false;
    if (explicit && adapter.recoverInterrupted && adapter.canRecoverInterrupted) {
      try {
        recover =
          adapter.canRecoverInterrupted(
            Object.freeze({
              coldOpenStatus: coldOpen?.status,
              nativeStatus: b.nativeSession.status,
              persistence: b.nativeSession.persistence,
              hasReplayWitness: !!witness,
              materializing: !!b.materializing,
              firstMessage: b.firstMessage,
              firstSubmissionAccepted:
                !!b.firstSubmissionId && b.admissions?.[b.firstSubmissionId] === 'accepted',
              admissionCount: Object.keys(b.admissions ?? {}).length,
              hasEditReceipts: !!b.editReceipts,
            }),
          ) === true;
      } catch {
        /* An absent, invalid or failed policy never authorizes recovery. */
      }
    }
    if (coldOpen && coldOpen.status !== 'supported' && !verifyReplay && !recover)
      throw new SessionServiceError(
        `This ${adapter.harness.name} session is live-only in pi-web. ` +
          'Its original agent connection is no longer available, so it cannot be reopened here. ' +
          'Choose New session from Session actions to start a separate conversation. ' +
          'The original session has not been replaced.',
        501,
      );
    let h: SessionHandle | undefined;
    try {
      const input = { sessionId: id, cwd: b.cwd, nativeSession: structuredClone(b.nativeSession) };
      h = await this.accepted(
        await (recover ? adapter.recoverInterrupted!(input, b.firstMessage!) : adapter.open(input)),
        this.expected(b),
      );
      if (verifyReplay || recover) {
        const state = h.state(),
          messages = await h.messages();
        if (
          state.phase !== 'idle' ||
          state.activeExecution ||
          state.pendingInteractions.length ||
          state.nativeSession.status !== 'resumable' ||
          !state.nativeSession.replayWitness ||
          !messages.length ||
          (!recover && state.nativeSession.replayWitness !== witness)
        )
          throw new Error('Missing verified history');
      }
    } catch (error) {
      if (!verifyReplay && !recover) throw error;
      await h?.dispose();
      throw new SessionServiceError(
        `Could not verify the complete ${adapter.harness.name} history. The original session has not been replaced. Check the original agent profile or choose New session.`,
        409,
      );
    }
    try {
      if (b.selectedModel && h.state().phase === 'idle') {
        if (!h.modelOperations?.supportsSelection())
          throw new Error('Saved model selection cannot be restored by this adapter');
        await h.modelOperations.select({
          kind: 'native',
          model: b.selectedModel,
          thinkingLevel: b.selectedThinkingLevel,
        });
      }
    } catch {
      this.host.invalidateSelection(id);
    }
    this.attach(h);
    return h;
  }
  async publish(handle: SessionHandle) {
    if (this.host.closing() || this.live.get(handle.sessionId) !== handle) return;
    const prior = this.host.binding(handle.sessionId),
      snapshot = validateHandle(handle, this.expected(prior));
    if (JSON.stringify(snapshot.nativeSession) !== JSON.stringify(prior.nativeSession))
      await this.host.persist((rows) => {
        const b = rows.get(handle.sessionId)!;
        b.nativeSession = structuredClone(snapshot.nativeSession);
        b.modified = new Date().toISOString();
      });
    if (this.host.closing() || this.live.get(handle.sessionId) !== handle) return;
    this.host.emit({
      type: 'wire',
      value: {
        type: 'state_changed',
        ...this.host.projectState(snapshot),
        runtime: nativeRuntime(snapshot, this.host.pendingCount(handle.sessionId)),
        webContributions: [],
      } as unknown as JsonValue,
    });
    this.host.emit({
      type: 'wire',
      value: { type: 'session_transcript_changed', sessionId: handle.sessionId },
    });
  }
  async stop(id: string, expectedExecutionId?: string) {
    return this.host.serial(id, async () => {
      const h = await this.get(id);
      if (!expectedExecutionId || h.state().activeExecution?.id !== expectedExecutionId)
        throw new SessionServiceError('Stale or missing native execution guard', 409);
      this.stopping.set(id, expectedExecutionId);
      this.host.cancelFollowUps(id);
      try {
        await h.interrupt(expectedExecutionId);
      } catch (error) {
        this.stopping.delete(id);
        throw error;
      } finally {
        await this.publish(h);
      }
      return { sessionId: id };
    });
  }
  // Pending requests belong to a live process; reading this list must never
  // spawn a native process, prepare a draft or reconstruct a previous request.
  async interactions(id: string) {
    if (this.host.closing() || this.quarantined.has(id) || this.stopping.has(id)) return [];
    return (
      this.live
        .get(id)
        ?.state()
        .pendingInteractions.filter((request) => request.sessionId === id) ?? []
    );
  }
  respond(response: InteractionResponseDto) {
    if (this.host.closing() || typeof response.sessionId !== 'string' || !this.host.owns(response.sessionId))
      return false;
    const handle = this.live.get(response.sessionId),
      request = handle?.state().pendingInteractions.find((r) => r.id === response.id);
    if (
      !handle ||
      !request ||
      request.sessionId !== response.sessionId ||
      this.quarantined.has(response.sessionId) ||
      this.stopping.has(response.sessionId)
    )
      return false;
    if (request.source === 'clarify')
      return validQuestionResponse(request, response) && handle.respondInteraction(response);
    if (
      request.source !== 'approval' ||
      typeof response.choiceID !== 'string' ||
      Object.keys(response).some((key) => !['id', 'sessionId', 'choiceID'].includes(key))
    )
      return false;
    const choice = request.choices?.find((c) => c.id === response.choiceID);
    if (!choice || choice.confirmation || (choice.persistence && choice.persistence !== 'request'))
      return false;
    return handle.respondInteraction(response);
  }
}
