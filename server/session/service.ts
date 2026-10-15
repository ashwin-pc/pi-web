import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  formatSkillsForPrompt,
  getAgentDir,
  type AgentSessionEvent,
  type ModelRuntime,
  type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { defaultPromptForAttachments, serializeAttachmentMarkup } from "../shared/attachments.js";
import { isSessionReferenceId, type SessionReference } from "../shared/sessionReference.js";
import { assertDirectory } from "../shared/fsList.js";
import type { PiWebSession, PiWebSessionInfo } from "../types.js";
import { createWebUiBridge } from "../extensions/webUi.js";
import { resolveWebHomePath } from "../shared/webHome.js";
import { EphemeralCaptureStore } from "../extensions/captureStore.js";
import type { ResilientResourceLoader } from "../extensions/resilientLoader.js";
import { mapPiEvent } from "./piEventMap.js";
import { PiSessionHandle } from "./piHandle.js";
import { CompletionDeferredError, CompletionOutbox, CompletionOutboxError, validateCompletionInput, type CompletionInput } from "./completionOutbox.js";
import { resolveRawTranscriptImage } from "./transcriptImages.js";
import { createSettingsStore } from "../settings.js";
import type {
  BaseSessionStateDto,
  DeleteSessionResultDto,
  JsonValue,
  InteractionRequestDto,
  InteractionResponseDto,
  MessageDto,
  NavigationResult,
  AttachmentDto,
  SessionInfoDto,
  SessionContextDto,
  PromptProvenanceDto,
  PromptProvenanceSourceKind,
  SessionService,
  SessionPromptInput,
  SessionServiceEvent,
  SlashCommandDto,
} from "./dto.js";
import { PiSessionFactory, piSessionDirectory, type LocalSessionFactory, type LocalSessionInfo } from "./piFactory.js";
export type { LocalSessionFactory, LocalSessionFactoryInput } from "./piFactory.js";
import { sessionsReadTail, truncateSessionText, type SessionReadResult, type SessionReadText } from "./referenceTools.js";
import {
  conversationTreeForSession,
  getSessionSlashCommands,
  isAssistantAbortedMessage,
  isAssistantFailureMessage,
  isIncompleteToolResultMessage,
  projectCommittedMessage,
  entryMessage,
  simplifyMessage,
  sessionDisplayName,
  textFromContent,
  toolCallName,
  sessionStats,
  simplifyModel,
} from "./projection.js";

function isMissingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export class SessionServiceError extends Error {
  constructor(message: string, readonly status = 400, readonly recoveryRequired = false) { super(message); }
}

export interface SessionDefaults {
  model?: { provider: string; id: string };
  thinkingLevel?: string;
}

/** Only box-external configuration is injected; lifecycle and operations live here. */
export interface LocalSessionConfiguration {
  defaultsFor(cwd: string): Promise<SessionDefaults>;
  finalizeCreatedSession(sessionId: string): Promise<unknown>;
}

export interface LocalSessionServiceDependencies {
  invalidateArtifactPreview?(sessionId: string, key?: string): void;
  extensionHttp?: Pick<import("../auth/extensionHttp.js").ExtensionHttpRegistry, "createClient" | "revokeOwner">;
  modelRuntime: ModelRuntime;
  sessionFactory?: LocalSessionFactory;
  additionalExtensionPaths(cwd: string, projectTrusted?: boolean): string[];
  sessionConfig: LocalSessionConfiguration;
  globalCwd(): string;
  clientCount(): number;
}

type WorkLeaseKind = "general" | "retry";

type WorkLeaseToken = { sessionKey: string; key: symbol };

type WorkLease = {
  id: number;
  label: string;
  kind: WorkLeaseKind;
  acquiredAt: number;
  watchdogTimer?: ReturnType<typeof setTimeout>;
  settled?: Promise<void>;
  canceled?: boolean;
  /** True only after SDK preflight accepted this prompt in the current epoch. */
  promptAdmitted?: boolean;
};

type LiveSessionEntry = {
  session: PiWebSession;
  handle: PiSessionHandle;
  viewerClientIds: Set<string>;
  workLeases: Map<symbol, WorkLease>;
  /** Safety ownership survives Stop releasing the visible UI/work leases. */
  operations: Map<symbol, WorkLease>;
  abortEpoch: number;
  recoveryRequired?: boolean;
  disposeTimer?: ReturnType<typeof setTimeout>;
  disposing?: boolean;
  disposal?: Promise<void>;
};

type ViewerLease = {
  sessionKey: string;
  lastAcceptedSeq?: number;
  sockets: Set<symbol>;
  releaseTimer?: ReturnType<typeof setTimeout>;
};

type RetrySessionTarget =
  | { kind: "failure"; messages: any[]; index: number; message: any }
  | { kind: "aborted"; messages: any[]; index: number; message: any }
  | { kind: "toolResult"; messages: any[]; index: number; message: any };

type PendingPromptCorrelation = {
  clientMessageId: string;
  sourceClientId: string;
  createdAt: number;
};

const webSlashCommands: SlashCommandDto[] = [
  { name: "help", description: "Show slash command help", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "commands", description: "List available web, extension, prompt, and skill commands", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "reload", description: "Reload pi resources, extensions, skills, prompts, and models", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "model", description: "List models or switch with /model <provider/model-id>", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "models", description: "List available models", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "thinking", description: "Show or set reasoning level", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "new", description: "Start a new session", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "clear", description: "Release this session to history and start fresh in the same tab", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "compact", description: "Compact conversation context; optional instructions after the command", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "abort", description: "Stop the current response", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "stop", description: "Stop the current response", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
  { name: "logout", description: "Clear the web UI token in this browser", source: "web", sourceInfo: { path: "<pi-web>", source: "pi-web", scope: "temporary", origin: "top-level" } },
];

function envMs(name: string, fallback: number) {
  const raw = Number(process.env[name] || fallback);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

function sessionPathKey(value: Pick<PiWebSession, "sessionFile" | "sessionId">) {
  return String(value.sessionFile || value.sessionId || "");
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const MODEL_REFRESH_TIMEOUT_MS = 10_000;
// Sessions share a runtime; opening several pickers must not multiply catalog requests.
const modelRefreshes = new WeakMap<ModelRuntime, { pending?: Promise<boolean> }>();

const MAX_SESSION_READ_ENTRY_TEXT = 6_000;
const MAX_SESSION_READ_TEXT = 12_000;

function shortValue(value: unknown, limit = 60): string {
  if (typeof value === "string") return truncateSessionText(value, limit).text;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (!value || typeof value !== "object") return "";
  const keys: string[] = [];
  for (const key in value as Record<string, unknown>) {
    if (Object.prototype.hasOwnProperty.call(value, key)) keys.push(truncateSessionText(key, 30).text);
    if (keys.length === 3) break;
  }
  return `{${keys.join(", ")}${keys.length === 3 ? ", …" : ""}}`;
}

function shortToolArgs(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const key in value as Record<string, unknown>) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const part = `${truncateSessionText(key, 30).text}: ${shortValue((value as Record<string, unknown>)[key])}`;
    if (parts.length && `${parts.join(", ")}, ${part}`.length > 140) break;
    parts.push(part);
    if (parts.length === 4) break;
  }
  return truncateSessionText(parts.join(", "), 160).text;
}

function textForTail(value: string, limit: number, compact: boolean) {
  return compact ? truncateSessionText(value, limit) : { text: value, truncated: false };
}

function textReference(entry: unknown, compact: boolean): SessionReadText | undefined {
  const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : undefined;
  if (!record || record.type !== "message" || !isSessionReferenceId(record.id) || !record.message || typeof record.message !== "object") return undefined;
  const message = record.message as Record<string, unknown>;
  const role = typeof message.role === "string" ? message.role : "unknown";
  const text = textForTail(textFromContent(message.content), role === "assistant" ? 700 : role === "toolResult" ? 200 : 400, compact);
  if (role === "assistant") {
    const lines = text.text ? [`[assistant] ${text.text}`] : [];
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (!part || typeof part !== "object") continue;
      const call = part as Record<string, unknown>;
      if (call.type === "toolCall") lines.push(`  → ${toolCallName(call)}(${shortToolArgs(call.arguments)})`);
    }
    return { entryId: record.id, text: lines.join("\n") || "[assistant]", truncated: text.truncated };
  }
  if (role === "toolResult") {
    const name = typeof message.toolName === "string" ? message.toolName : "tool";
    return { entryId: record.id, text: `  ${message.isError ? "✗" : "✓"} ${name}${text.text ? `: ${text.text}` : ""}`, truncated: text.truncated };
  }
  if (role === "bashExecution") {
    const command = typeof message.command === "string" ? textForTail(message.command, 160, compact) : { text: shortValue(message.command, 160), truncated: false };
    const output = typeof message.output === "string" ? textForTail(message.output, 200, compact) : { text: shortValue(message.output, 200), truncated: false };
    return { entryId: record.id, text: [`  $ ${command.text}`, ...(output.text ? [`    ${output.text}`] : [])].join("\n"), truncated: command.truncated || output.truncated };
  }
  return { entryId: record.id, text: `[${role}]${text.text ? ` ${text.text}` : ""}`, truncated: text.truncated };
}

function boundReferenceText(entries: SessionReadText[], tail: number) {
  const tailEntries = entries.slice(-sessionsReadTail(tail));
  let remaining = MAX_SESSION_READ_TEXT;
  let truncated = entries.length > tailEntries.length;
  const selected: SessionReadText[] = [];
  for (const entry of tailEntries.reverse()) {
    if (remaining <= 0) { truncated = true; break; }
    const bounded = truncateSessionText(entry.text, Math.min(MAX_SESSION_READ_ENTRY_TEXT, remaining));
    selected.push({ ...entry, text: bounded.text });
    remaining -= bounded.text.length;
    truncated ||= Boolean(entry.truncated) || bounded.truncated;
  }
  return { entries: selected.reverse(), truncated };
}

function interactionRequestFromWire(value: Record<string, unknown>): InteractionRequestDto | undefined {
  if (value.type !== "interaction_request" || typeof value.id !== "string" || typeof value.source !== "string" || typeof value.kind !== "string" || typeof value.sessionId !== "string" || typeof value.sessionFile !== "string") return undefined;
  if (!["extension", "approval", "clarify", "sudo", "secret"].includes(value.source) || !value.payload || typeof value.payload !== "object" || Array.isArray(value.payload)) return undefined;
  return {
    id: value.id,
    source: value.source as InteractionRequestDto["source"],
    kind: value.kind,
    payload: jsonSafe(value.payload) as InteractionRequestDto["payload"],
    sessionId: value.sessionId,
    sessionFile: value.sessionFile,
    timeout: Number(value.timeout) || 120_000,
  };
}

