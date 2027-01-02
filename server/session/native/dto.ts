type HarnessEventDto = { type: string; [key: string]: unknown };

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface ModelDto {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevels?: string[];
  defaultThinkingLevel?: string;
  contextWindow?: number;
  maxTokens?: number;
}

export interface SessionStatsDto {
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
  totalMessages: number;
  /** Exact Pi transcript count; absent when the adapter cannot supply it. */
  conversationMessages?: number;
  /** Omitted until token usage is observed; zero is a known zero, not missing usage. */
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  /** Omitted when the harness does not expose monetary usage; zero is a known zero. */
  cost?: number;
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
}

/** Opaque registry key. Supported agents are defined once by host registration. */
export type HarnessId = string;

/** Native identity is not a web ID, execution ID, item ID, or storage path. */
export interface NativeSessionRefDto {
  harnessId: HarnessId;
  sessionId?: string;
  persistence: "persistent" | "ephemeral";
  /** Persistent sessions can be unmaterialized; ephemeral sessions never become resumable. */
  status: "unmaterialized" | "resumable" | "live-only" | "unavailable";
  /** Optional bounded adapter receipt for an exact, completed history. Not a transcript.
   * The host invalidates it durably before dispatching another turn. */
  replayWitness?: string;
}

export type SessionPhaseDto = "idle" | "starting" | "running" | "settling" | "error" | "unavailable";
export type SessionActivityDto = "idle" | "working" | "waiting-approval" | "waiting-input" | "retrying" | "compacting";

export interface ActiveExecutionDto {
  /** Host-owned stale-command guard, never presented as a native turn ID. */
  id: string;
  owner: "host";
  /** Only when exposed by the native harness (e.g. Codex turn.id, not Pi/Claude). */
  nativeExecutionId?: string;
  /** Reviewed Pi producer declares deferred child causality; host validates an open owner. */
  causalOwnerExecutionId?: string;
}

export interface RuntimeRevisionDto { scope: string; sequence: number }
export interface SessionRuntimeDto {
  sessionId: string;
  revision: RuntimeRevisionDto;
  phase: SessionPhaseDto;
  activity: SessionActivityDto;
  activeExecution?: ActiveExecutionDto;
  /** Latest host admission survives idle; never inferred from terminal arrival. */
  latestExecution?: ActiveExecutionDto & { ordinal: number };
  /** Independent execution or still-outstanding whole-session causal owner. */
  effectExecution?: ActiveExecutionDto & { ordinal: number };
  outputStreaming: boolean;
  pendingMessageCount: number;
  hostWorkPending: boolean;
  startedAt?: string;
  lastActivityAt?: string;
}
export interface ExecutionTerminalDto {
  sessionId: string;
  executionId: string;
  nativeExecutionId?: string;
  outcome: "succeeded" | "failed" | "interrupted" | "incomplete" | "lost" | "unknown";
  observedAt: string;
  /** Host stamps these on acceptance, ignoring producer-supplied provenance. */
  provenance?: { revision: RuntimeRevisionDto; admissionOrdinal: number; effectEligible: boolean };
}

/** Choices are policy settings for this native session, never grants for a pending request. */
export interface ApprovalModeDto {
  current?: string;
  pending?: string;
  choices: { id: string; label: string; description: string }[];
  timing: 'immediate' | 'next-turn';
  sandbox?: string;
  reviewer?: string;
}

export interface NativeSettingsDto {
  /** Observed native settings, not Pi model/default-setting overrides. */
  model?: string;
  modelProvider?: string;
  /** Observed native agent mode, not a permission grant or editable selector. */
  mode?: string;
  reasoningEffort?: string;
  permissionMode?: string;
  sandboxMode?: string;
}

export interface OperationSupportDto { status: "supported" | "deferred" | "unsupported"; reason?: string }
export interface HarnessCapabilitiesDto {
  lifecycle?: Partial<Record<'discovery' | 'coldOpen' | 'completeHistory', OperationSupportDto>>;
  operationSupport?: Partial<Record<"models" | "commands" | "selection" | "attachments" | "context" | "bash" | "compaction" | "edit" | "retry", OperationSupportDto>>;
  harness: string;
  queue: boolean;
  steering: boolean;
  followUp: boolean;
  thinkingLevel: boolean;
  tree: boolean;
  compaction: boolean;
  retry: boolean;
  bash: boolean;
  extensions: boolean;
  interactions: boolean;
  /** An explicit settings request can discover the harness's approval profiles. */
  approvalModes?: boolean;
  /** Execution phases, not inferred transcript events, are authoritative for activity. */
  executionPhases?: boolean;
  cwdChange?: boolean;
  historyRemoval?: "native" | "binding";
  /** Absent on legacy Pi snapshots; native adapters set these explicitly. */
  models?: boolean;
  context?: boolean;
  attachments?: boolean;
  historyFork?: boolean;
}

