import type {
  AdapterCreateInput,
  AdapterOpenInput,
  AdapterPromptInput,
  ModelOperations,
  SessionHandle,
} from '@ashwin-pc/pi-web/harnesses';
import { jsonRoundTrip } from '../../session/native/dto.js';
import {
  NativePromptRejectedError,
  type HarnessCapabilitiesDto,
  type InteractionResponseDto,
  type InterruptReceiptDto,
  type JsonValue,
  type MessageDto,
  type NativeSessionRefDto,
  type PromptReceiptDto,
  type SessionServiceEvent,
  type SessionSnapshotDto,
  type TranscriptMessageDto,
} from '@ashwin-pc/pi-web/harnesses';
import { randomUUID } from 'node:crypto';
import { findReadAdmission, type CodexAdmission } from './admission.js';
import { approvalMode } from './approval-mode.js';
import { type CodexProtocolProfile } from './profiles.js';
import { itemMessageId } from './projection.js';
import {
  CodexRpcError,
  CodexTransport,
  diagnostic,
  object,
  type CodexLaunchOptions,
  type NativeObject,
  type NativeRequest,
  type RpcId,
} from './transport.js';

import { isServiceRejection, requiredString } from './protocol.js';

import { CodexControls } from './controls.js';
import type { CodexLifecycleContext, Item, PendingControl, Turn } from './lifecycle-context.js';
import { CodexModels } from './models.js';
import { CodexReducer } from './reducer.js';
import { CodexThread } from './thread.js';
import { nextTranscriptRevision } from './transcript-revision.js';

export const capabilities: HarnessCapabilitiesDto = {
  harness: 'codex',
  queue: false,
  steering: false,
  followUp: false,
  thinkingLevel: false,
  tree: false,
  compaction: false,
  retry: false,
  bash: false,
  extensions: false,
  interactions: true,
  executionPhases: true,
  cwdChange: false,
  historyRemoval: 'binding',
  models: true,
  context: false,
  attachments: false,
  historyFork: false,
};
export interface CodexAdapterOptions extends Omit<CodexLaunchOptions, 'cwd'> {
  interactionTimeoutMs?: number;
  questionTimeoutMs?: number;
  /** Metadata observation deadline; expiration quarantines, never admits another mutation. */
  modelNotificationTimeoutMs?: number;
  /** Trusted host registration identity; never changes native auth/config/policy. */
  registrationId?: string;
}
const requestKey = (id: RpcId): string => `${typeof id}:${id}`;
const emptyStats = (): SessionSnapshotDto['stats'] => ({
  userMessages: 0,
  assistantMessages: 0,
  toolResults: 0,
  totalMessages: 0,
});
/** Owns transport lifetime, admission, and execution fencing. Focused components
 * share this session through a live state port; they never copy mutation guards.
 */
export class CodexHandle implements SessionHandle {
  readonly harnessId: string;
  readonly sessionId: string;
  private profile?: CodexProtocolProfile;
  private modelMutation: 'idle' | 'pending' | 'uncertain' = 'idle';
  // 0.166 exposes selection on turn/start, not a metadata settings mutation.
  private nextTurnModel?: string;
  private nextTurnEffort?: string;
  private nextTurnApproval?: string;
  private stoppedTurn?: string;
  setApprovalMode(mode: string): Promise<void> {
    return this.models.setApprovalMode(mode);
  }
  get modelOperations(): ModelOperations {
    return this.models.modelOperations;
  }
  private readonly settingsObservers = new Set<() => void>();
  private snapshot: SessionSnapshotDto;
  private rpc?: CodexTransport;
  private readonly listeners = new Set<(event: SessionServiceEvent) => void>();
  private readonly transcript = new Map<string, TranscriptMessageDto>();
  private readonly lastAssistantByTurn = new Map<string, string>();
  private readonly items = new Map<string, Item>();
  private readonly outputItems = new Set<string>();
  private readonly turns = new Map<string, Turn>();
  private readonly controls = new Map<string, PendingControl>();
  private readonly nativeControlIds = new Map<string, string>();
  private readonly cancelledItems = new Set<string>();
  private readonly observations: JsonValue[] = [];
  private historyOmitted = false;
  private paginatedHistory = false;
  private rewinding = false;
  private nativeRevertPending = false;
  private activeTurnId?: string;
  private threadStatus = 'idle';
  private activeFlags: string[] = [];
  private submitting?: AdapterPromptInput;
  private disposing = false;
  private bootstrapPending = true;
  private bootstrapNotifications: Array<{ method: string; params: unknown }> = [];
  private bootstrapBytes = 0;
  private bootstrapFailure?: CodexRpcError;
  private readonly bootstrapMaxCount = 256;
  private readonly bootstrapMaxBytes = 1024 * 1024;