function hasUserMessages(value: PiWebSession) {
  return value.messages.some((message: any) => message?.role === "user");
}

type ProvenanceCandidate = {
  text: string;
  source: { kind: PromptProvenanceSourceKind; label: string; path?: string };
  confidence?: "exact" | "derived";
};

/** Project only text we can observe; everything else stays explicitly unknown. */
function projectPromptProvenance(prompt: string, candidates: ProvenanceCandidate[]): PromptProvenanceDto {
  if (prompt.length === 0) return { encoding: "utf-16", spans: [], coverage: { exact: 0, derived: 0, unknown: 0, total: 0 } };
  const matches: Array<{ start: number; end: number; candidate: ProvenanceCandidate }> = [];
  for (const candidate of candidates.filter(({ text }) => text.length > 0).sort((a, b) => b.text.length - a.text.length)) {
    let from = 0;
    while (from <= prompt.length - candidate.text.length) {
      const start = prompt.indexOf(candidate.text, from);
      if (start < 0) break;
      const end = start + candidate.text.length;
      if (!matches.some((match) => start < match.end && end > match.start)) matches.push({ start, end, candidate });
      from = start + Math.max(1, candidate.text.length);
    }
  }
  matches.sort((a, b) => a.start - b.start);
  const spans: PromptProvenanceDto["spans"] = [];
  let cursor = 0;
  for (const match of matches) {
    if (cursor < match.start) spans.push({ start: cursor, end: match.start, source: { kind: "unknown", label: "Unattributed prompt text" }, confidence: "unknown" });
    spans.push({ start: match.start, end: match.end, source: match.candidate.source, confidence: match.candidate.confidence || "exact" });
    cursor = match.end;
  }
  if (cursor < prompt.length) spans.push({ start: cursor, end: prompt.length, source: { kind: "unknown", label: "Unattributed prompt text" }, confidence: "unknown" });
  const coverage = { exact: 0, derived: 0, unknown: 0, total: prompt.length };
  for (const span of spans) coverage[span.confidence] += span.end - span.start;
  return { encoding: "utf-16", spans, coverage };
}

export class LocalSessionService implements SessionService {
  private readonly listeners = new Set<(event: SessionServiceEvent) => void>();
  private readonly liveSessions = new Map<string, LiveSessionEntry>();
  private readonly piHandles = new WeakMap<PiWebSession, PiSessionHandle>();
  private readonly liveById = new Map<string, PiWebSession>();
  /** Names learned from fully loaded sessions remain authoritative after their live session is disposed. */
  private readonly sessionNamesByPath = new Map<string, string | undefined>();
  private readonly sessionLocations = new Map<string, { path: string; cwd: string }>();
  private readonly openingById = new Map<string, Promise<PiWebSession | undefined>>();
  private readonly sessionListRequests = new Map<string, Promise<SessionInfoDto[]>>();
  private readonly viewerLeases = new Map<string, ViewerLease>();
  private readonly viewerConnections = new Map<symbol, string>();
  private readonly productionFactory: PiSessionFactory;
  private readonly blockedModelIds = new Set<string>();
  private readonly pendingPromptCorrelations = new Map<string, PendingPromptCorrelation[]>();
  private readonly knownSessionCwds = new Set<string>();
  private readonly protectedSessionIds = new Set<string>();
  private nextWorkLeaseId = 1;
  readonly settingsStore = createSettingsStore(resolveWebHomePath("pi-web-settings.json", join(getAgentDir(), "pi-web-settings.json"), process.env.PI_WEB_SETTINGS_FILE));
  private readonly noSession = process.env.PI_WEB_NO_SESSION === "1";
  private readonly idleGraceMs = envMs("PI_WEB_SESSION_IDLE_GRACE_MS", 24 * 60 * 60 * 1000);
  private readonly viewerGraceMs = envMs("PI_WEB_VIEWER_LEASE_GRACE_MS", Math.min(30_000, this.idleGraceMs));
  private readonly workLeaseWatchdogMs = envMs("PI_WEB_WORK_LEASE_WATCHDOG_MS", 3 * 60 * 1000);
  private readonly operationSettleTimeoutMs = Math.max(1, envMs("PI_WEB_OPERATION_SETTLE_TIMEOUT_MS", 10_000));
  private readonly captureStore = new EphemeralCaptureStore();
  private readonly completionOutbox = new CompletionOutbox(
    (value, message) => {
      const entry = this.liveSessions.get(sessionPathKey(value));
      if (entry?.session !== value || entry.disposing || entry.disposal || this.requiresRecovery(entry) || Array.from(entry.operations.values()).some(lease => lease.label === "navigate" || lease.canceled)) throw new CompletionDeferredError("Runtime unavailable or navigating");
      return this.withWorkLease(value, "completion", "general", () => {
        if (!value.sendCustomMessage) throw new SessionServiceError("Custom message delivery is unavailable", 503);
        return value.sendCustomMessage(message, { triggerTurn: true, deliverAs: "steer" });
      });
    },
    (value, error) => this.emitError(value, error),
  );
  private readonly webUiBridge;

  constructor(private readonly deps: LocalSessionServiceDependencies) {
    this.knownSessionCwds.add(resolve(deps.globalCwd()));
    this.productionFactory = new PiSessionFactory({
      noSession: this.noSession,
      modelRuntime: deps.modelRuntime,
      additionalExtensionPaths: (cwd, projectTrusted) => deps.additionalExtensionPaths(cwd, projectTrusted),
      sessionCwd: (manager) => this.sessionCwd({ sessionManager: manager }),
      rememberCwd: (cwd) => this.knownSessionCwds.add(resolve(cwd)),
      readSession: (reference, tail) => this.readSession(reference, tail),
    });
    this.webUiBridge = createWebUiBridge({
      extensionHttp: deps.extensionHttp,
      invalidateArtifactPreview: deps.invalidateArtifactPreview,
      captureStore: this.captureStore,
      emit: (input) => {
        const value = input as Record<string, unknown>;
        const request = interactionRequestFromWire(value);
        if (request) {
          this.emit({ type: "interaction", request });
        } else if (value.type === "settlement_dependencies" && typeof value.sessionId === "string" && Array.isArray(value.childIds)) {
          this.emit({
            type: "settlement_dependencies",
            sessionId: value.sessionId,
            childIds: value.childIds.filter((id): id is string => typeof id === "string"),
          });
        } else {
          this.emit({ type: "wire", value: value as JsonValue });
        }
      },
      clientCount: deps.clientCount,
      withWorkLease: (session, label, operation) => this.withWorkLease(session, label, "general", operation),
      createNewSession: (cwd, previousSessionFile) => this.createNewLiveSession(cwd, previousSessionFile),
      sessionCwd: (session) => this.sessionCwd(session),
      state: (session) => this.projectState(session) as unknown as Record<string, unknown>,
      settingsStore: this.settingsStore,
      modelOptions: () => this.modelOptionTokens(),
    });
  }