export interface HarnessDescriptorDto {
  /** Plain text label for the composer and bounded 24×24 path data, never markup. */
  promptName?: string;
  legacyDefaultRequest?: boolean;
  icon?: { path: string; filled?: boolean; weight?: number };
  id: HarnessId;
  name: string;
  enabled: boolean;
  available: boolean;
  unavailableReason?: string;
  capabilities: HarnessCapabilitiesDto;
}

export interface SessionSelectionDto {
  revision: number;
  pendingInput?: boolean;
  lockedAt?: string;
  lockReason?: string;
  replacedBy?: string;
  deletedAt?: string;
}
export interface SessionSelectionInputDto {
  sessionId: string;
  expectedSelectionRevision: number;
  harnessId: HarnessId;
  cwd: string;
  requestId: string;
}
export interface BaseSessionStateDto {
  modelMutation?: { status: "pending" | "uncertain"; reason: string } | null;
  selection?: SessionSelectionDto;
  cwd: string;
  /** Pi-only compatibility metadata. Never route native sessions through this field. */
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  sessionTitle: string;
  harnessId?: HarnessId;
  nativeSession?: NativeSessionRefDto;
  runtime?: SessionRuntimeDto;
  /** Bounded process-local factual history; hydration never earns effects. */
  executionTerminals?: ExecutionTerminalDto[];
  phase?: SessionPhaseDto;
  activity?: SessionActivityDto;
  activeExecution?: ActiveExecutionDto;
  /** Passive control evidence; never terminal proof or permission to replay. */
  executionControl?: { status: "unconfirmed"; operation: "interrupt"; executionId: string; nativeExecutionId?: string; observedAt: string; error: string };
  pendingInteractions?: InteractionRequestDto[];
  nativeSettings?: NativeSettingsDto;
  approvalMode?: ApprovalModeDto;
  error?: string;
  capabilities: HarnessCapabilitiesDto;
  /** Adapter-observed output stream, distinct from legacy SDK whole-run isStreaming. */
  outputStreaming?: boolean;
  isStreaming: boolean;
  isRetrying: boolean;
  isCompacting: boolean;
  queue?: { steering: string[]; followUp: string[] };
  model?: ModelDto;
  /** Session-local selection awaiting native turn acceptance; model remains observed. */
  pendingModel?: ModelDto | null;
  thinkingLevel?: string;
  thinkingLevels?: string[];
  stats: SessionStatsDto;
}

/** Complete adapter snapshot; optional base fields only support the legacy Pi transition. */
export interface SessionSnapshotDto extends BaseSessionStateDto {
  harnessId: HarnessId;
  nativeSession: NativeSessionRefDto;
  phase: SessionPhaseDto;
  activity: SessionActivityDto;
  pendingInteractions: InteractionRequestDto[];
}

/** Serializable, role-discriminated projection consumed by every transcript path. */
export type AttachmentDto = {
  type: "file";
  id: string;
  name: string;
  mediaType: string;
  bytes: number;
  path: string;
  contentUrl: string;
} | {
  type: "reference";
  id: string;
  label: string;
  title?: string;
  reference: {
    provider: "github";
    repository: string;
    resource: "issue" | "pull-request";
    number: number;
    url: string;
  };
} | {
  type: "quote-reply";
  id: string;
  label: string;
  quote: string;
  question: string;
  source: {
    messageId?: string;
    startOffset: number;
    endOffset: number;
  };
};

interface MessagePartBaseDto {
  id: string;
  nativeItemId?: string;
  nativeExecutionId?: string;
}

export interface TextPartDto extends MessagePartBaseDto { type: "text"; text: string; status?: "streaming" | "completed" }
export interface ThinkingPartDto extends MessagePartBaseDto { type: "thinking"; text: string; status?: "streaming" | "completed" }
export interface ImagePartDto extends MessagePartBaseDto {
  type: "image";
  mediaType: string;
  data?: string;
  url?: string;
  alt?: string;
}
export interface ToolCallPartDto extends MessagePartBaseDto {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  args: JsonValue;
  status: "pending" | "running" | "completed" | "error" | "cancelled";
  startedAt?: string;
  /** Explicit display policy; never an SDK/native execution event or permission. */
  presentation?: {
    /** An inline question is already shown in the adjacent native assistant text. */
    kind?: "edit-diff" | "unified-diff" | "bash-execution" | "inline-question";
    textLimit?: number;
    result?: { path: string; oldText: string | null; newText: string };
    heartbeat?: number;
    /** Omitted preserves generic eager argument visibility. */
    showArguments?: boolean;
  };
  result?: { parts: Array<TextPartDto | ImagePartDto>; isError: boolean; details?: JsonValue; entryId?: string; parentEntryId?: string };
}
export type MessagePartDto = TextPartDto | ThinkingPartDto | ImagePartDto | ToolCallPartDto;