  private readonly controlLifecycle: CodexControls;
  private readonly models: CodexModels;
  private readonly thread: CodexThread;
  private readonly reducer: CodexReducer;

  // Accessors preserve synchronous, shared guard updates across callbacks and awaits.
  private componentContext(): CodexLifecycleContext {
    const owner = this;
    return {
      get activeTurnId() {
        return owner.activeTurnId;
      },
      set activeTurnId(value) {
        owner.activeTurnId = value;
      },
      get bootstrapPending() {
        return owner.bootstrapPending;
      },
      set bootstrapPending(value) {
        owner.bootstrapPending = value;
      },
      get cancelledItems() {
        return owner.cancelledItems;
      },
      get controls() {
        return owner.controls;
      },
      get disposing() {
        return owner.disposing;
      },
      set disposing(value) {
        owner.disposing = value;
      },
      emit: (...args) => owner.emit(...args),
      clearBootstrap: () => owner.clearBootstrap(),
      emitState: (...args) => owner.emitState(...args),
      get harnessId() {
        return owner.harnessId;
      },
      get historyOmitted() {
        return owner.historyOmitted;
      },
      set historyOmitted(value) {
        owner.historyOmitted = value;
      },
      interrupt: (...args) => owner.interrupt(...args),
      get items() {
        return owner.items;
      },
      get lastAssistantByTurn() {
        return owner.lastAssistantByTurn;
      },
      live: (...args) => owner.live(...args),
      get modelMutation() {
        return owner.modelMutation;
      },
      set modelMutation(value) {
        owner.modelMutation = value;
      },
      get nativeControlIds() {
        return owner.nativeControlIds;
      },
      nativeId: (...args) => owner.nativeId(...args),
      get nextTurnApproval() {
        return owner.nextTurnApproval;
      },
      set nextTurnApproval(value) {
        owner.nextTurnApproval = value;
      },
      get nextTurnEffort() {
        return owner.nextTurnEffort;
      },
      set nextTurnEffort(value) {
        owner.nextTurnEffort = value;
      },
      get nextTurnModel() {
        return owner.nextTurnModel;
      },
      set nextTurnModel(value) {
        owner.nextTurnModel = value;
      },
      observe: (...args) => owner.observe(...args),
      observeOutput: (...args) => owner.observeOutput(...args),
      get options() {
        return owner.options;
      },
      get outputItems() {
        return owner.outputItems;
      },
      get profile() {
        return owner.profile;
      },
      set profile(value) {
        owner.profile = value;
      },
      reconcile: (...args) => owner.reconcile(...args),
      removeControl: (...args) => owner.removeControl(...args),
      get rewinding() {
        return owner.rewinding;
      },
      set rewinding(value) {
        owner.rewinding = value;
      },
      get rpc() {
        return owner.rpc;
      },
      set rpc(value) {
        owner.rpc = value;
      },
      get sessionId() {
        return owner.sessionId;
      },
      get settingsObservers() {
        return owner.settingsObservers;
      },
      get snapshot() {
        return owner.snapshot;
      },
      set snapshot(value) {
        owner.snapshot = value;
      },
      state: (...args) => owner.state(...args),
      get stoppedTurn() {
        return owner.stoppedTurn;
      },
      set stoppedTurn(value) {
        owner.stoppedTurn = value;
      },
      get submitting() {
        return owner.submitting;
      },
      set submitting(value) {
        owner.submitting = value;
      },
      get transcript() {
        return owner.transcript;
      },
      turnStatus: (...args) => owner.turnStatus(...args),
      get turns() {
        return owner.turns;
      },
      get activeFlags() {
        return owner.activeFlags;
      },
      set activeFlags(value) {
        owner.activeFlags = value;
      },
      get bootstrapBytes() {
        return owner.bootstrapBytes;
      },
      set bootstrapBytes(value) {
        owner.bootstrapBytes = value;
      },
      get bootstrapFailure() {
        return owner.bootstrapFailure;
      },
      set bootstrapFailure(value) {
        owner.bootstrapFailure = value;
      },
      get bootstrapMaxBytes() {
        return owner.bootstrapMaxBytes;
      },
      get bootstrapMaxCount() {
        return owner.bootstrapMaxCount;
      },
      get bootstrapNotifications() {
        return owner.bootstrapNotifications;
      },
      set bootstrapNotifications(value) {
        owner.bootstrapNotifications = value;
      },
      countMessages: (...args) => owner.countMessages(...args),
      get cwd() {
        return owner.cwd;
      },
      interruptedTurn: (...args) => owner.interruptedTurn(...args),
      get modelOperations() {
        return owner.modelOperations;
      },
      get nativeRevertPending() {
        return owner.nativeRevertPending;
      },
      set nativeRevertPending(value) {
        owner.nativeRevertPending = value;
      },
      notification: (...args) => owner.notification(...args),
      get paginatedHistory() {
        return owner.paginatedHistory;
      },
      set paginatedHistory(value) {
        owner.paginatedHistory = value;
      },
      requiredControl: (...args) => owner.requiredControl(...args),
      get threadStatus() {
        return owner.threadStatus;
      },
      set threadStatus(value) {
        owner.threadStatus = value;
      },
      turnFailure: (...args) => owner.turnFailure(...args),
      unavailable: (...args) => owner.unavailable(...args),
      updateItem: (...args) => owner.updateItem(...args),
    };
  }

