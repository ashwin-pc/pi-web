import { guidanceParams, initialize } from './initialize.js';
import { AntigravityHistory } from './history.js';
import { AntigravityInteractions } from './interactions.js';
import { jsonRoundTrip } from '../_shared/jsonRoundTrip.js';
import { AntigravityConfiguration } from './configuration.js';
import { randomUUID } from 'node:crypto';
import type {
  AdapterCreateInput,
  AdapterOpenInput,
  AdapterPromptInput,
  SessionHandle,
  ModelOperations,
} from '@ashwin-pc/pi-web/harnesses';
import {
  type SessionSnapshotDto,
  type SessionServiceEvent,
  type InteractionResponseDto,
  type InterruptReceiptDto,
  type PromptReceiptDto,
  type MessageDto,
} from '@ashwin-pc/pi-web/harnesses';
import { captureLaunch, type AntigravityOptions } from './launch.js';
import { AcpTransport } from './transport.js';
import { AcpError, object, text, stopReason, type Envelope } from './protocol.js';
import { replayableUpdate } from './replay.js';
import { initialSnapshot } from './capabilities.js';
export class AntigravityHandle implements SessionHandle {
  readonly harnessId: string;
  readonly sessionId: string;
  private snapshot: SessionSnapshotDto;
  private rpc?: AcpTransport;
  private settings: AntigravityConfiguration;
  get modelOperations(): ModelOperations {
    return this.settings.modelOperations;
  }
  private applyConfig(value: unknown): void {
    this.settings.applyConfig(value);
  }
  async setApprovalMode(mode: string): Promise<void> {
    await this.settings.setApprovalMode(mode);
  }
  private listeners = new Set<(e: SessionServiceEvent) => void>();
  private interactions: AntigravityInteractions;
  private retiring = false;
  private controlPending = false;
  private disposed?: Promise<void>;
  private hasPrompted = false;
  private loaded = false;
  private history: AntigravityHistory;
  private invalidateWitness(permanent = false): void {
    this.history.invalidateWitness(permanent);
  }
  private refreshWitness(): void {
    this.history.refreshWitness();
  }
  constructor(
    input: AdapterCreateInput,
    private options: AntigravityOptions,
    private launch: ReturnType<typeof captureLaunch>,
    private releaseOwnership: () => void = () => {},
    private ownsNative: () => boolean = () => false,
  ) {
    this.harnessId = options.id ?? 'antigravity';
    this.sessionId = input.sessionId ?? randomUUID();
    this.snapshot = initialSnapshot(input.cwd, this.sessionId, this.harnessId);
    this.history = new AntigravityHistory(this.snapshot);
    const owner = this;
    this.interactions = new AntigravityInteractions({
      get rpc() {
        return owner.rpc;
      },
      get snapshot() {
        return owner.snapshot;
      },
      get sessionId() {
        return owner.sessionId;
      },
      get options() {
        return owner.options;
      },
      get retiring() {
        return owner.retiring;
      },
      get controlPending() {
        return owner.controlPending;
      },
      emit: (event) => owner.emit(event),
      stateEvent: () => owner.stateEvent(),
      invalidateWitness: (permanent) => owner.invalidateWitness(permanent),
    });
    this.settings = new AntigravityConfiguration({
      get snapshot() {
        return owner.snapshot;
      },
      get harnessId() {
        return owner.harnessId;
      },
      get controlPending() {
        return owner.controlPending;
      },
      set controlPending(value) {
        owner.controlPending = value;
      },
      controlCount: () => owner.interactions.controlCount,
      live: () => owner.live(),
      stateEvent: () => owner.stateEvent(),
      state: () => owner.state(),
    });
  }
  async start(
    input: AdapterCreateInput,
    restore?: AdapterOpenInput['nativeSession'],
    lostPrompt?: string,
  ): Promise<this> {
    if (input.signal?.aborted) throw new AcpError('Antigravity creation aborted');
    const rpc = new AcpTransport(
      this.launch.prepare(input.cwd),
      {
        message: (f) => this.ingress(f),
        closed: (e) => this.unavailable(e.message),
      },
      this.options.requestTimeoutMs,
    );
    this.rpc = rpc;
    const abort = () => {
      void this.dispose();
    };
    input.signal?.addEventListener('abort', abort, { once: true });
    try {
      const initialized = await initialize(rpc, this.options.startupTimeoutMs ?? 15000);
      if (restore) this.loaded = true; // Failed restoration must never close/mutate the retained session.
      await this.history.prepare(initialized, rpc, input.cwd, this.launch.appRoot, restore, lostPrompt);
      const next = rpc.request(
        restore ? 'session/load' : 'session/new',
        {
          ...(restore ? { sessionId: restore.sessionId } : {}),
          cwd: input.cwd,
          mcpServers: [],
          ...guidanceParams(initialized, this.options.guidance, !!restore),
        },
        this.options.startupTimeoutMs ?? 15000,
      );
      await next.sent;
      const result = object(await next.result);
      const nativeId = text(result?.sessionId, 'session id', 4096);
      await this.history.finish(nativeId, this.launch.appRoot, restore, lostPrompt);
      if (restore) this.hasPrompted = true;
      this.applyConfig(result?.configOptions);
      this.settings.applyStartupModes(result?.modes);
      if (this.retiring || rpc.closed || input.signal?.aborted)
        throw new AcpError('Antigravity creation retired');
      this.snapshot.phase = 'idle';
      this.stateEvent();
      return this;
    } catch (e) {
      await this.dispose();
      throw e;
    } finally {
      input.signal?.removeEventListener('abort', abort);
    }
  }
  state(): SessionSnapshotDto {
    return jsonRoundTrip({
      ...this.snapshot,
      modelMutation:
        this.settings.modelMutation === 'idle'
          ? null
          : {
              status: this.settings.modelMutation,
              reason:
                this.settings.modelMutation === 'pending'
                  ? 'Native model update pending'
                  : 'Native model update uncertain; session unavailable',
            },
    });
  }
  async messages(): Promise<MessageDto[]> {
    return jsonRoundTrip(this.history.projection.messages);
  }
  subscribe(listener: (e: SessionServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: SessionServiceEvent): void {
    let failed = false;
    for (const listener of [...this.listeners])
      try {
        listener(jsonRoundTrip(event));
      } catch {
        failed = true;
      }
    if (failed && !this.rpc?.closed)
      queueMicrotask(() => this.rpc?.fail(new AcpError('Antigravity event consumer failed')));
  }
  private stateEvent(): void {
    if (this.snapshot.activeExecution)
      this.snapshot.activity = this.interactions.controlCount
        ? 'waiting-approval'
        : this.interactions.questionCount
          ? 'waiting-input'
          : 'working';
    this.snapshot.stats = {
      userMessages: this.history.projection.messages.filter((m) => m.role === 'user').length,
      assistantMessages: this.history.projection.messages.filter((m) => m.role === 'assistant').length,
      toolResults: 0,
      totalMessages: this.history.projection.messages.length,
    };
    this.snapshot.pendingInteractions = this.interactions.pending;
    this.emit({ type: 'state', state: this.state() });
  }
  private live(): AcpTransport {
    if (!this.rpc || !this.rpc.accepting || this.retiring || this.snapshot.phase === 'unavailable')
      throw new AcpError('Antigravity session unavailable');
    return this.rpc;
  }
  async prompt(input: AdapterPromptInput): Promise<PromptReceiptDto> {
    const rpc = this.live();
    if (
      this.settings.modelMutation !== 'idle' ||
      this.snapshot.activeExecution ||
      this.controlPending ||
      this.interactions.controlCount
    )
      throw new AcpError('Antigravity already has active work');
    if (
      input.mode !== 'prompt' ||
      input.attachments.length ||
      input.contextGuard !== undefined ||
      input.expectedExecutionId !== undefined ||
      !input.executionId ||
      typeof input.message !== 'string' ||
      !input.message ||
      input.message.length > 65536
    )
      throw new AcpError('Antigravity supports plain text prompt only');
    this.history.projection.validateAdmission();
    this.invalidateWitness();
    this.interactions.cancelledExecution = undefined;
    rpc.resetBudget();
    this.snapshot.activeExecution = { id: input.executionId, owner: 'host' };
    this.snapshot.phase = 'running';
    this.snapshot.activity = 'working';
    this.snapshot.isStreaming = true;
    this.snapshot.outputStreaming = true;
    const user = this.history.projection.begin(input.executionId, input.message, input.clientMessageId);
    this.emit({
      type: 'message_replace',
      sessionId: this.sessionId,
      message: user,
      final: true,
    });
    this.stateEvent();
    const pending = rpc.request(
      'session/prompt',
      {
        sessionId: this.snapshot.nativeSession.sessionId,
        prompt: [{ type: 'text', text: input.message }],
      },
      this.options.promptTimeoutMs ?? null,
    );
    void pending.result
      .then((v) => this.terminal(input.executionId, stopReason(v)))
      .catch(() => rpc.fail(new AcpError('Antigravity prompt failed')));
    this.hasPrompted = true;
    await pending.sent;
    return {
      sessionId: this.sessionId,
      executionId: input.executionId,
      acknowledgement: 'not-exposed',
    };
  }
  async interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto> {
    const rpc = this.live();
    if (this.snapshot.activeExecution?.id !== expectedExecutionId || this.controlPending)
      throw new AcpError('Stale Antigravity execution guard');
    this.invalidateWitness(true);
    this.interactions.cancelledExecution = expectedExecutionId;
    this.controlPending = true;
    try {
      this.cancelInteractions('disconnect');
      await rpc.notify('session/cancel', {
        sessionId: this.snapshot.nativeSession.sessionId,
      });
      return {
        sessionId: this.sessionId,
        executionId: expectedExecutionId,
        acknowledged: false,
      };
    } finally {
      this.controlPending = false;
    }
  }
  private ingress(frame: Envelope): void {
    if (this.retiring) {
      if (frame.id !== undefined) {
        if (frame.method === 'session/request_permission')
          void this.rpc?.respond(frame.id, { outcome: { outcome: 'cancelled' } }).catch(() => {});
        else if (frame.method === 'elicitation/create')
          void this.rpc?.respond(frame.id, { action: 'cancel' }).catch(() => {});
      }
      return;
    }
    if (this.history.restoring && frame.id !== undefined)
      throw new AcpError('Unexpected ACP request during replay');
    if (this.interactions.ingress(frame)) return;
    if (frame.id !== undefined) {
      void this.rpc!.respond(frame.id, undefined, {
        code: -32601,
        message: 'Method not supported',
      }).catch(() => {});
      return;
    }
    if (frame.method !== 'session/update') throw new AcpError('Unsupported ACP notification');
    const p = object(frame.params);
    if (!p || p.sessionId !== this.snapshot.nativeSession.sessionId)
      throw new AcpError('Foreign ACP session update');
    const update = object(p.update);
    if (!update) throw new AcpError('Invalid ACP update');
    if (update.sessionUpdate === 'config_option_update') {
      this.applyConfig(update.configOptions);
      this.stateEvent();
      return;
    }
    if (update.sessionUpdate === 'current_mode_update') {
      const mode = text(update.currentModeId, 'mode', 128);
      this.snapshot.nativeSettings = { ...this.snapshot.nativeSettings, mode };
      if (this.snapshot.approvalMode)
        this.snapshot.approvalMode = {
          ...this.snapshot.approvalMode,
          current: mode,
        };
      this.stateEvent();
      return;
    }
    const metadata = ['available_commands_update', 'usage_update', 'session_info_update'].includes(
      String(update.sessionUpdate),
    );
    if (metadata) return; // bounded by transport; no billing/terminal/settings claims
    if (this.history.restoring) {
      this.history.restoring.update(update);
      return;
    }
    if (!replayableUpdate(update) || update.status === 'failed') this.invalidateWitness(true);
    const execution = this.snapshot.activeExecution?.id;
    if (!execution) throw new AcpError('ACP content outside active prompt');
    const message = this.history.projection.update(update, execution);
    this.flushQuestionRevisions();
    if (message)
      this.emit({
        type: 'message_replace',
        sessionId: this.sessionId,
        message,
        final: message.executionId !== execution,
      });
  }
  private flushQuestionRevisions(): void {
    if (this.history.projection.questionDrifted) this.invalidateWitness(true);
    for (const message of this.history.projection.takeRevisions())
      this.emit({
        type: 'message_replace',
        sessionId: this.sessionId,
        message,
        final: true,
      });
  }
  private terminal(executionId: string, reason: string): void {
    if (this.snapshot.activeExecution?.id !== executionId || this.retiring)
      throw new AcpError('Stale ACP terminal');
    // An inline question is a complete assistant message but unfinished work.
    // Never let a pre-existing queued follow-up become its answer.
    const incomplete = this.interactions.questionCount > 0 || this.history.projection.hasUnfinishedTools();
    const message = this.history.projection.finish(reason);
    this.flushQuestionRevisions();
    if (message)
      this.emit({
        type: 'message_replace',
        sessionId: this.sessionId,
        message,
        final: true,
      });
    this.cancelInteractions('disconnect');
    this.snapshot.activeExecution = undefined;
    this.snapshot.phase = 'idle';
    this.snapshot.activity = 'idle';
    this.snapshot.isStreaming = false;
    this.snapshot.outputStreaming = false;
    if (reason === 'end_turn' && !incomplete) this.refreshWitness();
    else this.invalidateWitness(true);
    this.emit({
      type: 'execution_terminal',
      terminal: {
        sessionId: this.sessionId,
        executionId,
        outcome:
          reason === 'cancelled'
            ? 'interrupted'
            : reason === 'end_turn' && !incomplete
              ? 'succeeded'
              : reason === 'refusal'
                ? 'failed'
                : 'incomplete',
        observedAt: new Date().toISOString(),
      },
    });
    this.stateEvent();
  }
  respondInteraction(response: InteractionResponseDto): boolean {
    return this.interactions.respondInteraction(response);
  }
  cancelInteractions(reason: 'timeout' | 'disconnect' | 'disposed'): void {
    this.interactions.cancelInteractions(reason);
  }
  private unavailable(error: string): void {
    this.invalidateWitness(true);
    const execution = this.snapshot.activeExecution?.id;
    this.cancelInteractions('disconnect');
    const message = this.history.projection.finish('transport_failure');
    this.flushQuestionRevisions();
    if (message)
      this.emit({
        type: 'message_replace',
        sessionId: this.sessionId,
        message,
        final: true,
      });
    this.snapshot.activeExecution = undefined;
    this.snapshot.phase = 'unavailable';
    this.snapshot.activity = 'idle';
    this.snapshot.nativeSession.status = 'unavailable';
    this.snapshot.isStreaming = false;
    this.snapshot.outputStreaming = false;
    this.snapshot.error = error;
    if (execution)
      this.emit({
        type: 'execution_terminal',
        terminal: {
          sessionId: this.sessionId,
          executionId: execution,
          outcome: 'lost',
          observedAt: new Date().toISOString(),
        },
      });
    this.stateEvent();
  }
  retirementConfirmed(): boolean {
    return !this.rpc || this.rpc.reaped === true;
  }
  nativeOwnershipUnconfirmed(): void {
    this.snapshot.error = 'Native ownership unconfirmed';
  }
  dispose(): Promise<void> {
    if (this.disposed) return this.disposed;
    this.retiring = true;
    this.cancelInteractions('disposed');
    if (this.snapshot.activeExecution && this.rpc && !this.rpc.closed)
      void this.rpc
        .notify('session/cancel', {
          sessionId: this.snapshot.nativeSession.sessionId,
        })
        .catch(() => {});
    this.disposed = (async () => {
      const rpc = this.rpc;
      if (
        !this.loaded &&
        !this.hasPrompted &&
        this.ownsNative() &&
        rpc &&
        !rpc.closed &&
        this.snapshot.nativeSession.sessionId
      ) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            (async () => {
              const close = rpc.request('session/close', {
                sessionId: this.snapshot.nativeSession.sessionId,
              });
              await close.sent;
              await close.result;
            })().catch(() => {}),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 250);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      await rpc?.dispose();
      if (!rpc || rpc.reaped) this.releaseOwnership();
    })();
    return this.disposed;
  }
}