  subscribe(listener: (event: SessionServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The runner boundary intentionally normalizes values through JSON and
   * isolates listeners so one serving adapter cannot block the others.
   */
  private emit(event: SessionServiceEvent) {
    const serializableEvent = jsonSafe(event);
    for (const listener of this.listeners) {
      try { listener(serializableEvent); }
      catch (error) { console.warn("Session service event listener failed:", error); }
    }
  }

  async initialize(path?: string): Promise<PiWebSession> {
    const created = await this.makeAgentSession(path);
    if (created.modelFallbackMessage) console.warn(created.modelFallbackMessage);
    const value = this.registerLiveSession(created.session);
    this.setCurrentSession(value);
    return value;
  }

  setCurrentSession(value: PiWebSession) {
    this.protectedSessionIds.clear();
    this.protectedSessionIds.add(value.sessionId);
    this.registerLiveSession(value);
  }

  async resetWith(value: PiWebSession) {
    await this.disposeAll("reset");
    this.setCurrentSession(value);
  }

  async disposeAll(reason: "reset" | "idle" = "reset") {
    await Promise.all(Array.from(this.liveSessions.keys()).map((key) => this.disposeLiveSession(key, reason, true)));
    await this.captureStore.dispose();
  }

  sessionForPath(path: string) { return this.liveSessions.get(path)?.session; }
  hasActiveWorkForPath(path: string) { return (this.liveSessions.get(path)?.workLeases.size || 0) > 0; }
  hasActiveRetryForPath(path: string) { return Array.from(this.liveSessions.get(path)?.workLeases.values() || []).some((lease) => lease.kind === "retry"); }
  sessionForId(id: string) { return this.liveById.get(id); }
  cwdForSession(value: PiWebSession) { return this.sessionCwd(value); }
  async cwdForSessionId(id: string) {
    const live = this.liveById.get(id);
    if (live) return this.sessionCwd(live);
    const info = await this.findSessionLocationById(id);
    if (!info) throw new SessionServiceError("Session not found", 404);
    return info.cwd || this.deps.globalCwd();
  }
  knownCwds() { return new Set([resolve(this.deps.globalCwd()), ...this.knownSessionCwds]); }
  webUiEntries(value: PiWebSession) { return this.webUiBridge.entries(value); }
  settingsSchemas() { return this.webUiBridge.settingsSchemas(); }
  settingsSchemaEntry(id: string) { return this.webUiBridge.settingsSchemaEntry(id); }
  notifySettingsChanged(id: string, values: Record<string, unknown>) { return this.webUiBridge.notifySettingsChanged(id, values); }
  modelOptionTokens() {
    return new Set(this.deps.modelRuntime.getAvailableSnapshot().flatMap((model) =>
      model?.provider && model?.id ? [`${model.provider}:${model.id}`] : [],
    ));
  }
  private runtimeFor(value: PiWebSession): PiSessionHandle {
    // Binding can request state before live-session admission. Reuse that same
    // owned handle when the host subsequently admits the session.
    let handle = this.piHandles.get(value);
    if (!handle) {
      handle = new PiSessionHandle(value);
      this.piHandles.set(value, handle);
    }
    return handle;
  }

  projectState(value: PiWebSession): BaseSessionStateDto {
    return jsonSafe(this.runtimeFor(value).state(this.sessionCwd(value)));
  }

  private currentSession() {
    for (const id of this.protectedSessionIds) {
      const value = this.liveById.get(id);
      if (value) return value;
    }
    return undefined;
  }

  async find(sessionId: string): Promise<PiWebSession | undefined> {
    if (!sessionId) return undefined;
    return this.getOrCreateLiveSessionById(sessionId);
  }

  async require(sessionId?: string): Promise<PiWebSession> {
    const value = sessionId ? await this.find(sessionId) : this.currentSession();
    if (!value) throw new SessionServiceError("Session not found", 404);
    return value;
  }

  private reconcilePromptQueue(entry: LiveSessionEntry) {
    // This latch belongs only to ambiguous USER prompt queueing. The SDK's
    // public count excludes custom completion queues; their outbox claims stay
    // independent and can never be cleared using this count.
    if (entry.recoveryRequired && entry.session.isIdle === true && entry.session.pendingMessageCount === 0) entry.recoveryRequired = false;
  }

  private requiresRecovery(entry: LiveSessionEntry) {
    this.reconcilePromptQueue(entry);
    return Boolean(entry.recoveryRequired || Array.from(entry.operations.values()).some(operation => operation.canceled && !(operation.label === "prompt" && operation.promptAdmitted)));
  }

  private assertMutable(value: PiWebSession) {
    const entry = this.liveSessions.get(sessionPathKey(value));
    if (entry?.disposing || entry?.disposal) throw new SessionServiceError("Session runtime is closing; wait for settlement or restart the server", 409, true);
    if (entry && this.requiresRecovery(entry)) throw new SessionServiceError("A canceled session operation is still settling; retry after it finishes or restart the server", 409, true);
  }

  private async requireMutable(sessionId?: string) {
    const value = await this.require(sessionId);
    this.assertMutable(value);
    return value;
  }

  private async waitForSettlement(operation: Promise<unknown>, label: string) {
    let timer!: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new SessionServiceError(`${label} did not settle; runtime retained to prevent late delivery. Restart the server to recover.`, 503, true)), this.operationSettleTimeoutMs);
    });
    try { await Promise.race([operation, timeout]); }
    finally { clearTimeout(timer); }
  }

  async state(sessionId: string) { return this.projectState(await this.require(sessionId)); }

  async context(sessionId: string): Promise<SessionContextDto> {
    const value = await this.require(sessionId);
    const loader = value.resourceLoader;
    const callsByName: Record<string, number> = {};
    for (const message of value.messages as any[]) {
      if (message?.role !== "assistant") continue;
      for (const block of Array.isArray(message.content) ? message.content : []) {
        const toolName = typeof block?.name === "string" ? block.name : typeof block?.toolName === "string" ? block.toolName : undefined;
        if (block?.type !== "toolCall" || !toolName) continue;
        callsByName[toolName] = (callsByName[toolName] || 0) + 1;
      }
    }
    const skillsResult = loader?.getSkills?.() || { skills: [], diagnostics: [] };
    const extensionsResult = loader?.getExtensions?.() || { extensions: [], errors: [] };
    const promptsResult = loader?.getPrompts?.() || { prompts: [], diagnostics: [] };
    const allTools = value.getAllTools?.() || [];
    const activeNames = [...(value.getActiveToolNames?.() || [])];
    const activeToolSet = new Set(activeNames);
    const configured = allTools.map((tool: any) => ({
      name: String(tool.name || tool.definition?.name || ""),
      ...(typeof tool.description === "string" || typeof tool.definition?.description === "string" ? { description: String(tool.description || tool.definition.description) } : {}),
      ...(tool.sourceInfo ? { sourceInfo: jsonSafe(tool.sourceInfo) as JsonValue } : {}),
      callCount: callsByName[String(tool.name || tool.definition?.name || "")] || 0,
    })).filter((tool) => tool.name);
    const contributionCount = (value: unknown) => value instanceof Map ? value.size : Array.isArray(value) ? value.length : value && typeof value === "object" ? Object.keys(value).length : 0;
    const handlerCount = (value: unknown) => value instanceof Map
      ? [...value.values()].reduce((sum, handlers) => sum + (Array.isArray(handlers) ? handlers.length : 0), 0)
      : contributionCount(value);
    const candidates: ProvenanceCandidate[] = [];
    const addCandidate = (text: unknown, kind: PromptProvenanceSourceKind, label: string, path?: string, confidence: "exact" | "derived" = "exact") => {
      if (typeof text === "string" && text.length > 0) candidates.push({ text, source: { kind, label, ...(path ? { path } : {}) }, confidence });
    };
    const systemPromptSource = loader?.getSystemPromptSource?.();
    addCandidate(loader?.getSystemPrompt?.(), "system-prompt", "System prompt", systemPromptSource?.path);
    for (const file of loader?.getAgentsFiles?.().agentsFiles || []) addCandidate(file.content, "context-file", file.path, file.path);
    for (const skill of skillsResult.skills as any[]) {
      if (skill.disableModelInvocation) continue;
      const label = String(skill.name || skill.filePath || "Skill");
      const formatted = formatSkillsForPrompt([skill]);
      const entry = formatted.match(/<skill>[\s\S]*?<\/skill>/)?.[0];
      addCandidate(entry, "skill", label, skill.filePath, "derived");
    }
    for (const tool of allTools) {
      const definition = tool.definition || tool;
      const name = String(definition.name || tool.name || "Tool");
      if (!activeToolSet.has(name)) continue;
      const sourceInfo = tool.sourceInfo && typeof tool.sourceInfo === "object" ? tool.sourceInfo as Record<string, unknown> : undefined;
      const path = typeof sourceInfo?.path === "string" ? sourceInfo.path : undefined;
      const declaration = value.systemPrompt.split("\n").find((line) => line.startsWith(`- ${name}: `));
      addCandidate(declaration, "tool", name, path, "derived");
      addCandidate(definition.description || tool.description, "tool", name, path);
      for (const guideline of definition.promptGuidelines || tool.promptGuidelines || []) addCandidate(guideline, "tool", name, path);
    }
    const appendValues = loader?.getAppendSystemPrompt?.() || [];
    const appendSources = loader?.getAppendSystemPromptSources?.() || [];
    appendValues.forEach((text, index) => {
      const path = appendSources[index]?.path;
      const isWeb = !path && (text.includes("pi-web extension documentation") || text.includes("pi-web-attachments-v2"));
      addCandidate(text, isWeb ? "pi-web" : "append-prompt", isWeb ? "pi-web injected context" : path || `Append prompt ${index + 1}`, path);
    });
    const provenance = projectPromptProvenance(value.systemPrompt, candidates);
    const diagnostics = [
      ...(skillsResult.diagnostics || []),
      ...(promptsResult.diagnostics || []),
      ...(extensionsResult.errors || []),
      ...(loader?.getStatus?.().errors || []),
    ].map((item) => jsonSafe(item) as JsonValue);
    return {
      sessionId: value.sessionId,
      systemPrompt: value.systemPrompt,
      provenance,
      capturedAt: new Date().toISOString(),
      tools: { activeNames, configured, callsByName },
      resources: {
        skills: (skillsResult.skills as any[]).map((skill) => jsonSafe({ name: String(skill.name || ""), description: skill.description, filePath: skill.filePath, disableModelInvocation: skill.disableModelInvocation, sourceInfo: skill.sourceInfo }) as SessionContextDto["resources"]["skills"][number]),
        extensions: (extensionsResult.extensions as any[]).map((extension) => ({
          path: String(extension.path || ""), resolvedPath: extension.resolvedPath, hidden: extension.hidden,
          ...(extension.sourceInfo ? { sourceInfo: jsonSafe(extension.sourceInfo) as JsonValue } : {}),
          contributions: {
            tools: contributionCount(extension.tools),
            commands: contributionCount(extension.commands),
            handlers: handlerCount(extension.handlers),
            renderers: contributionCount(extension.messageRenderers) + contributionCount(extension.entryRenderers) + (extension.markdownTransformer ? 1 : 0),
            flags: contributionCount(extension.flags),
            shortcuts: contributionCount(extension.shortcuts),
          },
        })),
        contextFiles: (loader?.getAgentsFiles?.().agentsFiles || []).map((file) => file.path),
        ...(loader?.getSystemPromptSource?.()?.path ? { systemPromptSource: loader.getSystemPromptSource()!.path } : {}),
        appendSystemPromptSources: (loader?.getAppendSystemPromptSources?.() || []).map((source) => source.path),
        diagnostics,
      },
    };
  }

  async stats(sessionId: string) {
    const value = await this.require(sessionId);
    return jsonSafe({ sessionId: value.sessionId, stats: sessionStats(value) });
  }

  async tree(sessionId: string) {
    const value = await this.require(sessionId);
    try { return jsonSafe(conversationTreeForSession(value)); }
    catch (error) { throw new SessionServiceError(errorMessage(error), 400); }
  }

  async messages(sessionId: string): Promise<MessageDto[]> {
    return jsonSafe(this.runtimeFor(await this.require(sessionId)).messages());
  }

  /** Uncompacted active lineage, starting at an actually consumed dispatch. This
   * is correlation evidence, not proof that the SDK flushed entries to disk.
   */
  async history(sessionId: string, dispatchId: string): Promise<MessageDto[]> {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(dispatchId)) throw new SessionServiceError("dispatchId must be a UUID");
    const value = await this.require(sessionId);
    if (!value.sessionManager.getBranch) throw new SessionServiceError("Active session history is unavailable", 503);
    const branch = value.sessionManager.getBranch() as Array<{ id?: string; parentId?: string }>;
    const marker = `[pi-web-dispatch:${dispatchId}]`;
    const start = branch.findIndex(entry => {
      const message = entryMessage(entry);
      return message?.role === "user" && textFromContent(message.content).includes(marker);
    });
    if (start < 0) return [];
    return branch.slice(start).flatMap(entry => {
      const message = entryMessage(entry);
      if (!message) return [];
      // Historic image indices differ from compacted /api/messages indices.
      // Omit their bytes rather than emit broken image URLs or inline payloads.
      const content = Array.isArray(message.content) ? message.content.map((part: any) => part?.type === "image" ? { type: "image", mimeType: part.mimeType, omitted: true } : part) : message.content;
      const projected = simplifyMessage({ ...message, content }, { entryId: entry.id, parentEntryId: entry.parentId });
      return projected ? [projected] : [];
    });
  }

  async transcriptImage(sessionId: string, imageId: string): Promise<{ data: Buffer; mimeType: string } | undefined> {
    return resolveRawTranscriptImage((await this.require(sessionId)).messages, imageId);
  }

  /** Read saved text only; never construct, steer, or navigate another runtime. */
  async readSession(reference: SessionReference, tail: number): Promise<SessionReadResult> {
    if (!isSessionReferenceId(reference.sessionId) || (reference.entryId !== undefined && !isSessionReferenceId(reference.entryId))) throw new SessionServiceError("Invalid session reference");
    const live = this.liveById.get(reference.sessionId);
    let source: SessionReadResult["source"] = "saved history (may include alternate branches)";
    let records: unknown[];
    if (live) {
      if (!reference.entryId) source = "active branch";
      records = reference.entryId ? [live.sessionManager.getEntry?.(reference.entryId)] : live.sessionManager.getBranch?.() || [];
    } else {
      records = await this.savedSessionRecords(reference.sessionId);
      if (reference.entryId) records = [records.find((item) => item && typeof item === "object" && "id" in item && item.id === reference.entryId)];
    }
    if (reference.entryId && !records[0]) throw new SessionServiceError("Session entry not found", 404);
    const entries = records.flatMap((record) => {
      const entry = textReference(record, !reference.entryId);
      return entry ? [entry] : [];
    });
    if (reference.entryId && !entries.length) throw new SessionServiceError("Referenced entry has no readable text", 404);
    return { reference, source, ...boundReferenceText(entries, reference.entryId ? 1 : tail) };
  }

  async commands(sessionId: string) {
    return jsonSafe([...webSlashCommands, ...getSessionSlashCommands(await this.require(sessionId))]);
  }

  private copilotAllowedIds(value: PiWebSession): Set<string> | null {
    for (let index = value.messages.length - 1; index >= 0; index--) {
      const message = value.messages[index] as any;
      const error: string = message?.errorMessage || message?.message?.errorMessage || "";
      if (!error.includes("model_not_available_for_integrator")) continue;
      const match = error.match(/Available models: \[([^\]]+)\]/);
      if (match) return new Set(match[1].split(/\s+/).map((id: string) => id.trim()).filter(Boolean));
    }
    return null;
  }

  private availableModels(value: PiWebSession) {
    const allowed = this.copilotAllowedIds(value);
    return value.modelRuntime.getAvailableSnapshot().filter((model) => !this.blockedModelIds.has(model.id) && (!allowed || allowed.has(model.id)));
  }

  private async refreshModels(force: boolean): Promise<boolean> {
    if (process.env.PI_OFFLINE !== undefined || this.deps.sessionFactory?.isMock) return true;
    const runtime = this.deps.modelRuntime;
    let state = modelRefreshes.get(runtime);
    if (state?.pending) return state.pending;
    const availableProviders = new Set(runtime.getAvailableSnapshot().map((model) => model.provider));
    const providers = runtime.getProviders()
      .filter((provider) => availableProviders.has(provider.id) || runtime.hasConfiguredAuth(provider.id))
      .map((provider) => provider.id);
    if (!providers.length) return true;

    state = {};
    modelRefreshes.set(runtime, state);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve(false); }, MODEL_REFRESH_TIMEOUT_MS);
      timer.unref();
    });
    const refresh = Promise.resolve().then(() => runtime.refresh({ providers, allowNetwork: true, force, signal: controller.signal }))
      .then((result) => !result.aborted && result.errors.size === 0, () => false);
    state.pending = Promise.race([refresh, timeout]);
    const current = state;
    // Keep deduplication until the SDK settles, even if a provider ignores cancellation.
    void refresh.finally(() => { clearTimeout(timer); current.pending = undefined; });
    return state.pending;
  }

  async models(sessionId: string, options: { refresh?: boolean; force?: boolean } = {}) {
    const value = await this.require(sessionId);
    const refreshed = options.refresh || options.force ? await this.refreshModels(options.force === true) : true;
    return jsonSafe({
      cwd: this.sessionCwd(value),
      current: simplifyModel(value.model),
      thinkingLevel: value.thinkingLevel,
      thinkingLevels: value.getAvailableThinkingLevels(),
      models: this.availableModels(value).map(simplifyModel).filter((model) => model !== undefined),
      catalogRefreshFailed: !refreshed,
    });
  }

  async setModel(sessionId: string, provider: string, id: string, thinkingLevel?: string) {
    const value = await this.requireMutable(sessionId);
    const model = value.modelRuntime.getModel(provider, id);
    if (!model) throw new SessionServiceError("Model not found", 404);
    await value.setModel(model);
    if (thinkingLevel !== undefined) value.setThinkingLevel(thinkingLevel);
    return this.projectState(value);
  }

  async executeShell(sessionId: string, command: string, excludeFromContext: boolean) {
    const value = await this.requireMutable(sessionId);
    if (!value.executeBash) throw new SessionServiceError("Bash execution is not available in this session.");
    return jsonSafe({ command, cwd: this.sessionCwd(value), ...await value.executeBash(command, undefined, { excludeFromContext }), excludeFromContext });
  }

  async executeCommand(sessionId: string, command: string) {
    return this.executeSlashCommand(command, await this.require(sessionId));
  }

  async prompt(sessionId: string, input: SessionPromptInput) {
    if (input.dispatchId !== undefined && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.dispatchId)) throw new SessionServiceError("dispatchId must be a UUID");
    const value = await this.requireMutable(sessionId);
    await this.startSessionPrompt(value, input);
    return { sessionId: value.sessionId, ...(input.waitFor === "admission" ? { admission: "accepted" as const } : {}), ...(input.dispatchId ? { dispatchId: input.dispatchId } : {}) };
  }

  async deliverCompletion(sessionId: string, input: CompletionInput) {
    try {
      const normalized = validateCompletionInput(input);
      const value = await this.requireMutable(sessionId);
      if (!value.sendCustomMessage) throw new SessionServiceError("Custom message delivery is unavailable", 503);
      return await this.completionOutbox.deliver(value, normalized);
    } catch (error) {
      if (error instanceof CompletionOutboxError) throw new SessionServiceError(error.message, error.status);
      throw error;
    }
  }

  async retry(sessionId: string) {
    const value = await this.requireMutable(sessionId);
    await this.startSessionRetry(value);
    return { sessionId: value.sessionId };
  }

  async abort(sessionId: string, waitFor?: "idle") {
    const value = await this.require(sessionId);
    if (waitFor === "idle") {
      await this.waitForSettlement(this.abortSession(value, true).then(async () => {
        const entry = this.liveSessions.get(sessionPathKey(value));
        await Promise.all(Array.from(entry?.operations.values() || []).map(operation => operation.settled));
        if (entry && this.requiresRecovery(entry)) throw new SessionServiceError("Canceled prompt queue ownership is ambiguous; wait for SDK idle and an empty user queue or restart the server", 503, true);
      }), "Session interruption");
    } else void this.abortSession(value);
    return { sessionId: value.sessionId, ...(waitFor === "idle" ? { idle: true as const } : {}) };
  }

  async abortCompaction(sessionId: string) {
    const value = await this.require(sessionId);
    if (!value.abortCompaction) throw new SessionServiceError("Compaction cancellation is not available");
    value.abortCompaction();
    return { sessionId: value.sessionId };
  }

  async abortBranchSummary(sessionId: string) {
    const value = await this.require(sessionId);
    value.abortBranchSummary?.();
    return { sessionId: value.sessionId };
  }

  async rename(sessionId: string, name: string) {
    const value = await this.requireMutable(sessionId);
    if (!value.setSessionName) throw new SessionServiceError("Renaming sessions is not available");
    value.setSessionName(name);
    this.rememberSessionName(value);
    return this.projectState(value);
  }

  async navigate(sessionId: string, targetId: string, options: Record<string, unknown>): Promise<NavigationResult> {
    const value = await this.requireMutable(sessionId);
    if (value.isStreaming) throw new SessionServiceError("Wait for the current response to finish before navigating the tree", 409);
    if (value.isCompacting) throw new SessionServiceError("Wait for the current compaction to finish before navigating the tree", 409);
    if (this.hasActiveWorkForPath(sessionPathKey(value)) || this.liveSessions.get(sessionPathKey(value))?.operations.size) throw new SessionServiceError("Wait for active session work to finish before navigating the tree", 409);
    if (!value.navigateTree) throw new SessionServiceError("Tree navigation is not available");
    return this.withWorkLease(value, "navigate", "general", async () => {
      try { await this.completionOutbox.assertNavigationSafe(value); }
      catch (error) {
        if (error instanceof CompletionOutboxError) throw new SessionServiceError(error.message, error.status);
        throw error;
      }
      const result = await value.navigateTree!(targetId, options as any);
      const state = this.projectState(value);
      this.emit({ type: "state", state, includeThinkingLevels: true });
      return { ...jsonSafe(result as Record<string, JsonValue>), leafId: value.sessionManager.getLeafId?.() || null, state };
    });
  }

  async storeCapture(sessionId: string | undefined, key: unknown, registrationId: unknown, input: { mimeType: string; durationMs: number; bytes: Uint8Array }) {
    const value = await this.requireMutable(sessionId);
    const registration = this.webUiBridge.captureRegistration(value, key, registrationId);
    if (!registration) throw new SessionServiceError("Composer capture registration is stale or missing", 409);
    return this.captureStore.store({ sessionId: value.sessionId, contributionKey: registration.key, registrationId: registration.registrationId, policy: registration.policy, ...input });
  }

  async invokeContribution(sessionId: string | undefined, input: Record<string, unknown>, signal?: AbortSignal) {
    const value = await this.requireMutable(sessionId);
    const invoke = () => this.webUiBridge.invokeContribution(value, input, signal);
    // Capture handlers can run long enough to outlive an unviewed session, so
    // keep their runtime alive. Existing rendered actions must not acquire a
    // lease: the running -> idle runtime transition refreshes the transcript,
    // detaching the action card before its response handler can render output.
    return input.slot === "composer-input"
      ? this.withWorkLease(value, "composer-capture", "general", invoke)
      : invoke();
  }

  async connectArtifactPreview(sessionId: string, input: Parameters<ReturnType<typeof createWebUiBridge>["connectArtifactPreview"]>[1], options: Parameters<ReturnType<typeof createWebUiBridge>["connectArtifactPreview"]>[2]) {
    const value = await this.require(sessionId);
    return this.webUiBridge.connectArtifactPreview(value, input, options);
  }

  async deriveArtifactPreview(sessionId: string, input: Parameters<ReturnType<typeof createWebUiBridge>["deriveArtifactPreview"]>[1], options: Parameters<ReturnType<typeof createWebUiBridge>["deriveArtifactPreview"]>[2]) {
    const value = await this.require(sessionId);
    return this.withWorkLease(value, "artifact-derive", "general", () => this.webUiBridge.deriveArtifactPreview(value, input, options));
  }

  invokeHeaderAction(sessionId: string | undefined, key: unknown) {
    return this.require(sessionId).then((value) => { this.assertMutable(value); return this.webUiBridge.invokeHeaderAction(value, key); });
  }

  invokeArtifactAction(sessionId: string | undefined, input: Record<string, unknown>) {
    return this.require(sessionId).then((value) => { this.assertMutable(value); return this.webUiBridge.invokeArtifactAction(value, input); });
  }

  invokeGitTab(sessionId: string | undefined, input: Record<string, unknown>) {
    return this.require(sessionId).then((value) => { this.assertMutable(value); return this.webUiBridge.invokeGitTab(value, input); });
  }

  invokePanel(sessionId: string | undefined, input: Record<string, unknown>) {
    return this.require(sessionId).then((value) => { this.assertMutable(value); return this.webUiBridge.invokePanel(value, input); });
  }

  respondInteraction(response: InteractionResponseDto) { return this.webUiBridge.respond(response.id, response); }
  cancelInteractions() { this.webUiBridge.cancelPendingInteractions(); }

  private extensionStatusFor(value: PiWebSession, loader: ResilientResourceLoader) {
    const status = loader.getStatus();
    const runtimeErrors = this.webUiBridge.runtimeErrors(value);
    if (!runtimeErrors.length) return { ...status, runtimeErrors };
    return {
      ...status,
      state: status.state === "loading" ? status.state : "degraded" as const,
      runtimeErrors,
      message: `${status.message} ${runtimeErrors.length} recent runtime error${runtimeErrors.length === 1 ? "" : "s"}.`,
    };
  }

  extensionStatus(sessionId: string) {
    const value = this.openExtensionSession(sessionId);
    const loader = this.productionFactory.loaderFor(value);
    if (!loader) throw new SessionServiceError("Extension status is not available for this session.", 404);
    return this.extensionStatusFor(value, loader);
  }

  workspaceTrustState(session: object) {
    const value = session as PiWebSession;
    return {
      appliedTrusted: this.productionFactory.loaderFor(value)?.getAppliedProjectTrust(),
      busy: Boolean(value.isStreaming || value.isCompacting),
    };
  }

  async reloadExtensions(sessionId: string) {
    const value = this.openExtensionSession(sessionId);
    this.assertMutable(value);
    if (value.isStreaming) throw new SessionServiceError("Wait for the current response to finish before retrying extensions.", 409);
    if (value.isCompacting) throw new SessionServiceError("Wait for compaction to finish before retrying extensions.", 409);
    const loader = this.productionFactory.loaderFor(value);
    if (!loader || typeof value.reload !== "function") throw new SessionServiceError("Extension reload is not available for this session.", 404);
    await value.reload();
    const status = this.extensionStatusFor(value, loader);
    this.emit({ type: "wire", value: { type: "extensions_reloaded", sessionId: value.sessionId, status } as JsonValue });
    return status;
  }

  async list(extraCwds: string[] = []): Promise<SessionInfoDto[]> {
    if (this.noSession) return [];
    const cwds = this.knownCwds();
    for (const cwd of extraCwds) if (typeof cwd === "string" && cwd.trim()) cwds.add(resolve(cwd));
    const orderedCwds = Array.from(cwds).sort();
    const key = orderedCwds.join("\n");
    const pending = this.sessionListRequests.get(key);
    if (pending) return pending;
    const request = (async () => {
      const groups = await Promise.all(orderedCwds.map(async (cwd) => {
        try {
          const factory = this.deps.sessionFactory?.list ? this.deps.sessionFactory : this.productionFactory;
          const infos = await factory.list!(cwd);
          return infos.map((info) => this.overlaySessionName(this.simplifySessionInfo(info, cwd)));
        } catch { return []; }
      }));
      return groups.flat().sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
    })();
    this.sessionListRequests.set(key, request);
    try { return await request; }
    finally { this.sessionListRequests.delete(key); }
  }

  async create(sessionId: string | undefined, cwd?: string) {
    const previous = sessionId ? await this.getOrCreateLiveSessionById(sessionId) : this.currentSession();
    const created = await this.createNewLiveSession(cwd || (previous ? this.sessionCwd(previous) : this.deps.globalCwd()), previous?.sessionFile);
    return this.projectState(created);
  }

  async open(sessionId: string, cwd?: string) {
    try {
      const value = await this.getOrCreateLiveSessionById(sessionId, cwd);
      if (!value) throw new SessionServiceError("Session not found", 404);
      return this.projectState(value);
    } catch (error) {
      if (error instanceof SessionServiceError) throw error;
      throw new SessionServiceError(errorMessage(error), 500);
    }
  }

  async delete(sessionId: string, cwd?: string): Promise<DeleteSessionResultDto> {
    if (this.noSession) throw new Error("Sessions are disabled.");
    const info = await this.findSessionLocationById(sessionId, cwd);
    if (!info) throw new SessionServiceError("Session not found", 404);
    const live = this.liveSessions.get(info.path);
    if (live?.session.isStreaming || live?.session.isCompacting) throw new SessionServiceError("Wait for the session to finish before deleting it.", 409);
    if (live) await this.disposeLiveSession(info.path, "delete", true);
    const disposition = this.deps.sessionFactory?.remove
      ? await this.deps.sessionFactory.remove(sessionId, info.path)
      : await this.productionFactory.remove(sessionId, info.path);
    this.sessionNamesByPath.delete(resolve(info.path));
    return { id: sessionId, disposition };
  }

  async switchCwd(sessionId: string, cwd: string) {
    const value = await this.require(sessionId);
    if (value.isStreaming) throw new Error("Wait for the current response to finish before changing the working directory.");
    if (value.isCompacting) throw new Error("Wait for compaction to finish before changing the working directory.");
    if (hasUserMessages(value)) throw new Error("Working directory can only be changed before the first message.");
    return this.projectState(await this.createNewLiveSession(cwd, value.sessionFile));
  }

  acquireViewer(sessionId: string, clientId: string, seq?: number) {
    const value = this.liveById.get(sessionId);
    if (!clientId || !value) return;
    const key = sessionPathKey(value);
    const entry = this.liveSessions.get(key);
    if (!entry) return;
    let lease = this.viewerLeases.get(clientId);
    // Check before touching timers or either session's lease membership.
    const validSeq = seq !== undefined && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
    if (validSeq !== undefined && lease?.lastAcceptedSeq !== undefined && validSeq < lease.lastAcceptedSeq) return;
    this.clearTimer(lease?.releaseTimer);
    if (!lease) {
      lease = { sessionKey: key, sockets: new Set() };
      this.viewerLeases.set(clientId, lease);
    } else if (lease.sessionKey !== key) {
      const previousKey = lease.sessionKey;
      this.liveSessions.get(previousKey)?.viewerClientIds.delete(clientId);
      this.scheduleLiveSessionCleanup(previousKey);
      lease.sessionKey = key;
    }
    if (validSeq !== undefined) lease.lastAcceptedSeq = validSeq;
    entry.viewerClientIds.add(clientId);
    this.cancelLiveSessionCleanup(entry);
    if (lease.sockets.size === 0) this.scheduleViewerLeaseRelease(clientId);
  }

  connectViewer(clientId: string) {
    const lease = this.viewerLeases.get(clientId);
    if (!lease) return undefined;
    this.clearTimer(lease.releaseTimer);
    lease.releaseTimer = undefined;
    const connection = Symbol(clientId);
    lease.sockets.add(connection);
    this.viewerConnections.set(connection, clientId);
    return connection;
  }

  disconnectViewer(connection: symbol) {
    const clientId = this.viewerConnections.get(connection);
    if (!clientId) return;
    this.viewerConnections.delete(connection);
    const lease = this.viewerLeases.get(clientId);
    if (!lease || !lease.sockets.delete(connection) || lease.sockets.size > 0) return;
    this.releaseViewer(clientId);
  }

  releaseViewer(clientId: string) {
    const lease = this.viewerLeases.get(clientId);
    if (!lease) return;
    this.clearTimer(lease.releaseTimer);
    this.viewerLeases.delete(clientId);
    for (const connection of lease.sockets) this.viewerConnections.delete(connection);
    lease.sockets.clear();
    const entry = this.liveSessions.get(lease.sessionKey);
    if (entry) {
      entry.viewerClientIds.delete(clientId);
      this.scheduleLiveSessionCleanup(lease.sessionKey);
    }
  }

  lifecycleSnapshot() {
    return {
      liveSessions: Array.from(this.liveSessions.values()).map((entry) => ({
        sessionId: entry.session.sessionId,
        sessionFile: entry.session.sessionFile,
        viewerLeases: entry.viewerClientIds.size,
        workLeases: entry.workLeases.size,
        retryLeases: Array.from(entry.workLeases.values()).filter((lease) => lease.kind === "retry").length,
        leases: Array.from(entry.workLeases.values()).map((lease) => ({
          id: lease.id,
          label: lease.label,
          kind: lease.kind,
          acquiredAt: new Date(lease.acquiredAt).toISOString(),
          heldForMs: Math.max(0, Date.now() - lease.acquiredAt),
        })),
        hasDisposeTimer: Boolean(entry.disposeTimer),
        isStreaming: Boolean(entry.session.isStreaming),
        isCompacting: Boolean(entry.session.isCompacting),
      })),
      viewerLeases: Array.from(this.viewerLeases.entries()).map(([clientId, lease]) => ({
        clientId,
        sessionKey: lease.sessionKey,
        sockets: lease.sockets.size,
        hasReleaseTimer: Boolean(lease.releaseTimer),
      })),
    };
  }

  private sessionCwd(value: PiWebSession | any) {
    return String(value?.sessionManager?.getCwd?.() || value?.cwd || this.deps.globalCwd());
  }

  private async savedSessionRecords(sessionId: string): Promise<unknown[]> {
    const location = await this.findSessionLocationById(sessionId);
    if (!location) throw new SessionServiceError("Session not found", 404);
    try {
      const records = (await readFile(location.path, "utf8")).split("\n").flatMap((line) => {
        try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; }
      });
      const header = records[0] as Record<string, unknown> | undefined;
      if (header?.type !== "session" || header.id !== sessionId) throw new Error();
      return records.slice(1);
    } catch { throw new SessionServiceError("Session not found", 404); }
  }

  private async makeAgentSession(path?: string, sessionStartEvent?: SessionStartEvent, cwd = this.deps.globalCwd()) {
    const targetCwd = await assertDirectory(cwd, this.deps.globalCwd());
    const factory = this.deps.sessionFactory || this.productionFactory;
    const result = await factory.create({ path, cwd: targetCwd, sessionStartEvent });
    await this.webUiBridge.bind(result.session);
    return result;
  }

  private async createNewLiveSession(cwd?: string, previousSessionFile?: string) {
    const targetCwd = cwd ? await assertDirectory(cwd, this.deps.globalCwd()) : resolve(this.deps.globalCwd());
    this.knownSessionCwds.add(targetCwd);
    await this.productionFactory.ensureStorage(targetCwd);
    const created = await this.makeAgentSession(undefined, { type: "session_start", reason: "new", previousSessionFile }, targetCwd);
    if (created.modelFallbackMessage) console.warn(created.modelFallbackMessage);
    const value = created.session;
    if (this.deps.sessionFactory?.isMock) {
      value.sessionManager.newSession();
      value.agent.state.messages = value.sessionManager.buildSessionContext().messages;
    }
    await this.applyDefaults(value);
    this.registerLiveSession(value);
    await this.deps.sessionConfig.finalizeCreatedSession(value.sessionId);
    return value;
  }

  private async applyDefaults(value: PiWebSession) {
    const defaults = await this.deps.sessionConfig.defaultsFor(this.sessionCwd(value));
    if (defaults.model) {
      const model = value.modelRuntime.getModel(defaults.model.provider, defaults.model.id);
      if (model) await value.setModel(model);
    }
    if (defaults.thinkingLevel && value.getAvailableThinkingLevels().includes(defaults.thinkingLevel)) value.setThinkingLevel(defaults.thinkingLevel);
  }

  private registerLiveSession(value: PiWebSession) {
    const key = sessionPathKey(value);
    if (!key || this.liveSessions.get(key)?.session === value) return value;
    const handle = this.runtimeFor(value);
    handle.subscribe((event) => this.handlePiEvent(value, event));
    this.liveSessions.set(key, { session: value, handle, viewerClientIds: new Set(), workLeases: new Map(), operations: new Map(), abortEpoch: 0 });
    this.liveById.set(value.sessionId, value);
    if (value.sessionFile) this.sessionLocations.set(value.sessionId, { path: resolve(value.sessionFile), cwd: resolve(this.sessionCwd(value)) });
    this.rememberSessionName(value);
    queueMicrotask(() => this.scheduleLiveSessionCleanup(key));
    // Replay only into this raw runtime; extension reloads retain its submission
    // ownership. A replacement first reconciles actual JSONL before injection.
    if (value.sendCustomMessage) void this.completionOutbox.resume(value).catch(error => this.emitError(value, error));
    return value;
  }

  private handlePiEvent(value: PiWebSession, event: unknown) {
    const e = event as AgentSessionEvent;
    const sessionId = value.sessionId;
    const sessionFile = value.sessionFile;
    const mapped = mapPiEvent(e);
    const raw = event as any;
    const liveEntry = this.liveSessions.get(sessionPathKey(value));
    if (liveEntry) {
      this.reconcilePromptQueue(liveEntry);
      if (raw?.type === "agent_settled" || raw?.type === "queue_update") queueMicrotask(() => this.reconcilePromptQueue(liveEntry));
    }
    if (mapped.kind === "entry") {
      this.emit({ type: "entry", sessionId, sessionFile, entryId: mapped.entryId, parentId: mapped.parentId, entryKind: mapped.entryKind });
      return;
    }
    const correlation = this.takePromptCorrelation(sessionPathKey(value), e);
    this.emit({
      type: "agent",
      sessionId,
      sessionFile,
      event: mapped.event,
      ...(correlation ? { clientMessageId: correlation.clientMessageId, sourceClientId: correlation.sourceClientId } : {}),
    });
    if (raw?.type === "message_end") {
      const committed = raw.message;
      // agent-core inserts this object before notifying listeners; the agent
      // relay persists its entry after listeners return, while idle custom
      // messages persist before emitting. Defer so both paths expose entry metadata.
      queueMicrotask(() => {
        const message = projectCommittedMessage(value, committed);
        if (message) this.emit({ type: "committed", sessionId, sessionFile: value.sessionFile, message });
      });
    }
    if (raw?.type === "session_info_changed") {
      this.rememberSessionName(value);
      this.emit({ type: "state", state: this.projectState(value) });
    }
    if (raw?.type === "message_end" || raw?.type === "agent_end" || raw?.type === "compaction_end") {
      this.emit({ type: "stats", sessionId, sessionFile, stats: sessionStats(value) });
    }
    if (raw?.type === "message_end" || raw?.type === "turn_end") {
      const message = raw?.message ?? raw?.toolResults?.[0];
      const error: string = message?.errorMessage || message?.message?.errorMessage || "";
      const modelId: string = message?.model || message?.message?.model || "";
      if (modelId && (error.includes("model_not_supported") || error.includes("model_not_available")) && !this.blockedModelIds.has(modelId)) {
        this.blockedModelIds.add(modelId);
        this.emit({ type: "models", sessionId, models: this.availableModels(value).map(simplifyModel).filter((model) => model !== undefined) });
      }
    }
  }

  private emitError(value: PiWebSession | undefined, error: unknown, clientMessageId?: string) {
    this.emit({
      type: "error",
      ...(value ? { sessionId: value.sessionId, sessionFile: value.sessionFile } : {}),
      error: errorMessage(error),
      ...(clientMessageId ? { clientMessageId } : {}),
    });
  }

  private emitRuntime(value: PiWebSession, action: "ensure" | "clear" | "changed" | "completed", activitySessionFile?: string, aborted = false) {
    this.emit({
      type: "runtime",
      sessionId: value.sessionId,
      sessionFile: value.sessionFile,
      action,
      ...(activitySessionFile && activitySessionFile !== value.sessionFile ? { activitySessionFile } : {}),
      ...(action === "completed" ? { aborted } : {}),
    });
  }

  private userMessageFromEvent(event: any) {
    const value = event?.message;
    const message = value?.message && typeof value.message === "object" ? value.message : value;
    const raw = message?.raw || message;
    return String(message?.role || raw?.role || "") === "user" ? raw : undefined;
  }

  private takePromptCorrelation(sessionKey: string, event: any) {
    if (event?.type !== "message_end" || !this.userMessageFromEvent(event)) return undefined;
    const pending = this.pendingPromptCorrelations.get(sessionKey);
    if (!pending?.length) return undefined;
    const cutoff = Date.now() - 60 * 60 * 1000;
    while (pending[0] && pending[0].createdAt < cutoff) pending.shift();
    const match = pending.shift();
    if (!pending.length) this.pendingPromptCorrelations.delete(sessionKey);
    return match;
  }

  private rememberPromptCorrelation(sessionKey: string, correlation: PendingPromptCorrelation) {
    const pending = this.pendingPromptCorrelations.get(sessionKey) || [];
    pending.push(correlation);
    this.pendingPromptCorrelations.set(sessionKey, pending);
  }

  private forgetPromptCorrelation(sessionKey: string, clientMessageId: string) {
    const pending = this.pendingPromptCorrelations.get(sessionKey)?.filter((item) => item.clientMessageId !== clientMessageId) || [];
    if (pending.length) this.pendingPromptCorrelations.set(sessionKey, pending);
    else this.pendingPromptCorrelations.delete(sessionKey);
  }

  private acquireWorkLease(value: PiWebSession, label: string, kind: WorkLeaseKind) {
    const key = sessionPathKey(value);
    const entry = this.liveSessions.get(key);
    if (!entry) return undefined;
    const token = Symbol(label);
    const lease: WorkLease = { id: this.nextWorkLeaseId++, label, kind, acquiredAt: Date.now() };
    if (this.workLeaseWatchdogMs > 0) {
      lease.watchdogTimer = setTimeout(() => {
        if (!entry.workLeases.has(token)) return;
        console.warn("Session work lease watchdog: lease remains active", {
          sessionId: value.sessionId, sessionFile: value.sessionFile, leaseId: lease.id,
          label: lease.label, kind: lease.kind, acquiredAt: new Date(lease.acquiredAt).toISOString(),
          heldForMs: Date.now() - lease.acquiredAt,
        });
      }, this.workLeaseWatchdogMs);
      lease.watchdogTimer.unref?.();
    }
    entry.workLeases.set(token, lease);
    this.cancelLiveSessionCleanup(entry);
    this.emitRuntime(value, "changed");
    return { sessionKey: key, key: token } satisfies WorkLeaseToken;
  }

  private releaseWorkLease(value: PiWebSession, token: WorkLeaseToken | undefined) {
    if (!token) return;
    const entry = this.liveSessions.get(token.sessionKey);
    const lease = entry?.workLeases.get(token.key);
    if (!entry || !lease) return;
    this.clearTimer(lease.watchdogTimer);
    entry.workLeases.delete(token.key);
    this.scheduleLiveSessionCleanup(token.sessionKey);
    this.emitRuntime(value, "changed");
  }

  private async withWorkLease<T>(value: PiWebSession, label: string, kind: WorkLeaseKind, operation: (lease?: WorkLease) => T | Promise<T>): Promise<T> {
    const token = this.acquireWorkLease(value, label, kind);
    let settle!: () => void;
    const settled = new Promise<void>(resolve => { settle = resolve; });
    const entry = token && this.liveSessions.get(token.sessionKey);
    const lease = entry && entry.workLeases.get(token!.key);
    if (lease) { lease.settled = settled; entry!.operations.set(token!.key, lease); }
    try { return await operation(lease || undefined); }
    finally { if (token) entry?.operations.delete(token.key); this.releaseWorkLease(value, token); settle(); }
  }

  private clearWorkLeases(value: PiWebSession, reason: string) {
    const located = Array.from(this.liveSessions.entries()).find(([, candidate]) => candidate.session === value);
    const key = located?.[0] || sessionPathKey(value);
    const entry = located?.[1] || this.liveSessions.get(key);
    if (!entry?.workLeases.size) return;
    // Restore Stop's visible lease recovery without releasing safety ownership:
    // canceled operations remain in entry.operations until their actual finally.
    const leases = Array.from(entry.workLeases.values());
    for (const lease of leases) this.clearTimer(lease.watchdogTimer);
    entry.workLeases.clear();
    console.warn("Cleared session work leases", {
      sessionId: value.sessionId, sessionFile: value.sessionFile, reason,
      leases: leases.map(({ id, label, kind, acquiredAt }) => ({ id, label, kind, acquiredAt: new Date(acquiredAt).toISOString() })),
    });
    this.scheduleLiveSessionCleanup(key);
    this.emitRuntime(value, "changed");
  }

  private clearTimer(timer?: ReturnType<typeof setTimeout>) { if (timer) clearTimeout(timer); }
  private cancelLiveSessionCleanup(entry: LiveSessionEntry) { this.clearTimer(entry.disposeTimer); entry.disposeTimer = undefined; }
  private isLiveSessionBusy(entry: LiveSessionEntry) { return Boolean(entry.session.isStreaming || entry.session.isCompacting || entry.workLeases.size > 0); }
  private shouldKeepLiveSession(entry: LiveSessionEntry) { return this.protectedSessionIds.has(entry.session.sessionId) || entry.viewerClientIds.size > 0 || this.isLiveSessionBusy(entry); }

  private scheduleLiveSessionCleanup(key: string) {
    const entry = this.liveSessions.get(key);
    if (!entry || entry.disposing) return;
    if (this.shouldKeepLiveSession(entry)) { this.cancelLiveSessionCleanup(entry); return; }
    if (entry.disposeTimer) return;
    entry.disposeTimer = setTimeout(() => {
      entry.disposeTimer = undefined;
      void this.disposeLiveSession(key, "idle").catch(error => this.emitError(entry.session, error));
    }, this.idleGraceMs);
  }

  private scheduleViewerLeaseRelease(clientId: string) {
    const lease = this.viewerLeases.get(clientId);
    if (!lease || lease.sockets.size > 0) return;
    this.clearTimer(lease.releaseTimer);
    lease.releaseTimer = setTimeout(() => this.releaseViewer(clientId), this.viewerGraceMs);
  }

  private async disposeLiveSession(key: string, reason: "idle" | "delete" | "reset", force = false) {
    const entry = this.liveSessions.get(key);
    if (!entry || (!entry.disposal && !force && this.shouldKeepLiveSession(entry))) return;
    if (!entry.disposal) {
      entry.disposing = true;
      this.cancelLiveSessionCleanup(entry);
      const value = entry.session;
      entry.abortEpoch += 1;
      for (const operation of entry.operations.values()) operation.canceled = true;
      // Keep this one retirement promise after a timeout. Its old runtime must
      // not be replaced while a delayed hook can still append. Reads and Stop
      // remain available; retries join the same retirement instead of overlapping.
      const retirement = (async () => {
        await entry.handle.interrupt();
        await Promise.all(Array.from(entry.operations.values()).map(operation => operation.settled));
        for (const lease of entry.workLeases.values()) this.clearTimer(lease.watchdogTimer);
        entry.workLeases.clear();
        const sessionId = value.sessionId;
        const sessionFile = value.sessionFile || key;
        for (const [clientId, lease] of this.viewerLeases) {
          if (lease.sessionKey !== key) continue;
          this.clearTimer(lease.releaseTimer);
          this.viewerLeases.delete(clientId);
          for (const connection of lease.sockets) this.viewerConnections.delete(connection);
          lease.sockets.clear();
        }
        await entry.handle.dispose(reason);
        this.webUiBridge.releaseSessionSettings(value);
        this.liveSessions.delete(key);
        this.pendingPromptCorrelations.delete(key);
        if (this.liveById.get(sessionId) === value) this.liveById.delete(sessionId);
        this.emit({ type: "shutdown", sessionId, sessionFile, sessionKey: key });
      })();
      entry.disposal = retirement;
      // Observe late rejection even after the bounded caller stopped waiting.
      void retirement.then(() => { entry.disposing = false; }, error => {
        entry.disposing = false;
        entry.disposal = undefined;
        this.emitError(value, error);
      });
    }
    try { await this.waitForSettlement(entry.disposal!, "Session disposal"); }
    finally { entry.disposing = false; }
  }

  private rememberSessionLocation(info: { id: string; path: string; cwd?: string }, cwd = this.deps.globalCwd()) {
    if (info.id && info.path) this.sessionLocations.set(info.id, { path: resolve(info.path), cwd: resolve(info.cwd || cwd) });
  }

  private rememberSessionName(value: PiWebSession) {
    if (!value.sessionFile) return;
    this.sessionNamesByPath.set(resolve(value.sessionFile), sessionDisplayName(value));
  }

  private overlaySessionName(info: SessionInfoDto): SessionInfoDto {
    const live = this.liveById.get(info.id);
    if (live && resolve(live.sessionFile || "") === resolve(info.path)) {
      return {
        ...info,
        name: sessionDisplayName(live),
        messageCount: live.messages.length,
        cwd: this.sessionCwd(live),
      };
    }
    const path = resolve(info.path);
    return this.sessionNamesByPath.has(path) ? { ...info, name: this.sessionNamesByPath.get(path) } : info;
  }

  private simplifySessionInfo(info: LocalSessionInfo, cwd: string): SessionInfoDto {
    this.rememberSessionLocation(info, cwd);
    return jsonSafe({
      id: info.id,
      path: info.path,
      name: info.name,
      firstMessage: info.firstMessage,
      created: info.created.toISOString(),
      modified: info.modified.toISOString(),
      messageCount: info.messageCount,
      cwd: info.cwd || cwd,
      isCurrent: false as const,
    });
  }

  private async findSessionLocationById(id: string, cwd?: string): Promise<{ id: string; path: string; cwd: string } | undefined> {
    if (!id || this.noSession) return undefined;
    if (this.deps.sessionFactory?.list) {
      const info = (await this.deps.sessionFactory.list(cwd || this.deps.globalCwd())).find((item) => item.id === id);
      return info ? { id, path: info.path, cwd: info.cwd || cwd || this.deps.globalCwd() } : undefined;
    }
    const location = await this.resolveSessionLocation(id, cwd);
    return location ? { id, ...location } : undefined;
  }

  private defaultSessionDir(cwd: string) {
    return piSessionDirectory(cwd);
  }

  private async resolveSessionLocation(id: string, cwd = this.deps.globalCwd()) {
    if (!id || this.noSession) return undefined;
    if (this.deps.sessionFactory?.list) {
      const info = (await this.deps.sessionFactory.list(cwd)).find((item) => item.id === id);
      if (info) this.rememberSessionLocation(info, info.cwd || cwd);
      return info ? this.sessionLocations.get(id) : undefined;
    }
    const location = await this.productionFactory.locate(id, cwd, this.knownCwds());
    if (location) {
      this.sessionLocations.set(id, location);
      this.knownSessionCwds.add(location.cwd);
    }
    return location;
  }

  private async openSessionAtLocation(id: string, location: { path: string; cwd: string }) {
    if (!this.deps.sessionFactory && dirname(resolve(location.path)) !== this.defaultSessionDir(location.cwd)) throw new Error("Invalid session location");
    // SDK failures may concern unrelated files; only absence of this file is a 404.
    if (!this.deps.sessionFactory) {
      try { await stat(location.path); }
      catch (error) {
        if (isMissingPath(error)) throw new SessionServiceError("Session not found", 404);
        throw error;
      }
    }
    const value = await this.getOrCreateLiveSession(location.path);
    if (value.sessionId !== id) {
      if (!this.protectedSessionIds.has(value.sessionId)) await this.disposeLiveSession(sessionPathKey(value), "reset", true);
      throw new Error("Session location did not match requested ID");
    }
    this.sessionLocations.set(id, { path: resolve(location.path), cwd: resolve(location.cwd) });
    return value;
  }

  private async getOrCreateLiveSession(path: string) {
    const existing = this.liveSessions.get(path)?.session;
    if (existing) { this.scheduleLiveSessionCleanup(path); return existing; }
    const created = await this.makeAgentSession(path);
    if (created.modelFallbackMessage) console.warn(created.modelFallbackMessage);
    return this.registerLiveSession(created.session);
  }

  private async getOrCreateLiveSessionById(id: string, cwd?: string) {
    const existing = this.liveById.get(id);
    if (existing) return existing;
    const pending = this.openingById.get(id);
    if (pending) return pending;
    const opening = (async () => {
      const remembered = this.sessionLocations.get(id);
      if (remembered) {
        try { return await this.openSessionAtLocation(id, remembered); }
        catch (error) {
          if (!(error instanceof SessionServiceError) || error.status !== 404) throw error;
          this.sessionLocations.delete(id);
        }
      }
      const location = await this.resolveSessionLocation(id, cwd);
      return location ? this.openSessionAtLocation(id, location) : undefined;
    })();
    this.openingById.set(id, opening);
    try { return await opening; }
    finally { this.openingById.delete(id); }
  }

  private getSlashCommands(value: PiWebSession) { return [...webSlashCommands, ...getSessionSlashCommands(value)]; }

  private formatSlashCommandList(commands: SlashCommandDto[]) {
    const groups: Array<[SlashCommandDto["source"], string]> = [["web", "Web"], ["extension", "Extensions"], ["prompt", "Prompts"], ["skill", "Skills"]];
    const lines = ["Available slash commands:"];
    for (const [source, label] of groups) {
      const matching = commands.filter((command) => command.source === source);
      if (!matching.length) continue;
      lines.push("", `${label}:`);
      for (const command of matching) lines.push(`/${command.name}${command.description ? ` - ${command.description}` : ""}`);
    }
    return lines.join("\n");
  }

  private slashHelp(value: PiWebSession) {
    return [
      "Type / in the composer to browse available commands.", "",
      "Web commands run in pi-web; extension, prompt, and skill commands are discovered from pi's extension/resource system.", "",
      this.formatSlashCommandList(this.getSlashCommands(value)),
    ].join("\n");
  }

  private formatModelList(value: PiWebSession) {
    return this.availableModels(value).map((model) => `${model.provider}/${model.id}${model.name && model.name !== model.id ? ` (${model.name})` : ""}`).join("\n");
  }

  private async executeSlashCommand(input: string, value: PiWebSession): Promise<{ message: string; state: BaseSessionStateDto }> {
    const [rawName = "", ...rest] = input.trim().replace(/^\/+/, "").split(/\s+/);
    const name = rawName.toLowerCase();
    const args = rest.join(" ").trim();
    const state = (session = value) => this.projectState(session);
    if (!["help", "?", "commands", "abort", "stop"].includes(name)) this.assertMutable(value);
    switch (name) {
      case "help": case "?": return { message: this.slashHelp(value), state: state() };
      case "commands": return { message: this.formatSlashCommandList(this.getSlashCommands(value)), state: state() };
      case "reload":
        if (value.isStreaming) throw new Error("Wait for the current response to finish before reloading.");
        if (value.isCompacting) throw new Error("Wait for compaction to finish before reloading.");
        if (!value.reload) throw new Error("Reload is not available in this session.");
        await value.reload();
        return { message: "Reloaded pi resources, extensions, and models.", state: state() };
      case "model": {
        if (!args) return { message: this.formatModelList(value) || "No models available.", state: state() };
        const slash = args.indexOf("/");
        if (slash <= 0) throw new Error("Usage: /model <provider/model-id>");
        const provider = args.slice(0, slash);
        const id = args.slice(slash + 1);
        const model = value.modelRuntime.getModel(provider, id);
        if (!model) throw new Error(`Model not found: ${args}`);
        await value.setModel(model);
        return { message: `Model set to ${provider}/${id}.`, state: state() };
      }
      case "models": return { message: this.formatModelList(value) || "No models available.", state: state() };
      case "thinking": {
        if (!args) return { message: `Thinking level: ${value.thinkingLevel}\nAvailable: ${value.getAvailableThinkingLevels().join(", ")}`, state: state() };
        const levels = value.getAvailableThinkingLevels();
        if (!levels.includes(args)) throw new Error(`Unknown thinking level: ${args}. Available: ${levels.join(", ")}`);
        value.setThinkingLevel(args);
        return { message: `Thinking level set to ${value.thinkingLevel}.`, state: state() };
      }
      case "new": return { message: "New session.", state: state(await this.createNewLiveSession(this.sessionCwd(value), value.sessionFile)) };
      case "clear":
        if (value.isStreaming) throw new Error("Wait for the current response to finish before clearing.");
        if (value.isCompacting) throw new Error("Wait for compaction to finish before clearing.");
        return { message: "Cleared tab. Previous session remains in history.", state: state(await this.createNewLiveSession(this.sessionCwd(value), value.sessionFile)) };
      case "compact": {
        if (value.isStreaming) throw new Error("Wait for the current response to finish before compacting.");
        if (value.isCompacting) throw new Error("Compaction is already running.");
        if (!value.compact) throw new Error("Compaction is not available in this session.");
        this.emitRuntime(value, "ensure");
        void this.withWorkLease(value, "compact", "general", () => value.compact!(args || undefined)).catch((error) => {
          this.emitRuntime(value, "clear");
          this.emitError(value, error);
        });
        return { message: "Compaction started.", state: state() };
      }
      case "abort": case "stop":
        await this.abortSession(value);
        return { message: "Aborted.", state: state() };
      default: throw new Error(`Unknown slash command: /${name}. Try /help.`);
    }
  }

  private abortSession(value: PiWebSession, propagateError = false) {
    const entry = this.liveSessions.get(sessionPathKey(value));
    if (entry) { entry.abortEpoch += 1; for (const operation of entry.operations.values()) operation.canceled = true; }
    const wasSdkActive = Boolean(value.isStreaming || value.isCompacting);
    const aborting = this.runtimeFor(value).interrupt().catch((error) => {
      this.emitError(value, error);
      if (propagateError) throw error;
    });
    if (!wasSdkActive) this.clearWorkLeases(value, "abort while SDK idle");
    return aborting.then(() => {
      if (wasSdkActive && !value.isStreaming && !value.isCompacting) this.clearWorkLeases(value, "active abort settled");
    });
  }

  private async startSessionPrompt(value: PiWebSession, input: SessionPromptInput) {
    const message = input.message || defaultPromptForAttachments(input.attachments);
    const promptText = serializeAttachmentMarkup(`${message}${input.dispatchId ? `\n\n[pi-web-dispatch:${input.dispatchId}]` : ""}`, input.attachments);
    let accept!: () => void;
    let reject!: (error: unknown) => void;
    const admission = input.waitFor === "admission" ? new Promise<void>((resolve, fail) => { accept = resolve; reject = fail; }) : undefined;
    if (!this.deps.sessionFactory?.isMock && input.clientMessageId && input.sourceClientId) this.rememberPromptCorrelation(sessionPathKey(value), { clientMessageId: input.clientMessageId, sourceClientId: input.sourceClientId, createdAt: Date.now() });
    if (!value.isStreaming && !value.isCompacting) this.emitRuntime(value, "ensure");
    const promptSessionFile = value.sessionFile;
    const runtimeEntry = this.liveSessions.get(sessionPathKey(value));
    const abortEpoch = runtimeEntry?.abortEpoch;
    const streamingBehavior = value.isStreaming ? input.mode : undefined;
    void this.withWorkLease(value, "prompt", "general", operation => this.runtimeFor(value).prompt(promptText, {
      ...(streamingBehavior ? { streamingBehavior } : {}),
      preflightResult: (success: boolean) => {
        if (!success) return;
        if (runtimeEntry && runtimeEntry.abortEpoch !== abortEpoch) {
          // Idle SDK preflight calls this immediately before _runAgentPrompt;
          // throwing prevents a hung input/before_agent_start hook starting late.
          // Streaming paths have ALREADY enqueued: retain an ambiguity fence.
          const ambiguousQueue = streamingBehavior !== undefined || value.isStreaming;
          if (ambiguousQueue) runtimeEntry.recoveryRequired = true;
          throw new SessionServiceError("Prompt canceled before admission", ambiguousQueue ? 503 : 409, ambiguousQueue);
        }
        if (operation) operation.promptAdmitted = true;
        if (admission) accept();
      },
    })).then(() => {
      // Real SDK paths call preflightResult even for consumed extension commands.
      // A missing callback must not turn a completed stub into false admission.
      if (admission) reject(new SessionServiceError("Prompt completed without admission confirmation", 503));
    }).catch((error) => {
      if (admission) reject(error);
      if (!this.deps.sessionFactory?.isMock && input.clientMessageId) this.forgetPromptCorrelation(sessionPathKey(value), input.clientMessageId);
      this.emitError(value, error, input.clientMessageId);
    }).finally(() => {
      const lastMessage = Array.isArray(value.agent?.state?.messages) ? value.agent.state.messages.at(-1) : undefined;
      this.emitRuntime(value, "completed", promptSessionFile, isAssistantAbortedMessage(lastMessage));
    });
    if (admission) await admission;
  }

  private trailingRetryTarget(value: PiWebSession): RetrySessionTarget | undefined {
    const messages = Array.isArray(value.agent?.state?.messages) ? value.agent.state.messages as any[] : [];
    const index = messages.length - 1;
    const message = messages[index];
    if (isAssistantFailureMessage(message)) return { kind: "failure", messages, index, message };
    if (isAssistantAbortedMessage(message)) return { kind: "aborted", messages, index, message };
    if (isIncompleteToolResultMessage(message)) return { kind: "toolResult", messages, index, message };
    return undefined;
  }

  private branchBeforeTrailingMessages(value: PiWebSession, shouldBranchBefore: (message: any) => boolean) {
    const manager = value.sessionManager;
    if (!manager.getBranch) return false;
    let branch: any[];
    try { branch = manager.getBranch(); } catch { return false; }
    if (!Array.isArray(branch)) return false;
    let last = -1;
    for (let index = branch.length - 1; index >= 0; index--) if (branch[index]?.type === "message") { last = index; break; }
    if (last < 0 || !shouldBranchBefore(branch[last]?.message)) return false;
    let first = last;
    while (first > 0 && branch[first - 1]?.type === "message" && shouldBranchBefore(branch[first - 1].message)) first--;
    const parentId = typeof branch[first]?.parentId === "string" ? branch[first].parentId : null;
    if (parentId && manager.branch) manager.branch(parentId);
    else if (!parentId && manager.resetLeaf) manager.resetLeaf();
    else return false;
    return true;
  }

  private syncAgentMessages(value: PiWebSession) {
    if (value.refreshContext) {
      value.refreshContext();
      return true;
    }
    // Mocks expose only the legacy agent state; production sessions must use
    // refreshContext() so their SessionManager remains the canonical context.
    if (!this.deps.sessionFactory?.isMock || !value.sessionManager.buildSessionContext) return false;
    value.agent.state.messages = value.sessionManager.buildSessionContext().messages;
    return true;
  }

  private assertCanRetry(value: PiWebSession) {
    if (this.hasActiveWorkForPath(value.sessionFile) || this.liveSessions.get(sessionPathKey(value))?.operations.size) throw new Error("Wait for the current response to finish before retrying.");
    if (value.isStreaming) throw new Error("Wait for the current response to finish before retrying.");
    if (value.isCompacting) throw new Error("Wait for compaction to finish before retrying.");
    if (!this.trailingRetryTarget(value)) throw new Error("There is no failed or incomplete response to retry.");
  }

  private async retryFromFailure(value: PiWebSession) {
    if (value.retryFromFailure) return value.retryFromFailure();
    const target = this.trailingRetryTarget(value);
    if (!target) throw new Error("There is no failed or incomplete response to retry.");
    const internal = value as any;
    if (!internal.agent || typeof internal.agent.continue !== "function") throw new Error("Continuing is not available in this session.");
    if (target.kind === "failure") {
      if (!this.branchBeforeTrailingMessages(value, isAssistantFailureMessage) || !this.syncAgentMessages(value)) while (target.messages.length && isAssistantFailureMessage(target.messages.at(-1))) target.messages.pop();
    } else if (target.kind === "aborted") {
      if (!this.branchBeforeTrailingMessages(value, isAssistantAbortedMessage) || !this.syncAgentMessages(value)) if (isAssistantAbortedMessage(target.messages.at(-1))) target.messages.pop();
    }
    try {
      await internal.agent.continue();
      while (typeof internal._handlePostAgentRun === "function" && await internal._handlePostAgentRun()) await internal.agent.continue();
    } finally {
      internal._systemPromptOverride = undefined;
      internal._flushPendingBashMessages?.();
    }
  }

  private async startSessionRetry(value: PiWebSession) {
    try { this.assertCanRetry(value); } catch (error) { throw new SessionServiceError(errorMessage(error), 409); }
    this.emitRuntime(value, "ensure");
    const retrySessionFile = value.sessionFile;
    const usesCompatibilityFallback = !value.retryFromFailure;
    void this.withWorkLease(value, "retry", "retry", () => this.retryFromFailure(value)).catch((error) => {
      this.emitRuntime(value, "clear", retrySessionFile);
      this.emitError(value, error);
    }).finally(() => {
      // The private SDK fallback bypasses AgentSession._runAgentPrompt(), so it
      // cannot emit pi's authoritative idle event itself. Translate settlement
      // only after releasing the compatibility lease.
      if (usesCompatibilityFallback) this.handlePiEvent(value, { type: "agent_settled" });
      const lastMessage = Array.isArray(value.agent?.state?.messages) ? value.agent.state.messages.at(-1) : undefined;
      this.emitRuntime(value, "completed", retrySessionFile, isAssistantAbortedMessage(lastMessage));
    });
  }

  private openExtensionSession(sessionId: string) {
    const value = this.liveById.get(sessionId);
    if (!value) throw new SessionServiceError("Session is not currently open.", 404);
    return value;
  }
}