/** Ordered parts are authoritative when present; raw is a Pi-only fidelity fallback. */
/** Host observation ordering only; not a native timestamp or persisted native revision. */
export type TranscriptHostRevision = { scope: string; sequence: number };

type MessageDtoBase = {
  hostRevision?: TranscriptHostRevision;
  /** Producer-declared error placement, never browser-side SDK retry inference. */
  presentation?: { error: "standalone" | "deferred"; disposition?: "intermediate" | "terminal"; groupId?: string };
  /** Host prompt correlation for optimistic display, never a persisted source-entry ID. */
  clientMessageId?: string;
  id?: string;
  parts?: MessagePartDto[];
  executionId?: string;
  nativeExecutionId?: string;
  nativeItemId?: string;
  status?: "streaming" | "completed" | "error" | "interrupted";
  /** One producer-owned neutral terminal indicator per interrupted turn. */
  stopped?: boolean;
  /** Recovered without an assistant terminal; distinct from a user Stop. */
  interrupted?: boolean;
  errorMessage?: string;
  stopReason?: string;
  details?: JsonValue;
  operationTargets?: { edit?: SessionOperationTargetDto };
  /** Adapter-observed historical input facts, not authorization to replay attachment bytes. Absent means unknown. */
  historicalInput?: { attachmentCount: number };
  entryId?: string;
  parentEntryId?: string;
  text?: string;
  timestamp?: string | number;
  attachments?: AttachmentDto[];
  raw?: JsonValue;
};

export type MessageDto = MessageDtoBase & (
  | { role: "user"; isError?: boolean }
  | { role: "assistant"; toolCalls?: Array<{ id?: string; toolName: string; args: JsonValue; startedAt?: string }>; isError: boolean }
  | { role: "system"; isError?: boolean }
  | { role: "toolResult"; toolCallId?: string; toolName?: string; toolArgs?: JsonValue; isError: boolean }
  | { role: "bashExecution"; command?: JsonValue; output?: JsonValue; exitCode?: JsonValue; cancelled: boolean; truncated: boolean; fullOutputPath?: JsonValue; excludeFromContext: boolean }
  | { role: "compactionSummary"; isError?: boolean }
  | { role: "branchSummary"; isError?: boolean }
  | { role: "unknown"; originalRole: string; isError?: boolean }
  | { role: "custom"; customType: string; details?: JsonValue; display: true }
);

/** New adapter transcript events require stable message and ordered-part identities. */
export type TranscriptMessageDto = MessageDto & { id: string; parts: MessagePartDto[] };

type TranscriptEventBaseDto = {
  hostRevision?: TranscriptHostRevision;
  sessionId: string;
  executionId?: string;
  nativeExecutionId?: string;
  nativeItemId?: string;
  clientMessageId?: string;
  sourceClientId?: string;
};

/** Events relay unchanged to the browser. No final item/message event implies session idle. */
export type TranscriptEventDto = TranscriptEventBaseDto & (
  | { type: "message_start"; message: TranscriptMessageDto }
  /** Upsert by part.id at index; use this for tool progress/results and non-text changes. */
  | { type: "message_part"; messageId: string; index: number; part: MessagePartDto }
  /** Append only to an existing text/thinking part, addressed by both stable keys. */
  | { type: "message_delta"; messageId: string; partId: string; delta: string }
  /** Authoritative replacement, not an append. final ends this message, not the execution. */
  | { type: "message_replace"; message: TranscriptMessageDto; final: boolean }
);

export interface TreeNodeDto {
  id: string;
  parentId: string | null;
  type: string;
  role: string;
  preview: string;
  timestamp: string;
  label?: string;
  labelTimestamp?: string;
  childCount: number;
  isOnActivePath: boolean;
  isCurrentLeaf: boolean;
  children: never[];
}

export interface ConversationTreeDto {
  ok: true;
  sessionId: string;
  leafId: string | null;
  activePathIds: string[];
  entryCount: number;
  branchPointCount: number;
  nodes: TreeNodeDto[];
}

