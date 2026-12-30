import { randomUUID } from "node:crypto";
import { approvalChoices, approvalMode } from './approval-mode.js';
import { codexProtocolProfile, incompleteHistory, validatePublicThreadEnvelope, type CodexProtocolProfile } from './profiles.js';
import { codexQuestions, type CodexQuestionForm } from './questions.js';
import { DEFAULT_APPROVAL_TIMEOUT_MS, findNativeExecutable, NativePromptRejectedError, validQuestionResponse } from '@ashwin-pc/pi-web/harnesses';
import type { AdapterCreateInput, AdapterOpenInput, AdapterPromptInput, AdapterSessionInfo, ModelDto, ModelOperations, SessionAdapter, SessionHandle } from '@ashwin-pc/pi-web/harnesses';
import { jsonRoundTrip, type ActiveExecutionDto, type HarnessCapabilitiesDto, type InteractionRequestDto, type InteractionResponseDto, type InterruptReceiptDto, type JsonValue, type MessageDto, type MessagePartDto, type NativeSessionRefDto, type PromptReceiptDto, type SessionServiceEvent, type SessionSnapshotDto, type TranscriptMessageDto } from '@ashwin-pc/pi-web/harnesses';
import { codexApproval, unsupportedControlResponse, type CodexApproval } from "./approvals.js";
import { itemMessageId, projectItem } from "./projection.js";
import { CodexRpcError, CodexTransport, diagnostic, object, type CodexLaunchOptions, type NativeObject, type NativeRequest, type RpcId } from "./transport.js";

// A process-wide observation clock also orders recovery snapshots after old
// journal entries. It is never persisted into, or reported as, native history.
const transcriptScope = randomUUID();
let transcriptSequence = 0;