  constructor(
    private readonly cwd: string,
    sessionId: string,
    nativeSession: NativeSessionRefDto,
    private readonly options: CodexAdapterOptions,
  ) {
    this.sessionId = sessionId;
    this.harnessId = options.registrationId ?? 'codex';
    this.snapshot = {
      cwd,
      sessionId,
      sessionTitle: 'Codex session',
      harnessId: this.harnessId,
      nativeSession,
      phase: 'starting',
      activity: 'idle',
      pendingInteractions: [],
      capabilities: { ...capabilities, harness: this.harnessId },
      isStreaming: false,
      outputStreaming: false,
      isRetrying: false,
      isCompacting: false,
      stats: emptyStats(),
    };
    const context = this.componentContext();
    this.controlLifecycle = new CodexControls(context);
    this.models = new CodexModels(context);
    this.thread = new CodexThread(context);
    this.reducer = new CodexReducer(context);
  }

  async start(input: AdapterCreateInput | AdapterOpenInput): Promise<this> {
    await this.thread.start(input);
    return this;
  }
  async findAdmission(clientMessageId: string): Promise<CodexAdmission | undefined> {
    if (
      this.profile?.version !== '0.166.0' ||
      this.bootstrapPending ||
      this.rewinding ||
      this.submitting ||
      this.activeTurnId ||
      this.snapshot.phase !== 'idle'
    )
      return;
    const rpc = this.live();
    const threadId = this.nativeId();
    const response = await rpc.request('thread/read', { threadId, includeTurns: true });
    // A disposed/replaced transport or concurrent mutation cannot publish evidence.
    if (
      this.rpc !== rpc ||
      rpc.closed ||
      this.disposing ||
      this.rewinding ||
      this.submitting ||
      this.activeTurnId ||
      this.snapshot.phase !== 'idle'
    )
      return;
    return findReadAdmission(response, threadId, clientMessageId);
  }