export interface SlashCommandDto {
  availability?: "supported" | "deferred" | "unsupported";
  reason?: string;
  name: string;
  description?: string;
  source: "web" | "extension" | "prompt" | "skill";
  sourceInfo?: JsonValue;
}

export interface SessionInfoDto {
  id: string;
  /** Pi-only history path; omitted for native sessions. */
  path?: string;
  harnessId?: HarnessId;
  nativeSession?: NativeSessionRefDto;
  name?: string;
  firstMessage?: string;
  /** Omitted when native discovery does not expose a creation timestamp. */
  created?: string;
  modified: string;
  /** Exact for live sessions; omitted for cold sessions because deriving it requires a transcript parse. */
  messageCount?: number;
  cwd: string;
  isCurrent: false;
}

export type PromptProvenanceSourceKind = "system-prompt" | "context-file" | "skill" | "tool" | "append-prompt" | "pi-web" | "unknown";
export type PromptProvenanceConfidence = "exact" | "derived" | "unknown";

export interface PromptProvenanceSpanDto {
  /** UTF-16 code-unit offsets, matching JavaScript String#slice and browser selections. */
  start: number;
  end: number;
  source: { kind: PromptProvenanceSourceKind; label: string; path?: string };
  confidence: PromptProvenanceConfidence;
}

export interface PromptProvenanceDto {
  encoding: "utf-16";
  spans: PromptProvenanceSpanDto[];
  coverage: { exact: number; derived: number; unknown: number; total: number };
}

export interface SessionContextDto {
  sessionId: string;
  systemPrompt: string;
  provenance: PromptProvenanceDto;
  capturedAt: string;
  tools: {
    activeNames: string[];
    configured: Array<{ name: string; description?: string; sourceInfo?: JsonValue; callCount: number }>;
    callsByName: Record<string, number>;
  };
  resources: {
    skills: Array<{ name: string; description?: string; filePath?: string; disableModelInvocation?: boolean; sourceInfo?: JsonValue }>;
    extensions: Array<{ path: string; resolvedPath?: string; hidden?: boolean; sourceInfo?: JsonValue; contributions: { tools: number; commands: number; handlers: number; renderers: number; flags: number; shortcuts: number } }>;
    contextFiles: string[];
    systemPromptSource?: string;
    appendSystemPromptSources: string[];
    diagnostics: JsonValue[];
  };
}

export interface ModelsResultDto {
  pendingModel?: ModelDto | null;
  modelMutation?: BaseSessionStateDto["modelMutation"];
  cwd: string;
  /** Observed effective model, not the first/default catalog row. In a draft, when
   * known, provider/id/name must match the first accepted turn without selection
   * under the same configuration. Omit unresolved models; automatic routing is
   * not evidence of a concrete underlying model. */
  current?: ModelDto;
  thinkingLevel: string;
  thinkingLevels: string[];
  models: ModelDto[];
}

export interface InteractionChoiceDto {
  id: string;
  label: string;
  /** Display semantics only. The adapter maps the opaque ID to an exact native response. */
  meaning: "accept" | "decline" | "cancel" | "submit";
  scope?: string;
  description?: string;
  persistence?: "request" | "turn" | "session" | "durable";
  confirmation?: { title: string; body: string; confirmLabel: string };
}

export interface InteractionPresentationDto {
  operation: "command" | "terminal-input" | "file-change" | "network" | "permissions" | "question";
  summary?: string;
  command?: string;
  cwd?: string;
  resources?: Array<{ label: string; kind?: "file" | "host"; detail?: string }>;
  sections?: Array<{ label: string; format: "text" | "diff" | "json"; text: string }>;
}

export interface InteractionQuestionDto {
  id: string;
  label: string;
  description?: string;
  options?: Array<{ id: string; label: string; description?: string }>;
  multiple?: boolean;
  required?: boolean;
  allowFreeText?: boolean;
  minSelections?: number;
  maxSelections?: number;
  minLength?: number;
  maxLength?: number;
  multiline?: boolean;
  placeholder?: string;
  initialValue?: string;
}

/** One week for a human decision, not a grant or a timeout for other dialogs. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1_000;

export interface InteractionRequestDto {
  id: string;
  source: "extension" | "approval" | "clarify" | "sudo" | "secret";
  kind: string;
  payload: { [key: string]: JsonValue };
  sessionId: string;
  sessionFile?: string;
  timeout: number;
  title?: string;
  body?: string;
  presentation?: InteractionPresentationDto;
  choices?: InteractionChoiceDto[];
  questions?: InteractionQuestionDto[];
  expiresAt?: string;
}

export interface InteractionResponseDto {
  id: string;
  /** Required by native adapters; optional only for legacy Pi extension responses. */
  sessionId?: string;
  choiceID?: string;
  confirmation?: { choiceID: string };
  /** Question ID → opaque selected option ID(s), or plain text for a text field. */
  answers?: Record<string, string | string[]>;
  /** Typed alternatives are distinct from choice IDs, even for numeric text. */
  textAnswers?: Record<string, string>;
  cancelled?: boolean;
  [key: string]: JsonValue | undefined;
}