const capabilities: HarnessCapabilitiesDto = {
  harness: "codex", queue: false, steering: false, followUp: false, thinkingLevel: false,
  tree: false, compaction: false, retry: false, bash: false, extensions: false, interactions: true, executionPhases: true, cwdChange: false, historyRemoval: "binding",
  models: true, context: false, attachments: false, historyFork: false,
};
export interface CodexAdapterOptions extends Omit<CodexLaunchOptions, "cwd"> {
  interactionTimeoutMs?: number;
  questionTimeoutMs?: number;
  /** Metadata observation deadline; expiration quarantines, never admits another mutation. */
  modelNotificationTimeoutMs?: number;
  /** Trusted host registration identity; never changes native auth/config/policy. */
  registrationId?: string;
}
type Turn = { executionId?: string; status: "inProgress" | "completed" | "interrupted" | "failed" };
type Item = { native: NativeObject; timestamp?: string; completed: boolean };
type PendingControl = { native: NativeRequest; turnId: string; approval?: CodexApproval; question?: CodexQuestionForm; request: InteractionRequestDto; timer: ReturnType<typeof setTimeout> };
const requestKey = (id: RpcId): string => `${typeof id}:${id}`;
const emptyStats = (): SessionSnapshotDto["stats"] => ({ userMessages: 0, assistantMessages: 0, toolResults: 0, totalMessages: 0 });
const paginatedHistoryCaps = { pages: 32, turns: 256, items: 4096, bytes: 2 * 1024 * 1024, cursorBytes: 4 * 1024, deadlineMs: 10_000 } as const;
function canonicalNative(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalNative).join(",")}]`;
  const row = value as Record<string, unknown>;
  return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${canonicalNative(row[key])}`).join(",")}}`;
}

function isServiceRejection(error: unknown): error is CodexRpcError {
  return error instanceof CodexRpcError && typeof error.code === 'number' && !error.ambiguous;
}
function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value || value.length > 4_096) throw new CodexRpcError(`Invalid Codex ${field}`, "protocol");
  return value;
}
function nativeThread(response: unknown): NativeObject {
  const thread = object(object(response)?.thread);
  if (!thread) throw new CodexRpcError("Codex did not return thread metadata", "protocol");
  requiredString(thread.id, "thread ID");
  if (typeof thread.ephemeral !== "boolean") throw new CodexRpcError("Codex did not expose native persistence", "protocol");
  return thread;
}
async function initialize(rpc: CodexTransport): Promise<CodexProtocolProfile> {
  const result = object(await rpc.request("initialize", {
    clientInfo: { name: "pi_web", title: "Pi Web", version: "0.6.0" },
    // Negotiates approval choices/context, not native configuration or new public endpoints.
    capabilities: { experimentalApi: true, requestAttestation: false },
  }));
  const profile = codexProtocolProfile(result);
  rpc.notify("initialized");
  return profile;
}

async function modelCatalog(rpc: CodexTransport, harnessId: string, onDefault?: (model: ModelDto) => void): Promise<ModelDto[]> {
  const models: ModelDto[] = [], cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const response = object(await rpc.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }));
    if (!response || !Array.isArray(response.data)) throw new CodexRpcError('Invalid Codex model catalog', 'protocol');
    for (const value of response.data) {
      const model = object(value); if (!model || model.hidden === true) continue;
      const id = requiredString(model.model, 'model selection value');
      const thinkingLevels = Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts.flatMap(value => { const effort = object(value)?.reasoningEffort; return typeof effort === 'string' ? [effort] : []; }) : [];
      models.push({ thinkingLevels, ...(typeof model.defaultReasoningEffort === 'string' && thinkingLevels.includes(model.defaultReasoningEffort) ? { defaultThinkingLevel: model.defaultReasoningEffort } : {}), id, provider: harnessId, name: typeof model.displayName === 'string' ? model.displayName : id, reasoning: Array.isArray(model.supportedReasoningEfforts) && model.supportedReasoningEfforts.length > 0 });
      if (model.isDefault === true) onDefault?.(models[models.length - 1]);
    }
    cursor = response.nextCursor == null ? undefined : requiredString(response.nextCursor, 'model cursor');
    if (cursor && cursors.has(cursor)) throw new CodexRpcError('Repeated Codex model cursor', 'protocol');
    if (cursor) cursors.add(cursor);
    if (cursors.size > 32 || models.length > 4096) throw new CodexRpcError('Codex model catalog exceeds integration bounds', 'protocol');
  } while (cursor);
  return models;
}
class CodexHandle implements SessionHandle {
  readonly harnessId: string;
  readonly sessionId: string;
  private profile?: CodexProtocolProfile;
  private modelMutation: "idle" | "pending" | "uncertain" = "idle";
  // 0.166 exposes selection on turn/start, not a metadata settings mutation.
  private nextTurnModel?: string;
  private nextTurnEffort?: string;
  private nextTurnApproval?: string;
  private stoppedTurn?: string;
  async setApprovalMode(mode: string): Promise<void> {
    if (this.profile?.version !== '0.166.0') throw new Error('Approval policy selection is unsupported for this Codex profile');
    if (!approvalChoices.some(choice => choice.id === mode)) throw new Error('Unsupported Codex approval policy');
    this.live();
    if (this.rewinding || this.modelMutation !== 'idle' || this.controls.size || this.submitting || this.activeTurnId || this.snapshot.phase !== 'idle') throw new Error('Approval policy selection requires an idle Codex session without pending mutations or approvals');
    this.nextTurnApproval = mode;
    this.snapshot.approvalMode = { ...this.snapshot.approvalMode!, pending: mode };
    this.emitState();
  }
  readonly modelOperations: ModelOperations = {
    supportsSelection: () => this.profile?.settingsMutation === true || this.profile?.version === '0.166.0',
    mutationState: () => this.modelMutation,
    list: async () => {
      const rpc = this.live();
      const models = await modelCatalog(rpc, this.harnessId);
      const effective = models.find(row => row.id === (this.nextTurnModel ?? this.snapshot.model?.id));
      const thinkingLevels = this.profile?.version === '0.166.0' ? effective?.thinkingLevels ?? [] : [];
      const thinkingLevel = thinkingLevels.length ? this.nextTurnEffort ?? (this.nextTurnModel ? effective?.defaultThinkingLevel : this.snapshot.nativeSettings?.reasoningEffort) ?? effective?.defaultThinkingLevel ?? '' : '';
      this.snapshot.thinkingLevels = thinkingLevels;
      this.snapshot.thinkingLevel = thinkingLevel;
      this.snapshot.capabilities.thinkingLevel = this.profile?.version === '0.166.0' && models.some(row => Boolean(row.thinkingLevels?.length));
      return { cwd: this.snapshot.cwd, current: this.snapshot.model, pendingModel: this.snapshot.pendingModel ?? null, models, thinkingLevel, thinkingLevels };
    },
    select: async (selection) => {
      if (this.profile?.version === '0.166.0') {
        if (selection.kind !== 'native') throw new Error('Codex requires a native model selection value');
        if (this.rewinding || this.snapshot.phase !== 'idle' || this.submitting || this.activeTurnId) throw new Error('Model selection requires an idle Codex session');
        const catalog = await this.modelOperations.list();
        const model = catalog.models.find(row => row.id === selection.model);
        if (!model) throw new Error('Model is not in the native Codex catalog');
        if (selection.thinkingLevel !== undefined && !model.thinkingLevels?.includes(selection.thinkingLevel)) throw new Error('Reasoning effort is not supported by this Codex model');
        this.nextTurnEffort = selection.thinkingLevel;
        this.nextTurnModel = model.id;
        this.snapshot.thinkingLevels = model.thinkingLevels ?? [];
        this.snapshot.thinkingLevel = selection.thinkingLevel ?? model.defaultThinkingLevel ?? '';
        this.snapshot.pendingModel = this.snapshot.model?.id === model.id ? null : model;
        delete this.snapshot.error;
        this.emitState();
        return this.state();
      }
      if (!this.profile?.settingsMutation) throw new Error('Model/settings mutation is not validated for this Codex protocol profile; no native operation was sent');
      if (selection.kind !== "native") throw new Error("Codex requires a native model selection value");
      if (this.modelMutation !== "idle") throw new Error("Model mutation is pending or uncertain; explicitly reopen to reconcile before another mutation");
      const model = requiredString(selection.model, "model selection value");
      this.live();
      this.modelMutation = "pending";
      this.emitState();
      let settingsObserved = false;
      // Public metadata-only operation. No inference, global config or unrelated overrides.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let observed!: () => void;
      const notification = new Promise<void>((resolve, reject) => {
        observed = () => { settingsObserved = true; resolve(); };
        timer = setTimeout(() => reject(new Error("Model update is uncertain: native acknowledgement/settings did not both settle; explicitly reopen to reconcile, do not retry")), this.options.modelNotificationTimeoutMs ?? 5_000);
      });
      this.settingsObservers.add(observed);
      try {
        await Promise.all([this.live().request("thread/settings/update", { threadId: this.nativeId(), model }), notification]);
        this.modelMutation = "idle";
        this.emitState();
        return this.state();
      } catch (error) {
        // No request ID exists on settings notifications. A timed-out operation
        // quarantines this transport: no later request can consume its late event.
        // Only disposing/reopening into an authoritative native resume reconciles.
        const explicitRejection = isServiceRejection(error) && !settingsObserved;
        this.modelMutation = explicitRejection ? "idle" : "uncertain";
        if (!explicitRejection) this.snapshot.error = "Model update is uncertain; prompt, selection, model edits and deletion are blocked. Explicitly reopen this session to reconcile native settings.";
        this.emitState();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        this.settingsObservers.delete(observed);
      }
    },
  };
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
  private threadStatus = "idle";
  private activeFlags: string[] = [];
  private submitting?: AdapterPromptInput;
  private disposing = false;
  private bootstrapPending = true;
  private bootstrapNotifications: Array<{ method: string; params: unknown }> = [];
  private bootstrapBytes = 0;
  private bootstrapFailure?: CodexRpcError;
  private readonly bootstrapMaxCount = 256;
  private readonly bootstrapMaxBytes = 1024 * 1024;

  constructor(private readonly cwd: string, sessionId: string, nativeSession: NativeSessionRefDto, private readonly options: CodexAdapterOptions) {
    this.sessionId = sessionId;
    this.harnessId = options.registrationId ?? "codex";
    this.snapshot = { cwd, sessionId, sessionTitle: "Codex session", harnessId: this.harnessId, nativeSession,
      phase: "starting", activity: "idle", pendingInteractions: [], capabilities: { ...capabilities, harness: this.harnessId },
      isStreaming: false, outputStreaming: false, isRetrying: false, isCompacting: false, stats: emptyStats() };
  }

  async start(input: AdapterCreateInput | AdapterOpenInput): Promise<this> {
    if ("nativeSession" in input && (input.nativeSession.persistence === "ephemeral" || !input.nativeSession.sessionId)) {
      this.unavailable("This ephemeral Codex session expired with its native process. Remove it or create a new session.");
      return this;
    }
    const rpc = new CodexTransport({ ...this.options, cwd: this.cwd }, {
      notification: (message) => {
        if (this.rpc === rpc && !this.disposing && !rpc.closed && this.snapshot.phase !== 'unavailable') this.ingressNotification(message.method, message.params);
      },
      request: (message) => { if (this.rpc === rpc && !this.disposing && !rpc.closed) this.requiredControl(message); },
      closed: (error) => { if (this.rpc === rpc) this.unavailable(error.message); },
      observation: (kind, bytes) => { if (this.rpc === rpc && !this.disposing) this.observe(kind, undefined, bytes); },
    });
    this.rpc = rpc;
    try {
      const profile = await initialize(rpc);
      this.assertBootstrapLive(rpc);
      this.profile = profile;
      this.snapshot.capabilities.models = this.modelOperations.supportsSelection();
      const opening = "nativeSession" in input;
      const response = await rpc.request(opening ? "thread/resume" : "thread/start", opening
        ? { threadId: input.nativeSession.sessionId }
        : { cwd: this.cwd, ...(profile.version === '0.166.0' ? { historyMode: 'paginated' } : {}), ...(input.persistence ? { ephemeral: input.persistence === "ephemeral" } : {}) });
      this.assertBootstrapLive(rpc);
      const thread = nativeThread(response);
      if (this.profile.version === '0.166.0') validatePublicThreadEnvelope(thread, object(response)!);
      if (opening && thread.id !== input.nativeSession.sessionId) throw new CodexRpcError("Codex resumed a different native thread", "protocol");
      this.paginatedHistory = this.profile.version === '0.166.0' && thread.historyMode === 'paginated' && thread.ephemeral === false;
      const paginated = opening && this.profile.version === "0.166.0" && thread.historyMode === "paginated";
      const hydratedThread = paginated ? await this.loadPaginatedHistory(rpc, thread, object(response)!, requiredString(input.nativeSession.sessionId, "thread ID")) : thread;
      this.assertBootstrapLive(rpc);
      this.hydrate(hydratedThread, object(response)!, opening);
      if (opening && ((!paginated && incompleteHistory(thread, object(response)!)) || this.historyOmitted)) {
        this.unavailable('Codex native history is incomplete (paging, non-full or undisplayed items); observed messages are retained. Bounded native history loading is not yet implemented.');
        await rpc.dispose();
        return this;
      }
      // Seed canonical turns/items once before processing native facts, including
      // frames delivered synchronously after the response in the same stdout chunk.
      const pending = this.bootstrapNotifications;
      this.clearBootstrap();
      for (const message of pending) {
        if (this.disposing || this.rpc !== rpc || rpc.closed || this.snapshot.phase === 'unavailable') break;
        this.notification(message.method, message.params);
      }
      if (this.profile.version === '0.166.0') await this.modelOperations.list();
      return this;
    } catch (error) {
      if (this.rpc === rpc) this.unavailable(error instanceof Error ? error.message : "Could not open Codex");
      await rpc.dispose();
      if (!("nativeSession" in input)) throw this.bootstrapFailure ?? error;
      return this;
    }
  }

  state(): SessionSnapshotDto {
    this.snapshot.capabilities.operationSupport = { ...this.snapshot.capabilities.operationSupport, edit: { status: this.paginatedHistory && !this.rewinding && !this.historyOmitted && !this.disposing && this.snapshot.phase === 'idle' && !this.activeTurnId && !this.submitting && !this.controls.size && this.modelMutation === 'idle' ? 'supported' : 'unsupported', reason: 'Native rewind requires idle, complete paginated Codex 0.166.0 history' } };
    return jsonRoundTrip({ ...this.snapshot, modelMutation: this.modelMutation === "idle" ? null : { status: this.modelMutation, reason: this.modelMutation === "pending" ? "Native model update is pending; conflicting mutations are blocked" : "Native model update is uncertain; explicitly reopen to reconcile before mutating" }, pendingInteractions: [...this.controls.values()].map((control) => control.request) });
  }
  async messages(): Promise<MessageDto[]> { return jsonRoundTrip([...this.transcript.values()].map(row => this.editTarget(row))); }

  private editTarget(row: TranscriptMessageDto): TranscriptMessageDto {
    const { operationTargets: _targets, ...clean } = row;
    if (!this.paginatedHistory || this.historyOmitted || row.role !== 'user' || !row.nativeExecutionId) return clean;
    const entries = [...this.items.values()].filter(item => item.native.type === 'userMessage' && itemMessageId(row.nativeExecutionId!, String(item.native.id)) === row.id);
    const item = entries[0]?.native;
    const first = [...this.items.entries()].find(([key, value]) => key === itemMessageId(row.nativeExecutionId!, String(value.native.id)) && value.native.type === 'userMessage');
    if (!item || first?.[0] !== row.id || !Array.isArray(item.content) || item.content.length !== 1) return clean;
    const content = object(item.content[0]);
    if (content?.type !== 'text' || typeof content.text !== 'string' || !content.text.trim() || content.text !== row.text || content.text_elements !== undefined && (!Array.isArray(content.text_elements) || content.text_elements.length)) return clean;
    return { ...clean, operationTargets: { edit: { sessionId: this.sessionId, reference: row.id } } };
  }

  private localHistory(): NativeObject {
    return { turns: [...this.turns].map(([turnId, turn]) => ({ id: turnId, status: turn.status, items: [...this.items].filter(([key, item]) => key === itemMessageId(turnId, String(item.native.id))).map(([, item]) => item.native) })) };
  }

  private historyShape(thread: NativeObject): string {
    if (!Array.isArray(thread.turns)) throw new Error('Missing authoritative Codex history');
    return canonicalNative(thread.turns.map(value => {
      const turn = object(value)!;
      return { id: turn.id, status: turn.status, items: turn.items };
    }));
  }

  async rewind(messageId: string): Promise<void> {
    if (!this.paginatedHistory || this.profile?.version !== '0.166.0') throw new Error('Codex rewind requires validated paginated 0.166.0 history');
    if (this.rewinding || this.modelMutation !== 'idle' || this.submitting || this.activeTurnId || this.controls.size || this.snapshot.phase !== 'idle' || this.threadStatus !== 'idle') throw new Error('Codex rewind requires an idle session');
    const target = this.transcript.get(messageId);
    if (!target || !this.editTarget(target).operationTargets?.edit) throw new Error('Codex message is not a verified editable user turn');
    const rpc = this.live(); const id = this.nativeId();
    const local = this.localHistory();
    this.rewinding = true; this.emitState();
    try {
      const read = object(await rpc.request('thread/read', { threadId: id, includeTurns: false }));
      const thread = nativeThread(read);
      if (thread.id !== id || thread.historyMode !== 'paginated' || object(thread.status)?.type !== 'idle') throw new Error('Codex rewind authority changed; reopen to reconcile');
      const before = await this.loadPaginatedHistory(rpc, thread, {}, id);
      if (this.historyShape(before) !== this.historyShape(local) || this.activeTurnId || this.controls.size || this.threadStatus !== 'idle') throw new Error('Codex history changed before rewind; reopen to reconcile');
      const turns = before.turns as NativeObject[];
      const index = turns.findIndex(turn => turn.id === target.nativeExecutionId);
      if (index < 0) throw new Error('Codex rewind target disappeared');
      const expected = { turns: turns.slice(0, index) };
      if (this.historyShape(local) !== this.historyShape(this.localHistory())) throw new Error('Codex changed during rewind verification');
      this.nativeRevertPending = true;
      const result = object(await rpc.request('thread/revert', { threadId: id, beforeTurnId: target.nativeExecutionId }));
      const reverted = nativeThread(result);
      if (reverted.id !== id || reverted.historyMode !== 'paginated' || object(reverted.status)?.type !== 'idle') throw new Error('Codex rewind identity or status mismatch');
      const after = await this.loadPaginatedHistory(rpc, reverted, result!, id);
      if (this.historyShape(after) !== this.historyShape(expected) || this.activeTurnId || this.controls.size || this.threadStatus !== 'idle') throw new Error('Codex rewind prefix could not be verified');
      this.transcript.clear(); this.items.clear(); this.turns.clear(); this.lastAssistantByTurn.clear(); this.outputItems.clear(); this.cancelledItems.clear();
      this.historyOmitted = false; this.activeFlags = []; this.activeTurnId = undefined;
      const settings = this.snapshot.nativeSettings, policy = this.snapshot.approvalMode, model = this.snapshot.model;
      this.hydrate(after, {}, true);
      this.snapshot.nativeSettings = settings; this.snapshot.approvalMode = policy; this.snapshot.model = model;
      if (this.historyOmitted) throw new Error('Codex rewind retained undisplayed history');
      for (const row of this.transcript.values()) this.emit({ type: 'message_replace', sessionId: this.sessionId, message: this.editTarget(row), final: true });
    } catch (error) {
      this.unavailable('Codex rewind could not be reconciled; explicitly reopen before any further mutation. No correction was submitted.');
      await rpc.dispose(); throw error;
    } finally { this.nativeRevertPending = false; this.rewinding = false; this.emitState(); }
  }
  subscribe(listener: (event: SessionServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async prompt(input: AdapterPromptInput): Promise<PromptReceiptDto> {
    if (this.rewinding) throw new Error('Codex rewind is pending; prompting is blocked');
    if (this.modelMutation !== "idle") throw new Error("Native model mutation is pending or uncertain; explicitly reopen before prompting");
    const rpc = this.live();
    if (input.mode !== "prompt") throw new Error(`Codex ${input.mode} input is not supported`);
    if (input.attachments.length) throw new Error("Codex attachments are not supported by this integration");
    if (!input.message.trim()) throw new Error("A Codex prompt must not be empty");
    if (this.submitting || this.snapshot.phase !== "idle" || this.activeTurnId) throw new Error("Codex is already active; concurrent prompts and steering are disabled");
    if (input.expectedExecutionId) throw new Error("Codex steering is disabled; an expected execution cannot start a new turn");
    this.submitting = input;
    this.snapshot.activeExecution = { id: input.executionId, owner: "host" };
    this.snapshot.phase = "starting";
    this.snapshot.activity = "working";
    delete this.snapshot.error;
    this.emitState();
    try {
      const result = object(await rpc.request("turn/start", {
        threadId: this.nativeId(), input: [{ type: "text", text: input.message, text_elements: [] }],
        ...(this.nextTurnModel ? { model: this.nextTurnModel } : {}),
        ...(this.nextTurnEffort ? { effort: this.nextTurnEffort } : {}),
        ...(this.nextTurnApproval ? { approvalPolicy: this.nextTurnApproval } : {}),
        ...(input.clientMessageId ? { clientUserMessageId: input.clientMessageId } : {}),
      }));
      const turn = object(result?.turn);
      const turnId = requiredString(turn?.id, "accepted turn ID");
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
      if (!existing) this.turns.set(turnId, { executionId: input.executionId, status: "inProgress" });
      // Native events can precede this response, including a terminal event. Do not resurrect it.
      if (!existing || existing.status === "inProgress") {
        this.activeTurnId = turnId;
        this.snapshot.activeExecution = { id: input.executionId, owner: "host", nativeExecutionId: turnId };
        if (this.threadStatus === "idle") this.threadStatus = "active";
        this.reconcile();
      }
      return { sessionId: this.sessionId, executionId: input.executionId, acknowledgement: "accepted", nativeExecutionId: turnId };
    } catch (error) {
      if (error instanceof CodexRpcError && error.ambiguous && !rpc.closed) {
        // A missing start reply must not overwrite an already observed terminal
        // (including its idle/settling status and any native failure details).
        const completed = [...this.turns].find(([, turn]) => turn.executionId === input.executionId && turn.status !== 'inProgress');
        if (completed) {
          return { sessionId: this.sessionId, executionId: input.executionId, nativeExecutionId: completed[0], acknowledgement: 'pending' };
        }
        // The request may have executed. Keep observed native state; never retry it automatically.
        if (!this.activeTurnId) {
          this.snapshot.phase = "error";
          this.snapshot.activity = "idle";
          delete this.snapshot.activeExecution;
        }
        this.snapshot.error = diagnostic(error.message);
        this.emitState();
        return { sessionId: this.sessionId, executionId: input.executionId, acknowledgement: "pending",
          ...(this.activeTurnId ? { nativeExecutionId: this.activeTurnId } : {}) };
      }
      if (!this.activeTurnId && this.state().phase !== "unavailable") {
        this.snapshot.phase = "idle"; this.snapshot.activity = "idle"; delete this.snapshot.activeExecution;
      }
      this.snapshot.error = diagnostic(error instanceof Error ? error.message : "Codex rejected the prompt");
      this.emitState();
      // A service refusal is conclusive only before any turn evidence for this
      // execution. A terminal event may already have cleared activeTurnId.
      if (isServiceRejection(error) && !rpc.closed &&
        ![...this.turns.values()].some((turn) => turn.executionId === input.executionId)) {
        throw new NativePromptRejectedError(diagnostic(error.message));
      }
      throw error;
    } finally { this.submitting = undefined; }
  }

  async interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto> {
    const rpc = this.live();
    const execution = this.snapshot.activeExecution;
    const turnId = this.activeTurnId;
    if (!execution || execution.id !== expectedExecutionId || !turnId || this.turns.get(turnId)?.status !== "inProgress") {
      throw new Error("The Codex execution is no longer active; refresh before interrupting");
    }
    if (this.stoppedTurn === turnId) throw new Error("Stop was already requested for this Codex execution; wait for native termination");
    // Fence first: settling a blocking question must not recursively interrupt.
    // Always settle native RPCs, even if interrupt is subsequently rejected.
    // Native still owns termination; an interrupt ACK is not a terminal event.
    this.stoppedTurn = turnId;
    for (const [id, control] of this.controls) {
      if (control.turnId === turnId) this.cancelControl(id, 'cancelled');
    }
    try {
      await rpc.request("turn/interrupt", { threadId: this.nativeId(), turnId });
    } catch (error) {
      if (isServiceRejection(error)) {
        // This specific Stop did not take effect. New requests and an explicit
        // retry are valid, but previously answered controls stay settled.
        if (this.stoppedTurn === turnId) this.stoppedTurn = undefined;
      } else if (this.snapshot.activeExecution?.id === expectedExecutionId && this.activeTurnId === turnId) {
        this.snapshot.executionControl = { status: "unconfirmed", operation: "interrupt", executionId: expectedExecutionId, nativeExecutionId: turnId,
          observedAt: new Date().toISOString(), error: diagnostic(error instanceof Error ? error.message : "Codex did not confirm Stop") };
        this.emitState();
      }
      throw error;
    }
    return { sessionId: this.sessionId, executionId: expectedExecutionId, nativeExecutionId: turnId, acknowledged: true };
  }

  respondInteraction(response: InteractionResponseDto): boolean {
    const pending = this.controls.get(response.id);
    if (pending?.question) {
      if (!validQuestionResponse(pending.request, response)) return false;
      if (!this.rpc || this.rpc.closed || this.activeTurnId !== pending.turnId || this.turns.get(pending.turnId)?.status !== 'inProgress') return false;
      if (response.cancelled === true) { this.cancelControl(response.id, 'cancelled'); return true; }
      try { this.rpc.respond(pending.native.id, pending.question.encode(response)); } catch { return false; }
      this.removeControl(response.id, 'responded');
      return true;
    }
    if (!pending?.approval || response.sessionId !== this.sessionId || typeof response.choiceID !== "string"
      || Object.keys(response).some((key) => !["id", "sessionId", "choiceID", "confirmation"].includes(key))) return false;
    if (Date.parse(pending.request.expiresAt!) <= Date.now()) { this.cancelControl(response.id, "expired"); return false; }
    if (!this.rpc || this.rpc.closed || this.activeTurnId !== pending.turnId || this.turns.get(pending.turnId)?.status !== "inProgress") return false;
    const result = pending.approval.responses.get(response.choiceID);
    const choice = pending.approval.choices.find((entry) => entry.id === response.choiceID);
    if (!result || !choice) return false;
    if (response.confirmation !== undefined) {
      const confirmation = object(response.confirmation);
      if (!confirmation || Object.keys(confirmation).length !== 1 || confirmation.choiceID !== choice.id) return false;
    }
    if (choice.confirmation && response.confirmation?.choiceID !== choice.id) return false;
    try { this.rpc?.respond(pending.native.id, result); }
    catch { return false; }
    if (result.decision === "cancel") this.noteCancelledItem(pending);
    this.removeControl(response.id, "responded");
    return true;
  }

  cancelInteractions(reason: "timeout" | "disconnect" | "disposed"): void {
    for (const id of [...this.controls.keys()]) this.cancelControl(id, reason === "timeout" ? "expired" : reason === "disposed" ? "disposed" : "cancelled");
  }

  async dispose(): Promise<void> {
    if (this.disposing) return this.rpc?.dispose();
    this.disposing = true;
    this.clearBootstrap();
    this.cancelInteractions("disposed");
    await this.rpc?.dispose();
    this.listeners.clear();
  }

  private live(): CodexTransport {
    if (this.disposing || !this.rpc || this.rpc.closed || this.snapshot.phase === "unavailable") throw new Error(this.snapshot.error ?? "Codex is unavailable");
    return this.rpc;
  }
  private nativeId(): string { return requiredString(this.snapshot.nativeSession.sessionId, "thread ID"); }
  private emit(event: SessionServiceEvent): void {
    if (event.type === "message_start" || event.type === "message_replace" || event.type === "message_part" || event.type === "message_delta") {
      const id = "message" in event ? event.message.id : event.messageId;
      const revision = { scope: transcriptScope, sequence: ++transcriptSequence };
      const message = this.transcript.get(id);
      if (message) message.hostRevision = revision;
      if ("message" in event) { event.message = this.editTarget(event.message); event.message.hostRevision = revision; }
      event.hostRevision = revision;
    }
    const wire = jsonRoundTrip(event);
    for (const listener of this.listeners) { try { listener(wire); } catch { /* Serving listeners are isolated. */ } }
  }
  private emitState(): void { this.emit({ type: "state", state: this.state() }); }
  private observeOutput(key: string, streaming: boolean) {
    if (streaming) this.outputItems.add(key); else this.outputItems.delete(key);
    const outputStreaming = this.outputItems.size > 0;
    if (this.snapshot.outputStreaming !== outputStreaming) {
      this.snapshot.outputStreaming = outputStreaming;
      this.emit({ type: "runtime_observed", state: this.state() });
    }
  }

  /** Exact 0.166 paginated history path. The resume response remains identity/config authority. */
  private async loadPaginatedHistory(rpc: CodexTransport, resumeThread: NativeObject, resumeResponse: NativeObject, expectedId: string): Promise<NativeObject> {
    const cursorField = (value: unknown, field: string, required = false): string | null | undefined => {
      if (value === undefined && !required) return undefined;
      if (value === null) return null;
      if (typeof value !== "string" || !value || Buffer.byteLength(value) > paginatedHistoryCaps.cursorBytes) throw new CodexRpcError(`Invalid Codex paginated ${field}`, "protocol");
      return value;
    };
    // Resume cursors describe its partial window. A fresh asc scan from null to
    // nextCursor:null is the independent completeness authority; do not compare opaque cursors.
    cursorField(resumeResponse.turnsBackwardsCursor, "resume turns cursor");
    cursorField(resumeResponse.itemsBackwardsCursor, "resume items cursor");
    const started = Date.now(), seenCursors = new Set<string>(), turns = new Map<string, NativeObject>();
    let cursor: string | null = null, itemCount = 0, bytes = 0, pages = 0;
    do {
      if (++pages > paginatedHistoryCaps.pages || Date.now() - started > paginatedHistoryCaps.deadlineMs) throw new CodexRpcError("Codex paginated history exceeded the bounded loader deadline", "protocol");
      this.assertBootstrapLive(rpc);
      const remaining = paginatedHistoryCaps.deadlineMs - (Date.now() - started);
      if (remaining <= 0) throw new CodexRpcError("Codex paginated history exceeded the bounded loader deadline", "protocol");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expiry = new Promise<never>((_, reject) => { timer = setTimeout(() => {
        this.unavailable("Codex paginated history exceeded the bounded loader deadline");
        void rpc.dispose(); // Bounds host admission; it does not claim native operation preemption.
        reject(new CodexRpcError("Codex paginated history exceeded the bounded loader deadline", "timeout", true));
      }, remaining); });
      let page: unknown;
      try { page = await Promise.race([rpc.request("thread/turns/list", { threadId: expectedId, cursor, limit: paginatedHistoryCaps.turns, sortDirection: "asc", itemsView: "full" }), expiry]); }
      finally { if (timer) clearTimeout(timer); }
      this.assertBootstrapLive(rpc);
      const result = object(page);
      if (!result || !Array.isArray(result.data)) throw new CodexRpcError("Invalid Codex paginated turns response", "protocol");
      const next = cursorField(result.nextCursor, "next cursor", true);
      cursorField(result.backwardsCursor, "backwards cursor");
      if (next === undefined) throw new CodexRpcError("Invalid Codex paginated next cursor", "protocol");
      if (typeof next === "string" && seenCursors.has(next)) throw new CodexRpcError("Invalid or repeated Codex paginated history cursor", "protocol");
      if (!result.data.length && next !== null) throw new CodexRpcError("Empty Codex paginated history page continued", "protocol");
      for (const value of result.data) {
        const turn = object(value);
        if (!turn || !Array.isArray(turn.items) || turn.itemsView !== "full") throw new CodexRpcError("Incomplete Codex paginated turn", "protocol");
        const turnId = requiredString(turn.id, "paginated turn ID");
        this.turnStatus(turn.status);
        const normalized = canonicalNative(turn); bytes += Buffer.byteLength(normalized); itemCount += turn.items.length;
        if (bytes > paginatedHistoryCaps.bytes || itemCount > paginatedHistoryCaps.items || turns.size >= paginatedHistoryCaps.turns && !turns.has(turnId)) throw new CodexRpcError("Codex paginated history exceeded bounded limits", "protocol");
        const previous = turns.get(turnId);
        if (previous && canonicalNative(previous) !== normalized) throw new CodexRpcError("Conflicting duplicate Codex paginated turn", "protocol");
        const itemIds = new Set<string>();
        for (const item of turn.items) {
          const nativeItem = object(item);
          if (!nativeItem || typeof nativeItem.type !== "string" || !nativeItem.type) throw new CodexRpcError("Malformed Codex paginated item", "protocol");
          const itemId = requiredString(nativeItem.id, "paginated item ID");
          if (itemIds.has(itemId)) throw new CodexRpcError("Conflicting duplicate Codex paginated item", "protocol");
          itemIds.add(itemId);
        }
        turns.set(turnId, turn);
      }
      if (typeof next === "string") seenCursors.add(next);
      cursor = next === null ? null : next;
    } while (cursor !== null);
    return { ...resumeThread, turns: [...turns.values()] };
  }

  private hydrate(thread: NativeObject, settings: NativeObject, opening: boolean): void {
    const id = requiredString(thread.id, "thread ID");
    const ephemeral = thread.ephemeral === true;
    this.snapshot.nativeSession = { harnessId: this.harnessId, sessionId: id, persistence: ephemeral ? "ephemeral" : "persistent",
      status: ephemeral ? "live-only" : opening ? "resumable" : "unmaterialized" };
    const model = typeof settings.model === "string" ? settings.model : typeof thread.model === "string" ? thread.model : undefined;
    const nativeProvider = typeof settings.modelProvider === "string" ? settings.modelProvider : String(thread.modelProvider ?? "codex");
    const effort = typeof settings.reasoningEffort === "string" ? settings.reasoningEffort : undefined;
    if (typeof settings.cwd === "string") this.snapshot.cwd = settings.cwd;
    if (this.profile?.version === '0.166.0') this.snapshot.approvalMode = approvalMode(settings, this.nextTurnApproval);
    this.snapshot.nativeSettings = {
      ...(model ? { model } : {}), modelProvider: nativeProvider, ...(effort ? { reasoningEffort: effort } : {}),
      ...(typeof settings.approvalPolicy === "string" ? { permissionMode: `${settings.approvalPolicy}${typeof settings.approvalsReviewer === "string" ? ` (${settings.approvalsReviewer})` : ""}` } : {}),
      ...(typeof object(settings.sandbox)?.type === "string" ? { sandboxMode: String(object(settings.sandbox)!.type) } : {}),
    };
    if (model) this.snapshot.model = { id: model, provider: this.harnessId, name: model, reasoning: Boolean(effort) };
    if (typeof thread.name === "string") { this.snapshot.sessionName = thread.name; this.snapshot.sessionTitle = thread.name; }
    this.threadStatus = String(object(thread.status)?.type ?? "idle");
    if (Array.isArray(thread.turns)) for (const value of thread.turns) {
      const turn = object(value);
      if (!turn || typeof turn.id !== "string") continue;
      const status = this.turnStatus(turn.status);
      const active = status === "inProgress" && this.threadStatus === "active";
      this.turns.set(turn.id, { status, ...(active ? { executionId: randomUUID() } : {}) });
      if (active) this.activeTurnId = turn.id;
      if (Array.isArray(turn.items)) for (const value of turn.items) {
        const item = object(value);
        const completed = !active || item?.type === "userMessage" || ["completed", "failed", "declined"].includes(String(item?.status));
        this.updateItem(turn.id, item, completed, undefined, false);
      }
      if (status === "failed") this.turnFailure(turn.id, turn.error, false);
      // An unknown item makes the restored transcript incomplete. Do not infer
      // an empty stopped response from a turn whose content we could not read.
      if (status === "interrupted" && !this.historyOmitted) this.interruptedTurn(turn.id, false);
    }
    this.countMessages();
    this.snapshot.phase = "idle";
    delete this.snapshot.error;
    this.reconcile();
  }

  private turnStatus(value: unknown): Turn["status"] {
    if (value === "inProgress" || value === "completed" || value === "interrupted" || value === "failed") return value;
    throw new CodexRpcError("Unknown required Codex turn status", "protocol");
  }

  private reconcile(): void {
    if (this.snapshot.phase === "unavailable") return;
    const active = this.activeTurnId ? this.turns.get(this.activeTurnId) : undefined;
    if (active?.status === "inProgress") {
      this.snapshot.activeExecution = { id: active.executionId!, owner: "host", nativeExecutionId: this.activeTurnId };
      this.snapshot.phase = this.threadStatus === "idle" ? "settling" : "running";
    } else {
      delete this.snapshot.activeExecution;
      this.snapshot.phase = this.threadStatus === "active" ? "settling" : this.threadStatus === "systemError" ? "error" : "idle";
    }
    this.snapshot.isStreaming = this.snapshot.phase === "running";
    this.snapshot.activity = [...this.controls.values()].some(control => !!control.approval) || this.activeFlags.includes("waitingOnApproval") ? "waiting-approval"
      : [...this.controls.values()].some(control => !!control.question) || this.activeFlags.includes("waitingOnUserInput") ? "waiting-input"
      : this.snapshot.isRetrying ? "retrying"
      : this.snapshot.phase === "idle" || this.snapshot.phase === "error" ? "idle" : "working";
    this.emitState();
  }

  private clearBootstrap(): void {
    this.bootstrapPending = false;
    this.bootstrapNotifications = [];
    this.bootstrapBytes = 0;
  }
  private assertBootstrapLive(rpc: CodexTransport): void {
    if (this.bootstrapFailure) throw this.bootstrapFailure;
    if (this.disposing || this.rpc !== rpc || rpc.closed || this.snapshot.phase === 'unavailable') {
      throw new CodexRpcError(this.snapshot.error || 'Codex bootstrap ended before hydration; explicitly reopen to reconcile', 'closed', true);
    }
  }
  private ingressNotification(method: string, value: unknown): void {
    if (!this.bootstrapPending) { this.notification(method, value); return; }
    if (method === 'thread/started') return; // Response remains identity authority.
    const params = object(value);
    const expected = this.snapshot.nativeSession.sessionId;
    if (typeof params?.threadId !== 'string' || expected && params.threadId !== expected) { this.observe(method, value); return; }
    const bytes = Buffer.byteLength(JSON.stringify({ method, params }));
    if (this.bootstrapNotifications.length >= this.bootstrapMaxCount || this.bootstrapBytes + bytes > this.bootstrapMaxBytes) {
      this.bootstrapFailure = new CodexRpcError('Codex bootstrap notification budget exceeded; explicitly reopen to reconcile. No input was replayed.', 'protocol', true);
      this.unavailable(this.bootstrapFailure.message);
      void this.rpc?.dispose();
      return;
    }
    this.bootstrapNotifications.push({ method, params });
    this.bootstrapBytes += bytes;
  }

  private notification(method: string, value: unknown): void {
    const params = object(value);
    if (method === "thread/started") return; // Start/resume response is the initial identity authority.
    if (!params || params.threadId !== this.snapshot.nativeSession.sessionId) { this.observe(method, value); return; }
    if (method === "thread/settings/updated") {
      const settings = object(params.threadSettings);
      if (!settings) throw new CodexRpcError("Invalid Codex thread settings notification", "protocol");
      const model = requiredString(settings.model, "effective model");
      const provider = requiredString(settings.modelProvider, "effective model provider");
      const effort = typeof settings.effort === "string" ? settings.effort : undefined;
      if (this.profile?.version === '0.166.0') this.snapshot.approvalMode = approvalMode(settings, this.nextTurnApproval);
      this.snapshot.nativeSettings = {
        model, modelProvider: provider,
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(typeof settings.approvalPolicy === "string" ? { permissionMode: `${settings.approvalPolicy}${typeof settings.approvalsReviewer === "string" ? ` (${settings.approvalsReviewer})` : ""}` } : {}),
        ...(typeof object(settings.sandboxPolicy)?.type === "string" ? { sandboxMode: String(object(settings.sandboxPolicy)!.type) } : {}),
      };
      this.snapshot.model = { id: model, provider: this.harnessId, name: model, reasoning: Boolean(effort) };
      this.emitState();
      for (const observed of this.settingsObservers) observed();
      return;
    }
    if (method === "thread/status/changed") {
      const status = object(params.status);
      if (!status || !["idle", "active", "notLoaded", "systemError"].includes(String(status.type))) throw new CodexRpcError("Unknown required Codex thread state", "protocol");
      // Native revert unloads and reloads this same thread before its response.
      // Keep the mutation quarantined until independent prefix verification.
      if (status.type === 'notLoaded' && this.nativeRevertPending) return;
      this.threadStatus = String(status.type);
      this.activeFlags = Array.isArray(status.activeFlags) ? status.activeFlags.filter((flag): flag is string => typeof flag === "string") : [];
      if (this.threadStatus === "notLoaded") { this.unavailable("Codex unloaded this native thread"); void this.rpc?.dispose(); }
      else this.reconcile();
      return;
    }
    if (method === "serverRequest/resolved") {
      const id = typeof params.requestId === "string" || typeof params.requestId === "number" ? this.nativeControlIds.get(requestKey(params.requestId)) : undefined;
      if (id) this.removeControl(id, "native");
      return;
    }
    if (method === "thread/closed") { this.unavailable("Codex closed this native thread"); void this.rpc?.dispose(); return; }
    if (method === "thread/tokenUsage/updated") { this.usage(object(params.tokenUsage)); return; }
    if (method === "turn/started") {
      const turn = object(params.turn);
      const id = requiredString(turn?.id, "turn ID");
      if (this.turns.get(id)?.status && this.turns.get(id)?.status !== "inProgress") { this.observe("late-turn-start", params); return; }
      this.turns.set(id, { status: "inProgress", executionId: this.turns.get(id)?.executionId ?? this.submitting?.executionId ?? randomUUID() });
      this.activeTurnId = id; this.threadStatus = "active"; this.snapshot.isRetrying = false;
      this.reconcile(); return;
    }
    if (method === "turn/completed") { this.completeTurn(object(params.turn)); return; }
    const turnId = typeof params.turnId === "string" ? params.turnId : undefined;
    if (method === "error") {
      if (turnId && turnId !== this.activeTurnId) { this.observe("late-native-error", params); return; }
      this.snapshot.error = diagnostic(object(params.error)?.message);
      if (turnId === this.activeTurnId && params.willRetry === true) this.snapshot.isRetrying = true;
      this.emit({ type: "error", sessionId: this.sessionId, error: this.snapshot.error }); this.reconcile(); return;
    }
    if (!turnId || !this.turns.has(turnId) || this.turns.get(turnId)!.status !== "inProgress") { this.observe(`late-or-unbound:${method}`, params); return; }
    if (method === "item/started" || method === "item/completed") {
      this.updateItem(turnId, object(params.item), method === "item/completed", typeof params.startedAtMs === "number" ? new Date(params.startedAtMs).toISOString() : undefined);
      return;
    }
    if (method === "item/agentMessage/delta" || method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
      this.textDelta(method, params, turnId); return;
    }
    if (method === "item/reasoning/summaryPartAdded") return; // A text delta supplies the actual native content.
    if (method === "item/commandExecution/outputDelta") {
      const itemId = requiredString(params.itemId, "item ID");
      const item = this.items.get(itemMessageId(turnId, itemId));
      if (!item || item.completed || typeof params.delta !== "string") { this.observe(method, params); return; }
      this.commandOutputDelta(turnId, itemId, item, params.delta); return;
    }
    if (method === "turn/plan/updated" || method === "turn/diff/updated") {
      const text = method === "turn/diff/updated" ? `Changes\n\`\`\`diff\n${typeof params.diff === "string" ? params.diff : ""}\n\`\`\``
        : `Plan\n${Array.isArray(params.plan) ? params.plan.map((step) => { const value = object(step); return `${String(value?.status ?? "pending")}: ${String(value?.step ?? "")}`; }).join("\n") : ""}`;
      const id = `codex:${turnId}:${method}`;
      const message: TranscriptMessageDto = { role: "system", id, nativeExecutionId: turnId, status: "completed", parts: [{ type: "text", id: `${id}:text`, text }], text };
      this.transcript.set(id, message); this.countMessages(); this.emit({ type: "message_replace", sessionId: this.sessionId, message, final: true }); return;
    }
    this.observe(method, params);
  }

  private updateItem(turnId: string, native: NativeObject | undefined, completed: boolean, timestamp?: string, publish = true): void {
    if (!native || typeof native.id !== "string") throw new CodexRpcError("Codex item has no identity", "protocol");
    const key = itemMessageId(turnId, native.id);
    const previous = this.items.get(key);
    if (previous?.completed) { this.observe("duplicate-item", { threadId: this.nativeId(), turnId }); return; }
    const observedAt = previous?.timestamp ?? timestamp ?? (publish ? new Date().toISOString() : undefined);
    const item: Item = { native: { ...previous?.native, ...native }, completed, ...(observedAt ? { timestamp: observedAt } : {}) };
    if (!completed && previous) for (const field of ["text", "aggregatedOutput", "summary", "content"]) {
      if (native[field] == null || native[field] === "" || (Array.isArray(native[field]) && !native[field].length)) item.native[field] = previous.native[field];
    }
    const mapped = projectItem(item.native, turnId, this.turns.get(turnId)?.executionId, item.timestamp, completed);
    if (!mapped) { if (publish) this.observe(`item:${String(item.native.type)}`, item.native); else this.historyOmitted = true; return; }
    // Unknown native variants are observed in bounded/redacted form, never retained as raw items.
    this.items.set(key, item);
    if (publish && (completed || native.type === "agentMessage" || native.type === "reasoning")) this.observeOutput(key, !completed);
    this.publishItem(turnId, item, completed, publish, mapped);
    if (native.type === "userMessage" && completed && this.snapshot.nativeSession.persistence === "persistent") {
      this.snapshot.nativeSession.status = "resumable";
      if (publish) this.emitState();
    }
  }

  private publishItem(turnId: string, item: Item, final: boolean, publish = true, mapped?: TranscriptMessageDto): void {
    const message = mapped ?? projectItem(item.native, turnId, this.turns.get(turnId)?.executionId, item.timestamp, final);
    if (!message) { if (publish) this.observe(`item:${String(item.native.type)}`, item.native); return; }
    if (item.native.status === "declined" && this.cancelledItems.has(message.id)) {
      message.status = "interrupted";
      for (const part of message.parts) if (part.type === "toolCall") part.status = "cancelled";
    }
    const previous = this.transcript.get(message.id);
    message.hostRevision = { scope: transcriptScope, sequence: ++transcriptSequence };
    this.transcript.set(message.id, message);
    if (message.role === "assistant") this.lastAssistantByTurn.set(turnId, message.id);
    if (!publish) return; // Bulk hydration counts once after the canonical reduction.
    this.countMessages();
    const correlation = { sessionId: this.sessionId, executionId: message.executionId, nativeExecutionId: turnId, nativeItemId: message.nativeItemId,
      ...(typeof item.native.clientId === "string" ? { clientMessageId: item.native.clientId } : {}),
      ...(this.submitting?.sourceClientId ? { sourceClientId: this.submitting.sourceClientId } : {}) };
    if (!previous) this.emit({ ...correlation, type: "message_start", message });
    if (final || previous) this.emit({ ...correlation, type: "message_replace", message, final });
  }

  private commandOutputDelta(turnId: string, itemId: string, item: Item, delta: string): void {
    const messageId = itemMessageId(turnId, itemId);
    const message = this.transcript.get(messageId);
    const index = message?.parts.findIndex((part) => part.type === "toolCall") ?? -1;
    const tool = message?.parts[index];
    if (!message || tool?.type !== "toolCall") throw new CodexRpcError("Codex command output has no tool part", "protocol");
    if (!tool.result) {
      tool.result = { parts: [{ type: "text", id: `${messageId}:result`, text: "", nativeItemId: itemId, nativeExecutionId: turnId }], isError: false };
      this.emit({ type: "message_part", sessionId: this.sessionId, messageId, index, part: tool });
    }
    const text = tool.result.parts.find((part) => part.type === "text");
    if (!text || text.type !== "text") throw new CodexRpcError("Codex command output changed result kind", "protocol");
    this.observeOutput(messageId, true);
    text.text += delta;
    item.native.aggregatedOutput = text.text;
    // The same stable message/part delta reaches nested tool-result text. Only the
    // final item sends its authoritative aggregate; each chunk is not a prefix resend.
    this.emit({ type: "message_delta", sessionId: this.sessionId, executionId: message.executionId, nativeExecutionId: turnId,
      nativeItemId: itemId, messageId, partId: text.id, delta });
  }

  private textDelta(method: string, params: NativeObject, turnId: string): void {
    const itemId = requiredString(params.itemId, "item ID");
    if (typeof params.delta !== "string") throw new CodexRpcError("Invalid Codex text delta", "protocol");
    const reasoning = method !== "item/agentMessage/delta";
    const index = reasoning ? (method === "item/reasoning/textDelta" ? params.contentIndex : params.summaryIndex) : 0;
    if (reasoning && (!Number.isSafeInteger(index) || Number(index) < 0 || Number(index) > 100)) throw new CodexRpcError("Invalid Codex reasoning part index", "protocol");
    const key = itemMessageId(turnId, itemId);
    let item = this.items.get(key);
    if (!item) { this.updateItem(turnId, { type: reasoning ? "reasoning" : "agentMessage", id: itemId, text: "", summary: [], content: [] }, false); item = this.items.get(key)!; }
    if (item.completed) { this.observe("late-text-delta", params); return; }
    const message = this.transcript.get(key);
    this.observeOutput(key, true);
    if (!message) { this.observe("unmapped-text-delta", params); return; }
    const field = !reasoning ? "text" : method === "item/reasoning/textDelta" ? "content" : "summary";
    const partId = `${key}:${reasoning ? `${field}:${index}` : "text"}`;
    let part: MessagePartDto | undefined = message.parts.find((entry) => entry.id === partId);
    if (!part) {
      const created: MessagePartDto = { type: reasoning ? "thinking" : "text", id: partId, text: "", nativeItemId: itemId, nativeExecutionId: turnId };
      message.parts.push(created);
      this.emit({ type: "message_part", sessionId: this.sessionId, messageId: key, index: message.parts.length - 1, part: created });
      part = created;
    }
    if (!part || (part.type !== "text" && part.type !== "thinking")) throw new CodexRpcError("Codex delta changed item kind", "protocol");
    part.text += params.delta;
    if (!reasoning) { item.native.text = part.text; message.text = part.text; }
    else {
      const values = Array.isArray(item.native[field]) ? item.native[field] as string[] : [];
      while (values.length <= Number(index)) values.push("");
      values[Number(index)] = part.text; item.native[field] = values;
    }
    this.emit({ type: "message_delta", sessionId: this.sessionId, executionId: message.executionId, nativeExecutionId: turnId, nativeItemId: itemId, messageId: key, partId, delta: params.delta });
  }

  private completeTurn(native: NativeObject | undefined): void {
    const id = requiredString(native?.id, "completed turn ID");
    const turn = this.turns.get(id);
    if (!turn || turn.status !== "inProgress") { this.observe("late-turn-completion", native); return; }
    if (Array.isArray(native?.items)) for (const item of native.items) this.updateItem(id, object(item), true);
    for (const key of [...this.outputItems]) if (key.startsWith(`codex:${id}:`)) this.observeOutput(key, false);
    turn.status = this.turnStatus(native?.status);
    if (turn.status === "inProgress") throw new CodexRpcError("Codex completed a nonterminal turn", "protocol");
    for (const [key, item] of this.items) if (key.startsWith(`codex:${id}:`) && !item.completed) {
      const message = this.transcript.get(key);
      if (!message) continue;
      item.completed = true;
      const incompleteTool = message.parts.some((part) => part.type === "toolCall" && part.status === "running");
      message.status = turn.status === "interrupted" ? "interrupted" : turn.status === "failed" || incompleteTool ? "error" : "completed";
      if (incompleteTool && turn.status !== "interrupted") message.errorMessage = "Codex ended the turn before this tool's final result";
      for (const part of message.parts) if (part.type === "toolCall" && part.status === "running") {
        part.status = turn.status === "interrupted" ? "cancelled" : "error";
        if (part.result) part.result.isError = true;
      }
      this.emit({ type: "message_replace", sessionId: this.sessionId, message, final: true });
    }
    if (turn.status === "failed") this.turnFailure(id, native?.error, true);
    if (turn.status === "interrupted") this.interruptedTurn(id, true);
    for (const [webId, control] of this.controls) if (control.turnId === id) this.removeControl(webId, "native");
    if (id === this.activeTurnId) {
      this.activeTurnId = undefined; this.snapshot.isRetrying = false;
      delete this.snapshot.executionControl;
      if (turn.status === "failed") this.snapshot.error = diagnostic(object(native?.error)?.message);
      else if (turn.status === "completed") delete this.snapshot.error;
    }
    this.reconcile();
    if (turn.executionId) this.emit({ type: "execution_terminal", terminal: {
      sessionId: this.sessionId, executionId: turn.executionId, nativeExecutionId: id,
      outcome: turn.status === "completed" ? "succeeded" : turn.status === "interrupted" ? "interrupted" : "failed",
      observedAt: new Date().toISOString(),
    } });
  }

  /** Native terminal evidence owns this marker, including when history is rehydrated. */
  private interruptedTurn(turnId: string, publish: boolean): void {
    const key = this.lastAssistantByTurn.get(turnId);
    const previous = key ? this.transcript.get(key) : undefined;
    // Keep genuine failures intact; an empty assistant can carry the neutral terminal.
    const message: TranscriptMessageDto = previous && previous.status !== "error" && !previous.errorMessage
      ? { ...previous, status: "interrupted", stopped: true }
      : { role: "assistant", isError: false, id: `codex-turn-stopped:${turnId}`, nativeExecutionId: turnId, parts: [], text: "", status: "interrupted", stopped: true };
    this.transcript.set(message.id, message);
    if (publish) { this.countMessages(); this.emit({ type: "message_replace", sessionId: this.sessionId, message, final: true }); }
  }

  /** A turn error is native transcript content even when no error item exists. */
  private turnFailure(turnId: string, error: unknown, publish: boolean): void {
    const id = `codex-turn-error:${turnId}`;
    const message: TranscriptMessageDto = {
      id, role: "system", isError: true, status: "error", nativeExecutionId: turnId,
      executionId: this.turns.get(turnId)?.executionId,
      parts: [{ id: `${id}:text`, type: "text", text: "Codex turn failed" }],
      errorMessage: diagnostic(object(error)?.message),
      hostRevision: { scope: transcriptScope, sequence: ++transcriptSequence },
    };
    this.transcript.set(id, message);
    if (publish) { this.countMessages(); this.emit({ type: "message_replace", sessionId: this.sessionId, message, final: true }); }
  }

  private requiredControl(native: NativeRequest): void {
    if (this.bootstrapPending || !this.profile || this.disposing || this.snapshot.phase === 'unavailable') {
      this.rpc?.reject(native.id, 'Codex bootstrap has not established an owning execution; this request was not approved', -32600);
      return;
    }
    const params = object(native.params);
    const foreignThread = typeof params?.threadId === "string" && params.threadId !== this.snapshot.nativeSession.sessionId;
    const staleTurn = typeof params?.turnId === "string" && params.turnId !== this.activeTurnId;
    if (foreignThread || staleTurn) {
      // `cancel` means Abort in Codex, not merely deny this callback. A stale
      // callback must never abort a newer turn (or another native thread).
      this.observe("out-of-scope-control", native.params);
      this.rpc?.reject(native.id, "This decision does not target the active Codex execution", -32600);
      const conflicting = this.nativeControlIds.get(requestKey(native.id));
      if (conflicting) this.removeControl(conflicting, "native");
      return;
    }
    const duplicate = this.nativeControlIds.get(requestKey(native.id));
    if (duplicate) {
      if (JSON.stringify(this.controls.get(duplicate)?.native) !== JSON.stringify(native)) {
        this.observe("conflicting-control-replay", native.params);
        void this.rpc?.dispose();
      }
      return;
    }
    const turnId = typeof params?.turnId === "string" ? params.turnId : undefined;
    if (turnId && turnId === this.stoppedTurn) {
      this.rpc?.reject(native.id, 'This turn is stopping; no decision was made', -32600);
      return;
    }
    const matches = params?.threadId === this.snapshot.nativeSession.sessionId && turnId === this.activeTurnId && !!turnId;
    const item = turnId && typeof params?.itemId === "string" ? this.items.get(itemMessageId(turnId, params.itemId)) : undefined;
    const question = matches && this.profile.version === '0.166.0' ? codexQuestions(native) : undefined;
    if (question && turnId) {
      const id = randomUUID();
      const timeout = this.options.questionTimeoutMs ?? 600_000;
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) { this.rejectControl(native, true); return; }
      const request: InteractionRequestDto = { id, sessionId: this.sessionId, source: 'clarify', kind: 'question',
        title: 'Codex needs your input', questions: question.questions, payload: { harness: this.harnessId },
        timeout, expiresAt: new Date(Date.now() + timeout).toISOString() };
      const timer = setTimeout(() => this.cancelControl(id, 'expired'), timeout); timer.unref?.();
      this.controls.set(id, { native, turnId, question, request, timer });
      this.nativeControlIds.set(requestKey(native.id), id);
      this.emit({ type: 'interaction', request }); this.reconcile();
      return;
    }
    const approval = matches ? codexApproval(native, item?.native, this.profile?.version) : undefined;
    if (!matches || !approval) { this.rejectControl(native, matches); return; }
    const id = randomUUID();
    const timeout = this.options.interactionTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    const request: InteractionRequestDto = { id, sessionId: this.sessionId, source: "approval", kind: "approval", title: approval.title,
      body: approval.description, presentation: approval.presentation, payload: { harness: this.harnessId, ...(item && turnId ? { messageId: itemMessageId(turnId, String(item.native.id)) } : {}) },
      choices: approval.choices,
      timeout, expiresAt: new Date(Date.now() + timeout).toISOString() };
    const timer = setTimeout(() => this.cancelControl(id, "expired"), timeout); timer.unref?.();
    this.controls.set(id, { native, turnId, approval, request, timer });
    this.nativeControlIds.set(requestKey(native.id), id);
    this.emit({ type: "interaction", request }); this.reconcile();
  }

  private rejectControl(native: NativeRequest, activeMatch: boolean): void {
    this.observe(`required:${native.method}`, native.params);
    try {
      const params = object(native.params);
      const standaloneMcp = native.method === "mcpServer/elicitation/request" && params?.threadId === this.snapshot.nativeSession.sessionId && params?.turnId == null;
      const result = activeMatch || standaloneMcp ? unsupportedControlResponse(native) : undefined;
      if (result) this.rpc?.respond(native.id, result); else this.rpc?.reject(native.id);
      const turnId = this.activeTurnId;
      if (activeMatch && turnId) void this.rpc?.request("turn/interrupt", { threadId: this.nativeId(), turnId }).catch((error: unknown) => {
        // A native cancel may have already ended this exact turn. Never dispose a
        // newer execution because its predecessor's interrupt acknowledgement raced.
        if (this.activeTurnId !== turnId || (error instanceof CodexRpcError && error.code === -32600)) return;
        return this.rpc?.dispose();
      });
      else if (!result && !unsupportedControlResponse(native) && typeof params?.turnId !== "string") void this.rpc?.dispose();
    } catch { void this.rpc?.dispose(); }
    this.snapshot.error = "A required Codex decision could not be reviewed safely; it was not approved.";
    this.emit({ type: "error", sessionId: this.sessionId, error: this.snapshot.error }); this.emitState();
  }

  private cancelControl(id: string, reason: "expired" | "cancelled" | "disposed"): void {
    const pending = this.controls.get(id);
    if (!pending) return;
    try {
      if (!this.rpc?.closed) {
        if (pending.question) {
          this.rpc?.reject(pending.native.id, 'User input was cancelled; no answer supplied', -32600);
          const execution = this.snapshot.activeExecution;
          if (execution && pending.question.blocking && reason !== 'disposed' && this.stoppedTurn !== pending.turnId && this.activeTurnId === pending.turnId && this.turns.get(pending.turnId)?.status === 'inProgress') {
            this.removeControl(id, reason);
            void this.interrupt(execution.id).catch(() => {
              if (this.activeTurnId === pending.turnId) this.emit({ type: 'error', sessionId: this.sessionId, error: 'Could not confirm cancellation. Check this turn before continuing.' });
            });
            return;
          }
        } else if (pending.approval) this.rpc?.respond(pending.native.id, pending.approval.dismiss);
      }
    } catch { /* Process loss still clears UI state. */ }
    if (pending.approval?.dismiss.decision === "cancel") this.noteCancelledItem(pending);
    this.removeControl(id, reason);
  }
  private noteCancelledItem(pending: PendingControl): void {
    const itemId = object(pending.native.params)?.itemId;
    if (typeof itemId === "string") this.cancelledItems.add(itemMessageId(pending.turnId, itemId));
  }
  private removeControl(id: string, reason: "responded" | "expired" | "cancelled" | "native" | "disposed"): void {
    const pending = this.controls.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.controls.delete(id); this.nativeControlIds.delete(requestKey(pending.native.id));
    this.emit({ type: "interaction_resolved", sessionId: this.sessionId, id, reason }); this.reconcile();
  }

  private unavailable(error: string): void {
    this.clearBootstrap();
    if (this.snapshot.phase === "unavailable") return;
    const execution = this.snapshot.activeExecution;
    for (const message of this.transcript.values()) if (message.status === "streaming") {
      message.status = "error"; message.errorMessage = "The native Codex connection was lost before this item completed.";
      for (const part of message.parts) if (part.type === "toolCall" && part.status === "running") {
        part.status = "error";
        if (part.result) part.result.isError = true;
      }
      this.emit({ type: "message_replace", sessionId: this.sessionId, message, final: true });
    }
    this.snapshot.phase = "unavailable"; this.snapshot.activity = "idle";
    this.snapshot.isStreaming = false; this.snapshot.isRetrying = false; this.snapshot.isCompacting = false;
    this.outputItems.clear(); this.snapshot.outputStreaming = false;
    this.snapshot.error = diagnostic(error); delete this.snapshot.activeExecution; this.activeTurnId = undefined;
    if (this.snapshot.nativeSession.persistence === "ephemeral") this.snapshot.nativeSession.status = "unavailable";
    for (const id of [...this.controls.keys()]) this.removeControl(id, "disposed");
    this.emitState();
    if (execution) this.emit({ type: "execution_terminal", terminal: {
      sessionId: this.sessionId, executionId: execution.id,
      ...(execution.nativeExecutionId ? { nativeExecutionId: execution.nativeExecutionId } : {}),
      outcome: this.disposing ? "unknown" : "lost", observedAt: new Date().toISOString(),
    } });
    if (!this.disposing) this.emit({ type: "error", sessionId: this.sessionId, error: this.snapshot.error });
  }
  private observe(method: string, value?: unknown, bytes?: number): void {
    if (this.observations.length >= 32) return;
    const observation: JsonValue = { type: "harness_observation", harnessId: this.harnessId, sessionId: this.sessionId,
      method: /^[\w/.: -]{1,96}$/.test(method) ? diagnostic(method) : "[unrecognized method]",
      bytes: bytes ?? Buffer.byteLength(JSON.stringify(value ?? null)), payloadOmitted: true };
    this.observations.push(observation); this.emit({ type: "wire", value: observation });
  }
  private countMessages(): void {
    const messages = [...this.transcript.values()];
    this.snapshot.stats.userMessages = messages.filter((message) => message.role === "user").length;
    this.snapshot.stats.assistantMessages = messages.filter((message) => message.role === "assistant").length;
    this.snapshot.stats.toolResults = messages.reduce((count, message) => count + message.parts.filter((part) => part.type === "toolCall" && part.result).length, 0);
    this.snapshot.stats.totalMessages = messages.length;
  }
  private usage(usage: NativeObject | undefined): void {
    const total = object(usage?.total);
    if (!total) return;
    const number = (name: string): number | undefined => typeof total[name] === "number" && Number.isFinite(total[name]) && total[name] >= 0 ? total[name] : undefined;
    const input = number("inputTokens"), output = number("outputTokens"), cacheRead = number("cachedInputTokens"), reportedTotal = number("totalTokens");
    // Only this field has an explicit zero default in the pinned native schema.
    const cacheWrite = total.cacheWriteInputTokens === undefined ? 0 : number("cacheWriteInputTokens");
    if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined || reportedTotal === undefined) return;
    this.snapshot.stats.tokens = { input, output, cacheRead, cacheWrite, total: reportedTotal };
    const contextWindow = usage?.modelContextWindow;
    if (typeof contextWindow === "number" && contextWindow > 0 && this.snapshot.model) this.snapshot.model.contextWindow = contextWindow;
    // Native token usage is not measured context occupancy. Do not invent a context percentage.
    this.emitState();
  }
}