  state(): SessionSnapshotDto {
    this.snapshot.capabilities.operationSupport = {
      ...this.snapshot.capabilities.operationSupport,
      edit: {
        status:
          this.paginatedHistory &&
          !this.rewinding &&
          !this.historyOmitted &&
          !this.disposing &&
          this.snapshot.phase === 'idle' &&
          !this.activeTurnId &&
          !this.submitting &&
          !this.controls.size &&
          this.modelMutation === 'idle'
            ? 'supported'
            : 'unsupported',
        reason: 'Native rewind requires idle, complete paginated Codex 0.166.0 history',
      },
    };
    return jsonRoundTrip({
      ...this.snapshot,
      modelMutation:
        this.modelMutation === 'idle'
          ? null
          : {
              status: this.modelMutation,
              reason:
                this.modelMutation === 'pending'
                  ? 'Native model update is pending; conflicting mutations are blocked'
                  : 'Native model update is uncertain; explicitly reopen to reconcile before mutating',
            },
      pendingInteractions: [...this.controls.values()].map((control) => control.request),
    });
  }
  async messages(): Promise<MessageDto[]> {
    return jsonRoundTrip([...this.transcript.values()].map((row) => this.editTarget(row)));
  }

  private editTarget(row: TranscriptMessageDto): TranscriptMessageDto {
    return this.thread.editTarget(row);
  }
  rewind(messageId: string): Promise<void> {
    return this.thread.rewind(messageId);
  }
  subscribe(listener: (event: SessionServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async prompt(input: AdapterPromptInput): Promise<PromptReceiptDto> {
    if (this.rewinding) throw new Error('Codex rewind is pending; prompting is blocked');
    if (this.modelMutation !== 'idle')
      throw new Error('Native model mutation is pending or uncertain; explicitly reopen before prompting');
    const rpc = this.live();
    if (input.mode !== 'prompt') throw new Error(`Codex ${input.mode} input is not supported`);
    if (input.attachments.length) throw new Error('Codex attachments are not supported by this integration');
    if (!input.message.trim()) throw new Error('A Codex prompt must not be empty');
    if (this.submitting || this.snapshot.phase !== 'idle' || this.activeTurnId)
      throw new Error('Codex is already active; concurrent prompts and steering are disabled');
    if (input.expectedExecutionId)
      throw new Error('Codex steering is disabled; an expected execution cannot start a new turn');
    this.submitting = input;
    this.snapshot.activeExecution = { id: input.executionId, owner: 'host' };
    this.snapshot.phase = 'starting';
    this.snapshot.activity = 'working';
    delete this.snapshot.error;
    this.emitState();
    try {
      const result = object(
        await rpc.request('turn/start', {
          threadId: this.nativeId(),
          input: [{ type: 'text', text: input.message, text_elements: [] }],
          ...(this.nextTurnModel ? { model: this.nextTurnModel } : {}),
          ...(this.nextTurnEffort ? { effort: this.nextTurnEffort } : {}),
          ...(this.nextTurnApproval ? { approvalPolicy: this.nextTurnApproval } : {}),
          ...(input.clientMessageId ? { clientUserMessageId: input.clientMessageId } : {}),
        }),
      );
      const turn = object(result?.turn);
      const turnId = requiredString(turn?.id, 'accepted turn ID');
      if (this.nextTurnApproval && this.snapshot.approvalMode) {
        const { pending: _pending, ...effective } = this.snapshot.approvalMode;
        this.snapshot.approvalMode = { ...effective, current: this.nextTurnApproval };
        this.nextTurnApproval = undefined;
        this.emitState();
      }
      if (this.nextTurnModel && this.snapshot.pendingModel) {
        // A successful turn/start acknowledgment accepts this native override.
        this.snapshot.model = this.snapshot.pendingModel;
        this.snapshot.pendingModel = null;
        this.emitState();
      }
      const existing = this.turns.get(turnId);
      if (!existing) this.turns.set(turnId, { executionId: input.executionId, status: 'inProgress' });
      // Native events can precede this response, including a terminal event. Do not resurrect it.
      if (!existing || existing.status === 'inProgress') {
        this.activeTurnId = turnId;
        this.snapshot.activeExecution = { id: input.executionId, owner: 'host', nativeExecutionId: turnId };
        if (this.threadStatus === 'idle') this.threadStatus = 'active';
        this.reconcile();
      }
      return {
        sessionId: this.sessionId,
        executionId: input.executionId,
        acknowledgement: 'accepted',
        nativeExecutionId: turnId,
      };
    } catch (error) {
      if (error instanceof CodexRpcError && error.ambiguous && !rpc.closed) {
        // A missing start reply must not overwrite an already observed terminal
        // (including its idle/settling status and any native failure details).
        const completed = [...this.turns].find(
          ([, turn]) => turn.executionId === input.executionId && turn.status !== 'inProgress',
        );
        if (completed) {
          return {
            sessionId: this.sessionId,
            executionId: input.executionId,
            nativeExecutionId: completed[0],
            acknowledgement: 'pending',
          };
        }
        // The request may have executed. Keep observed native state; never retry it automatically.
        if (!this.activeTurnId) {
          this.snapshot.phase = 'error';
          this.snapshot.activity = 'idle';
          delete this.snapshot.activeExecution;
        }
        this.snapshot.error = diagnostic(error.message);
        this.emitState();
        return {
          sessionId: this.sessionId,
          executionId: input.executionId,
          acknowledgement: 'pending',
          ...(this.activeTurnId ? { nativeExecutionId: this.activeTurnId } : {}),
        };
      }
      if (!this.activeTurnId && this.state().phase !== 'unavailable') {
        this.snapshot.phase = 'idle';
        this.snapshot.activity = 'idle';
        delete this.snapshot.activeExecution;
      }
      this.snapshot.error = diagnostic(error instanceof Error ? error.message : 'Codex rejected the prompt');
      this.emitState();
      // A service refusal is conclusive only before any turn evidence for this
      // execution. A terminal event may already have cleared activeTurnId.
      if (
        isServiceRejection(error) &&
        !rpc.closed &&
        ![...this.turns.values()].some((turn) => turn.executionId === input.executionId)
      ) {
        throw new NativePromptRejectedError(diagnostic(error.message));
      }
      throw error;
    } finally {
      this.submitting = undefined;
    }
  }

  async interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto> {
    const rpc = this.live();
    const execution = this.snapshot.activeExecution;
    const turnId = this.activeTurnId;
    if (
      !execution ||
      execution.id !== expectedExecutionId ||
      !turnId ||
      this.turns.get(turnId)?.status !== 'inProgress'
    ) {
      throw new Error('The Codex execution is no longer active; refresh before interrupting');
    }
    if (this.stoppedTurn === turnId)
      throw new Error('Stop was already requested for this Codex execution; wait for native termination');
    // Fence first: settling a blocking question must not recursively interrupt.
    // Always settle native RPCs, even if interrupt is subsequently rejected.
    // Native still owns termination; an interrupt ACK is not a terminal event.
    this.stoppedTurn = turnId;
    for (const [id, control] of this.controls) {
      if (control.turnId === turnId) this.cancelControl(id, 'cancelled');
    }
    try {
      await rpc.request('turn/interrupt', { threadId: this.nativeId(), turnId });
    } catch (error) {
      if (isServiceRejection(error)) {
        // This specific Stop did not take effect. New requests and an explicit
        // retry are valid, but previously answered controls stay settled.
        if (this.stoppedTurn === turnId) this.stoppedTurn = undefined;
      } else if (this.snapshot.activeExecution?.id === expectedExecutionId && this.activeTurnId === turnId) {
        this.snapshot.executionControl = {
          status: 'unconfirmed',
          operation: 'interrupt',
          executionId: expectedExecutionId,
          nativeExecutionId: turnId,
          observedAt: new Date().toISOString(),
          error: diagnostic(error instanceof Error ? error.message : 'Codex did not confirm Stop'),
        };
        this.emitState();
      }
      throw error;
    }
    return {
      sessionId: this.sessionId,
      executionId: expectedExecutionId,
      nativeExecutionId: turnId,
      acknowledged: true,
    };
  }

  respondInteraction(response: InteractionResponseDto): boolean {
    return this.controlLifecycle.respondInteraction(response);
  }
  cancelInteractions(reason: 'timeout' | 'disconnect' | 'disposed'): void {
    return this.controlLifecycle.cancelInteractions(reason);
  }
  async dispose(): Promise<void> {
    if (this.disposing) return this.rpc?.dispose();
    this.disposing = true;
    this.clearBootstrap();
    this.cancelInteractions('disposed');
    await this.rpc?.dispose();
    this.listeners.clear();
  }

  private live(): CodexTransport {
    if (this.disposing || !this.rpc || this.rpc.closed || this.snapshot.phase === 'unavailable')
      throw new Error(this.snapshot.error ?? 'Codex is unavailable');
    return this.rpc;
  }
  private nativeId(): string {
    return requiredString(this.snapshot.nativeSession.sessionId, 'thread ID');
  }
  private emit(event: SessionServiceEvent): void {
    if (
      event.type === 'message_start' ||
      event.type === 'message_replace' ||
      event.type === 'message_part' ||
      event.type === 'message_delta'
    ) {
      const id = 'message' in event ? event.message.id : event.messageId;
      const revision = nextTranscriptRevision();
      const message = this.transcript.get(id);
      if (message) message.hostRevision = revision;
      if ('message' in event) {
        event.message = this.editTarget(event.message);
        event.message.hostRevision = revision;
      }
      event.hostRevision = revision;
    }
    const wire = jsonRoundTrip(event);
    for (const listener of this.listeners) {
      try {
        listener(wire);
      } catch {
        /* Serving listeners are isolated. */
      }
    }
  }
  private emitState(): void {
    this.emit({ type: 'state', state: this.state() });
  }
  private observeOutput(key: string, streaming: boolean) {
    if (streaming) this.outputItems.add(key);
    else this.outputItems.delete(key);
    const outputStreaming = this.outputItems.size > 0;
    if (this.snapshot.outputStreaming !== outputStreaming) {
      this.snapshot.outputStreaming = outputStreaming;
      this.emit({ type: 'runtime_observed', state: this.state() });
    }
  }

  /** Exact 0.166 paginated history path. The resume response remains identity/config authority. */
  private turnStatus(value: unknown): Turn['status'] {
    if (value === 'inProgress' || value === 'completed' || value === 'interrupted' || value === 'failed')
      return value;
    throw new CodexRpcError('Unknown required Codex turn status', 'protocol');
  }

  private reconcile(): void {
    if (this.snapshot.phase === 'unavailable') return;
    const active = this.activeTurnId ? this.turns.get(this.activeTurnId) : undefined;
    if (active?.status === 'inProgress') {
      this.snapshot.activeExecution = {
        id: active.executionId!,
        owner: 'host',
        nativeExecutionId: this.activeTurnId,
      };
      this.snapshot.phase = this.threadStatus === 'idle' ? 'settling' : 'running';
    } else {
      delete this.snapshot.activeExecution;
      this.snapshot.phase =
        this.threadStatus === 'active' ? 'settling' : this.threadStatus === 'systemError' ? 'error' : 'idle';
    }
    this.snapshot.isStreaming = this.snapshot.phase === 'running';
    this.snapshot.activity =
      [...this.controls.values()].some((control) => !!control.approval) ||
      this.activeFlags.includes('waitingOnApproval')
        ? 'waiting-approval'
        : [...this.controls.values()].some((control) => !!control.question) ||
            this.activeFlags.includes('waitingOnUserInput')
          ? 'waiting-input'
          : this.snapshot.isRetrying
            ? 'retrying'
            : this.snapshot.phase === 'idle' || this.snapshot.phase === 'error'
              ? 'idle'
              : 'working';
    this.emitState();
  }

  private clearBootstrap(): void {
    return this.thread.clearBootstrap();
  }
  private notification(method: string, value: unknown): void {
    const params = object(value);
    if (method === 'thread/started') return; // Start/resume response is the initial identity authority.
    if (!params || params.threadId !== this.snapshot.nativeSession.sessionId) {
      this.observe(method, value);
      return;
    }
    if (method === 'thread/settings/updated') {
      const settings = object(params.threadSettings);
      if (!settings) throw new CodexRpcError('Invalid Codex thread settings notification', 'protocol');
      const model = requiredString(settings.model, 'effective model');
      const provider = requiredString(settings.modelProvider, 'effective model provider');
      const effort = typeof settings.effort === 'string' ? settings.effort : undefined;
      if (this.profile?.version === '0.166.0')
        this.snapshot.approvalMode = approvalMode(settings, this.nextTurnApproval);
      this.snapshot.nativeSettings = {
        model,
        modelProvider: provider,
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(typeof settings.approvalPolicy === 'string'
          ? {
              permissionMode: `${settings.approvalPolicy}${typeof settings.approvalsReviewer === 'string' ? ` (${settings.approvalsReviewer})` : ''}`,
            }
          : {}),
        ...(typeof object(settings.sandboxPolicy)?.type === 'string'
          ? { sandboxMode: String(object(settings.sandboxPolicy)!.type) }
          : {}),
      };
      this.snapshot.model = { id: model, provider: this.harnessId, name: model, reasoning: Boolean(effort) };
      this.emitState();
      for (const observed of this.settingsObservers) observed();
      return;
    }
    if (method === 'thread/status/changed') {
      const status = object(params.status);
      if (!status || !['idle', 'active', 'notLoaded', 'systemError'].includes(String(status.type)))
        throw new CodexRpcError('Unknown required Codex thread state', 'protocol');
      // Native revert unloads and reloads this same thread before its response.
      // Keep the mutation quarantined until independent prefix verification.
      if (status.type === 'notLoaded' && this.nativeRevertPending) return;
      this.threadStatus = String(status.type);
      this.activeFlags = Array.isArray(status.activeFlags)
        ? status.activeFlags.filter((flag): flag is string => typeof flag === 'string')
        : [];
      if (this.threadStatus === 'notLoaded') {
        this.unavailable('Codex unloaded this native thread');
        void this.rpc?.dispose();
      } else this.reconcile();
      return;
    }
    if (method === 'serverRequest/resolved') {
      const id =
        typeof params.requestId === 'string' || typeof params.requestId === 'number'
          ? this.nativeControlIds.get(requestKey(params.requestId))
          : undefined;
      if (id) this.removeControl(id, 'native');
      return;
    }
    if (method === 'thread/closed') {
      this.unavailable('Codex closed this native thread');
      void this.rpc?.dispose();
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      this.usage(object(params.tokenUsage));
      return;
    }
    if (method === 'turn/started') {
      const turn = object(params.turn);
      const id = requiredString(turn?.id, 'turn ID');
      if (this.turns.get(id)?.status && this.turns.get(id)?.status !== 'inProgress') {
        this.observe('late-turn-start', params);
        return;
      }
      this.turns.set(id, {
        status: 'inProgress',
        executionId: this.turns.get(id)?.executionId ?? this.submitting?.executionId ?? randomUUID(),
      });
      this.activeTurnId = id;
      this.threadStatus = 'active';
      this.snapshot.isRetrying = false;
      this.reconcile();
      return;
    }
    if (method === 'turn/completed') {
      this.completeTurn(object(params.turn));
      return;
    }
    const turnId = typeof params.turnId === 'string' ? params.turnId : undefined;
    if (method === 'error') {
      if (turnId && turnId !== this.activeTurnId) {
        this.observe('late-native-error', params);
        return;
      }
      this.snapshot.error = diagnostic(object(params.error)?.message);
      if (turnId === this.activeTurnId && params.willRetry === true) this.snapshot.isRetrying = true;
      this.emit({ type: 'error', sessionId: this.sessionId, error: this.snapshot.error });
      this.reconcile();
      return;
    }
    if (!turnId || !this.turns.has(turnId) || this.turns.get(turnId)!.status !== 'inProgress') {
      this.observe(`late-or-unbound:${method}`, params);
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      this.updateItem(
        turnId,
        object(params.item),
        method === 'item/completed',
        typeof params.startedAtMs === 'number' ? new Date(params.startedAtMs).toISOString() : undefined,
      );
      return;
    }
    if (
      method === 'item/agentMessage/delta' ||
      method === 'item/reasoning/summaryTextDelta' ||
      method === 'item/reasoning/textDelta'
    ) {
      this.textDelta(method, params, turnId);
      return;
    }
    if (method === 'item/reasoning/summaryPartAdded') return; // A text delta supplies the actual native content.
    if (method === 'item/commandExecution/outputDelta') {
      const itemId = requiredString(params.itemId, 'item ID');
      const item = this.items.get(itemMessageId(turnId, itemId));
      if (!item || item.completed || typeof params.delta !== 'string') {
        this.observe(method, params);
        return;
      }
      this.commandOutputDelta(turnId, itemId, item, params.delta);
      return;
    }
    if (method === 'turn/plan/updated' || method === 'turn/diff/updated') {
      const text =
        method === 'turn/diff/updated'
          ? `Changes\n\`\`\`diff\n${typeof params.diff === 'string' ? params.diff : ''}\n\`\`\``
          : `Plan\n${
              Array.isArray(params.plan)
                ? params.plan
                    .map((step) => {
                      const value = object(step);
                      return `${String(value?.status ?? 'pending')}: ${String(value?.step ?? '')}`;
                    })
                    .join('\n')
                : ''
            }`;
      const id = `codex:${turnId}:${method}`;
      const message: TranscriptMessageDto = {
        role: 'system',
        id,
        nativeExecutionId: turnId,
        status: 'completed',
        parts: [{ type: 'text', id: `${id}:text`, text }],
        text,
      };
      this.transcript.set(id, message);
      this.countMessages();
      this.emit({ type: 'message_replace', sessionId: this.sessionId, message, final: true });
      return;
    }
    this.observe(method, params);
  }

  private updateItem(
    turnId: string,
    native: NativeObject | undefined,
    completed: boolean,
    timestamp?: string,
    publish = true,
  ): void {
    return this.reducer.updateItem(turnId, native, completed, timestamp, publish);
  }
  private commandOutputDelta(turnId: string, itemId: string, item: Item, delta: string): void {
    return this.reducer.commandOutputDelta(turnId, itemId, item, delta);
  }
  private textDelta(method: string, params: NativeObject, turnId: string): void {
    return this.reducer.textDelta(method, params, turnId);
  }
  private completeTurn(native: NativeObject | undefined): void {
    return this.reducer.completeTurn(native);
  }
  private interruptedTurn(turnId: string, publish: boolean): void {
    return this.reducer.interruptedTurn(turnId, publish);
  }
  private turnFailure(turnId: string, error: unknown, publish: boolean): void {
    return this.reducer.turnFailure(turnId, error, publish);
  }
  private requiredControl(native: NativeRequest): void {
    return this.controlLifecycle.requiredControl(native);
  }
  private cancelControl(id: string, reason: 'expired' | 'cancelled' | 'disposed'): void {
    return this.controlLifecycle.cancelControl(id, reason);
  }
  private removeControl(
    id: string,
    reason: 'responded' | 'expired' | 'cancelled' | 'native' | 'disposed',
  ): void {
    return this.controlLifecycle.removeControl(id, reason);
  }
  private unavailable(error: string): void {
    return this.reducer.unavailable(error);
  }
  private observe(method: string, value?: unknown, bytes?: number): void {
    if (this.observations.length >= 32) return;
    const observation: JsonValue = {
      type: 'harness_observation',
      harnessId: this.harnessId,
      sessionId: this.sessionId,
      method: /^[\w/.: -]{1,96}$/.test(method) ? diagnostic(method) : '[unrecognized method]',
      bytes: bytes ?? Buffer.byteLength(JSON.stringify(value ?? null)),
      payloadOmitted: true,
    };
    this.observations.push(observation);
    this.emit({ type: 'wire', value: observation });
  }
  private countMessages(): void {
    return this.reducer.countMessages();
  }
  private usage(usage: NativeObject | undefined): void {
    return this.reducer.usage(usage);
  }
}