/** Adapter-issued opaque target, scoped to the web session; not a universal history entry ID. */
export interface SessionOperationTargetDto { sessionId: string; reference: string }
/** Preparation only: submitting the returned draft is a separate guarded prompt. */
export interface EditInputDto { target: SessionOperationTargetDto; variant: "prepare-historical-context" | "branch-and-prompt" | "replace-and-prompt" }
/** Continue is unguarded native continuation, never regeneration or guarded retry. */
export interface RetryInputDto { target?: SessionOperationTargetDto; variant: "continue" | "guarded-continue" | "regenerate" }
export type ContextMutationResultDto =
  | { status: "prepared"; destinationSessionId: string; destinationContext: string; contextGuard: string; draft: string; attachments: { disposition: "reselect"; omitted: number; reason: string } }
  | { status: "accepted"; destinationSessionId: string; executionId?: string }
  | { status: "deferred" | "unsupported" | "rejected" | "uncertain"; reason: string; destinationSessionId?: string; destinationContext?: string; draft?: string };
export type OperationAvailabilityDto = {
  support: { status: "supported" | "deferred"; variants: string[]; reason?: string };
  readiness: { status: "ready" | "not-ready" | "unknown"; reason?: string };
  eligibility: { status: "allowed" | "blocked"; reason?: string };
}

export interface PromptInputDto {
  /** Integration-issued precondition, not actor authority or HTTP dedup identity. */
  contextGuard?: string;
  message: string;
  mode: string;
  /** Required for native steering when supported; the browser targets the observed host guard. */
  expectedExecutionId?: string;
  attachments: AttachmentDto[];
  clientMessageId?: string;
  sourceClientId?: string;
}

export interface PromptReceiptDto {
  sessionId: string;
  executionId: string;
  /** A receipt records dispatch; only a native acknowledgement can say accepted. */
  acknowledgement: "pending" | "accepted" | "not-exposed";
  nativeExecutionId?: string;
}

export interface InterruptReceiptDto {
  sessionId: string;
  executionId: string;
  nativeExecutionId?: string;
  /** Command acknowledgement is not settlement or idle. */
  acknowledged: boolean;
  stillQueued?: boolean;
}

export interface DeleteSessionResultDto {
  id: string;
  disposition: "trashed" | "deleted" | "forgotten";
}

export type SessionServiceEvent =
  | { type: "runtime_observed"; state: BaseSessionStateDto }
  | { type: "runtime_changed"; runtime: SessionRuntimeDto }
  | { type: "execution_terminal"; terminal: ExecutionTerminalDto }
  | TranscriptEventDto
  | { type: "interaction_resolved"; sessionId: string; id: string; reason: "responded" | "expired" | "cancelled" | "native" | "disposed" }
  /** Legacy Pi events are retained for Pi-only presentation and extension fidelity. */
  | { type: "agent"; sessionId: string; sessionFile: string; event: HarnessEventDto; clientMessageId?: string; sourceClientId?: string }
  | { type: "interaction"; request: InteractionRequestDto }
  | { type: "settlement_dependencies"; sessionId: string; childIds: string[] }
  | { type: "entry"; sessionId: string; sessionFile: string; entryId: string; parentId?: string; entryKind: string }
  | { type: "state"; state: BaseSessionStateDto; includeThinkingLevels?: boolean }
  | { type: "committed"; sessionId: string; sessionFile: string; message: MessageDto }
  | { type: "stats"; sessionId: string; sessionFile: string; stats: SessionStatsDto }
  | { type: "models"; sessionId: string; models: ModelDto[] }
  | { type: "error"; sessionId?: string; sessionFile?: string; error: string; clientMessageId?: string }
  | { type: "shutdown"; sessionId: string; sessionFile?: string; sessionKey: string }
  | { type: "runtime"; sessionId: string; sessionFile: string; activitySessionFile?: string; action: "ensure" | "clear" | "changed" | "completed"; aborted?: boolean }
  | { type: "wire"; value: JsonValue };

export type NavigationResult = {
  state: BaseSessionStateDto;
  [key: string]: unknown;
};

export function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