export function createCodexAdapter(inputOptions: CodexAdapterOptions = {}): SessionAdapter {
  const executable = findNativeExecutable(inputOptions.command ?? "codex", inputOptions.env ?? process.env);
  const options = { ...inputOptions, command: executable ?? inputOptions.command };
  const registrationId = options.registrationId ?? "codex";
  const available = executable !== undefined;
  return {
    webIdentity: "host",
    harness: { id: registrationId, name: "Codex", enabled: true, available, capabilities: { ...capabilities, harness: registrationId, approvalModes: true },
      ...(!available ? { unavailableReason: "Codex executable is not available on the server. Ask the server administrator to install the Codex CLI or set PI_WEB_CODEX_COMMAND to its executable, then restart this instance." } : {}) },
    async modelCatalog(cwd) {
      let rpc: CodexTransport;
      rpc = new CodexTransport({ ...options, cwd }, { notification: () => {}, request: request => rpc.reject(request.id), closed: () => {}, observation: () => {} });
      try {
        const profile = await initialize(rpc);
        let current: ModelDto | undefined;
        const models = await modelCatalog(rpc, registrationId, model => { current = model; });
        const thinkingLevels = profile.version === '0.166.0' ? current?.thinkingLevels ?? [] : [];
        return { cwd, ...(current ? { current } : {}), ...(profile.version === '0.166.0' ? { approvalMode: approvalMode({}) } : {}), models, thinkingLevel: thinkingLevels.length ? current?.defaultThinkingLevel ?? '' : '', thinkingLevels };
      }
      finally { await rpc.dispose(); }
    },
    create: (input) => new CodexHandle(input.cwd, input.sessionId ?? randomUUID(), { harnessId: registrationId, persistence: input.persistence ?? "persistent", status: input.persistence === "ephemeral" ? "live-only" : "unmaterialized" }, options).start(input),
    // Cached metadata is only a last observation. Probe every persistent native ID, including
    // one marked unmaterialized just before a host crash; never recreate or replay its prompt.
    open: (input) => input.nativeSession.harnessId !== registrationId
      ? Promise.reject(new Error("Cannot open another harness's native reference with Codex"))
      : new CodexHandle(input.cwd, input.sessionId, { ...input.nativeSession }, options).start(input),
    async list(cwd): Promise<AdapterSessionInfo[]> {
      let rpc: CodexTransport;
      rpc = new CodexTransport({ ...options, cwd }, { notification: () => {}, request: (request) => { rpc.reject(request.id); void rpc.dispose(); }, closed: () => {}, observation: () => {} });
      try {
        await initialize(rpc);
        const sessions: AdapterSessionInfo[] = [];
        const cursors = new Set<string>();
        let cursor: string | undefined;
        do {
          const response = object(await rpc.request("thread/list", { cwd, sourceKinds: ["appServer", "cli", "vscode", "exec"], modelProviders: [], limit: 100, ...(cursor ? { cursor } : {}) }));
          if (!Array.isArray(response?.data)) throw new CodexRpcError("Invalid Codex thread listing", "protocol");
          for (const entry of response.data) {
            const thread = object(entry);
            if (!thread || typeof thread.ephemeral !== "boolean") throw new CodexRpcError("Invalid Codex listed persistence", "protocol");
            if (thread.ephemeral) continue;
            const nativeId = requiredString(thread.id, "listed thread ID");
            const created = Number(thread.createdAt); const modified = Number(thread.updatedAt);
            if (!Number.isFinite(created) || !Number.isFinite(modified)) throw new CodexRpcError("Invalid Codex thread timestamps", "protocol");
            sessions.push({ nativeSession: { harnessId: registrationId, sessionId: nativeId, persistence: "persistent", status: "resumable" },
              cwd: typeof thread.cwd === "string" ? thread.cwd : cwd, ...(typeof thread.name === "string" ? { name: thread.name } : {}),
              ...(typeof thread.preview === "string" ? { firstMessage: thread.preview } : {}), created: new Date(created * 1_000).toISOString(), modified: new Date(modified * 1_000).toISOString() });
          }
          cursor = typeof response.nextCursor === "string" ? response.nextCursor : undefined;
          if (cursor && cursors.has(cursor)) throw new CodexRpcError("Codex repeated a history cursor", "protocol");
          if (cursor) cursors.add(cursor);
        } while (cursor);
        return sessions;
      } finally { await rpc.dispose(); }
    },
  };
}
