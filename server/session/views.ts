import type { HarnessCapabilitiesDto as DriverCapabilities, JsonValue, ModelDto, SessionOperationTargetDto } from './native/dto.js';
export type { JsonPrimitive, JsonValue, ModelDto } from './native/dto.js';

export type ToolDiffDto = { format: 'unified' } | { format: 'edit'; change: { path: string; oldText: string | null; newText: string } };

export interface SessionStatsDto {
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
  totalMessages: number;
  /** Exact count of transcript messages, excluding branch metadata entries. */
  conversationMessages: number;
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost?: number;
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
}

/** Host affordances augment the capabilities reported by the driver. */
export interface HarnessCapabilitiesDto extends DriverCapabilities {
  modelPreparation?: boolean;
  modelScopedThinking?: boolean;
  interactionChoices?: boolean;
}

export interface BaseSessionStateDto {
  approvalMode?: (import('./native/dto.js').ApprovalModeDto & { revision: string }) | null;
  isCreationDraft?: boolean;
  modelSelectionInvalid?: boolean;
  creationLocked?: boolean;
  creationSubmission?: { id: string; status: 'pending' | 'accepted' };
  creationRevision?: number;
  harnessId?: string;
  activeExecution?: { id: string };
  error?: string;
  cwd: string;
  sessionFile: string;
  sessionId: string;
  sessionName?: string;
  sessionTitle: string;
  capabilities: HarnessCapabilitiesDto;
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

/** The owner determines the effect. Older managed targets without a hint replace. */
export type EditTarget = SessionOperationTargetDto & { effect?: 'branch' | 'replace' };

type MessageDtoBase = {
  /** Host-scoped action bound to the observed conversation. */
  editTarget?: EditTarget;
  entryId?: string;
  parentEntryId?: string;
  text?: string;
  timestamp?: string;
  attachments?: AttachmentDto[];
  /** Harness-neutral ordered display content; raw remains Pi's SDK fidelity fallback. */
  content?: JsonValue;
  /** Live, uncommitted snapshot; continue streaming into its ordered parts. */
  provisional?: boolean;
  /** An observed diagnostic, not a serialized transport/message envelope. */
  errorMessage?: string;
  details?: JsonValue;
  raw?: JsonValue;
};

export type MessageDto = MessageDtoBase & (
  | { role: "user"; isError?: boolean }
  | { role: "assistant"; stopped?: boolean; interrupted?: boolean; toolCalls?: Array<{ id?: string; toolName: string; args: JsonValue; startedAt?: string }>; isError: boolean }
  | { role: "system"; isError?: boolean }
  | { role: "toolResult"; toolCallId?: string; toolName?: string; toolArgs?: JsonValue; toolDiff?: ToolDiffDto; isError: boolean }
  | { role: "bashExecution"; command?: JsonValue; output?: JsonValue; exitCode?: JsonValue; cancelled: boolean; truncated: boolean; fullOutputPath?: JsonValue; excludeFromContext: boolean }
  | { role: "compactionSummary"; isError?: boolean }
  | { role: "branchSummary"; isError?: boolean }
  | { role: "unknown"; originalRole: string; isError?: boolean }
  | { role: "custom"; customType: string; details?: JsonValue; display: true }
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
  name: string;
  description?: string;
  source: "web" | "extension" | "prompt" | "skill";
  sourceInfo?: JsonValue;
}

export interface SessionInfoDto {
  harnessId?: string;
  id: string;
  path: string;
  name?: string;
  firstMessage?: string;
  /** What to show for the session; clients do not derive a title. */
  title: string;
  created: string;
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
  cwd: string;
  current?: ModelDto;
  thinkingLevel: string;
  thinkingLevels: string[];
  models: ModelDto[];
}

export interface InteractionChoiceDto { id: string; label: string; persistence?: string; confirmation?: { title: string; body: string; confirmLabel: string } }
export interface InteractionPresentationDto { summary?: string; command?: string; sections?: Array<{ label: string; text: string }> }
export interface InteractionRequestDto {
  title?: string;
  body?: string;
  choices?: InteractionChoiceDto[];
  presentation?: InteractionPresentationDto;
  id: string;
  source: "extension" | "approval" | "clarify" | "sudo" | "secret";
  kind: string;
  payload: { [key: string]: JsonValue };
  sessionId: string;
  sessionFile: string;
  timeout: number;
}

export interface InteractionResponseDto {
  id: string;
  cancelled?: boolean;
  [key: string]: JsonValue | undefined;
}

export interface DeleteSessionResultDto {
  id: string;
  disposition: "trashed" | "deleted";
}

export type NavigationResult = {
  state: BaseSessionStateDto;
  [key: string]: unknown;
};

export interface SessionPromptInput {
  editTarget?: EditTarget;
  /** A queued native follow-up may only target the turn observed by the sender. */
  expectedExecutionId?: string;
  creationRevision?: number;
  message: string;
  mode: string;
  attachments: AttachmentDto[];
  clientMessageId?: string;
  sourceClientId?: string;
  waitFor?: "admission";
  /** Set by a browser that submits an extension command: record the command line as a notice. */
  commandEcho?: true;
}

export function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
