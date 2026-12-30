import { defaultAppIdentity, type AppIdentity } from "../../server/shared/appIdentity.js";
import { parseSessionReference, sessionReferenceHref, type SessionReference } from "../../server/shared/sessionReference.js";

export type Role = "user" | "assistant" | "tool" | "system";

export type PiEvent = {
  type: string;
  [key: string]: any;
};

export type QueueMode = "steer" | "followUp";

export type SlashCommandSource = "web" | "extension" | "prompt" | "skill";

export type SlashCommand = {
  name: string;
  description?: string;
  source: SlashCommandSource;
  sourceInfo?: {
    path?: string;
    source?: string;
    scope?: string;
    origin?: string;
    baseDir?: string;
  };
};

export type FileAttachment = {
  type: "file";
  id: string;
  name: string;
  mediaType: string;
  bytes: number;
  path: string;
  contentUrl: string;
};

export type ReferenceAttachment = {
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
};

/** @deprecated Compatibility name for extension-provided reference attachments. */
export type ComposerContextAttachment = ReferenceAttachment;
export type QuoteReplyAttachment = {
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

export type MessageAttachment = FileAttachment | ReferenceAttachment | QuoteReplyAttachment;

export type PiWebModelSetting = {
  provider: string;
  id: string;
};

export type SessionModel = PiWebModelSetting & {
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
};

export type ContextUsage = {
  tokens?: number | null;
  contextWindow?: number | null;
  percent?: number | null;
};

export type SessionStats = {
  userMessages?: number;
  assistantMessages?: number;
  toolResults?: number;
  totalMessages?: number;
  /** Exact transcript-message count, excluding SDK branch metadata. */
  conversationMessages?: number;
  tokens?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    total?: number;
  };
  cost?: number;
  contextUsage?: ContextUsage | null;
};

export const defaultAccentColor = "#e2b15f";
export const defaultLoadingAnimation = "fireworks";

export type LoadingAnimation = "fireworks" | "glow" | "pulse";

export type PiWebSettings = {
  version: 1;
  identity: AppIdentity;
  appearance: {
    density: "comfortable" | "compact" | "minimal";
    accentColor: string;
    loadingAnimation: LoadingAnimation;
  };
  composer: {
    queueMode: QueueMode;
    expanded: boolean;
  };
  defaults: {
    model?: PiWebModelSetting;
    thinkingLevel?: string;
    sessionBucketColor?: SessionMarkerColorId;
    /** Opt in to pinning sessions created after this preference is saved. */
    pinNewSessions?: boolean;
  };
  /** The model for quick side tasks. Unset means each session's own model. */
  helper: {
    model?: PiWebModelSetting;
  };
  extensions?: Record<string, StoredExtensionSettings>;
};

// --- Extension-contributed settings (generic platform), client mirror ---
export type WebFieldType = "toggle" | "text" | "textarea" | "number" | "select" | "list";
export type WebSelectOption = { value: string; label?: string };
export type WebFieldDescriptor = {
  key: string;
  type: WebFieldType;
  label: string;
  description?: string;
  default?: unknown;
  required?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  options?: WebSelectOption[];
  optionsSource?: "models";
  optionsFromField?: string;
  itemFields?: WebFieldDescriptor[];
  minItems?: number;
  maxItems?: number;
  uniqueCaseInsensitive?: boolean;
};
export type WebSettingsSchema = {
  id: string;
  title: string;
  schemaVersion: number;
  fields: WebFieldDescriptor[];
  placement?: { page: "appearance" | "composer" | "notifications" | "new-sessions" | "buckets" };
  migrationError?: string;
};
export type StoredExtensionSettings = {
  schemaVersion: number;
  revision: number;
  values: Record<string, unknown>;
  backup?: { schemaVersion: number; values: Record<string, unknown> };
};
export type WebSettingsValidationError = { path: string; message: string };

export type AttachedImage = {
  type?: "file" | "reference" | "quote-reply";
  id?: string;
  name?: string;
  label?: string;
  title?: string;
  reference?: ReferenceAttachment["reference"];
  quote?: string;
  question?: string;
  source?: QuoteReplyAttachment["source"];
  data?: string;
  mimeType?: string;
  mediaType?: string;
  bytes?: number;
  path?: string;
  contentUrl?: string;
};

export type PinnedSession = { id: string; cwd?: string }; // legacy bootstrap/runtime projection
import { defaultLaneDefinitions, sessionLaneDefinitions, type SessionLaneId, type SessionLaneDefinition } from "../../server/shared/sessionLanes.js";
export type { SessionLaneId, SessionLaneDefinition } from "../../server/shared/sessionLanes.js";
export type SessionLaneEntry = { sessionId: string; lane: SessionLaneId; cwd?: string; since: string };
export type SessionNote = { sessionId: string; note: string; updatedAt: string };
export type SessionMarkerColorId = "blue" | "purple" | "yellow" | "red" | "green" | "orange" | "cyan" | "pink";
export type SessionMarkerColor = { id: SessionMarkerColorId; label: string };
export type SessionMarker = { sessionId: string; color: SessionMarkerColorId; updatedAt: string };
export type SessionUnreadState = { sessionId: string; unreadAt: string; updatedAt: string };
export type SessionOrigin = { sessionId: string; originSessionId: string; kind: string; updatedAt: string };
export type SessionUiState = {
  /** 5 from this version's server; 4 from one that has not been restarted yet. */
  version: 4 | 5;
  revision: number;
  initialized: boolean;
  laneDefinitions: SessionLaneDefinition[];
  lanes: SessionLaneEntry[];
  sessionNotes: SessionNote[];
  pinnedFolders: string[];
  favoriteFolders: string[];
  sessionMarkers: SessionMarker[];
  sessionUnreadStates: SessionUnreadState[];
  sessionOrigins: SessionOrigin[];
  selectedMarkerColor: SessionMarkerColorId;
  allowedMarkerColors: SessionMarkerColorId[];
  bucketLabels: Partial<Record<SessionMarkerColorId, string>>;
  bucketOrder: SessionMarkerColorId[];
};

export const sessionMarkerColors: SessionMarkerColor[] = [
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" },
  { id: "yellow", label: "Yellow" },
  { id: "red", label: "Red" },
  { id: "green", label: "Green" },
  { id: "orange", label: "Orange" },
  { id: "cyan", label: "Cyan" },
  { id: "pink", label: "Pink" },
];

export const defaultSessionUiState: SessionUiState = {
  version: 5,
  laneDefinitions: defaultLaneDefinitions(),
  revision: 0,
  initialized: false,
  lanes: [],
  sessionNotes: [],
  pinnedFolders: [],
  favoriteFolders: [],
  sessionMarkers: [],
  sessionUnreadStates: [],
  sessionOrigins: [],
  selectedMarkerColor: "blue",
  allowedMarkerColors: [],
  bucketLabels: {},
  bucketOrder: sessionMarkerColors.map((color) => color.id),
};

const markerColorIds = new Set<SessionMarkerColorId>(sessionMarkerColors.map((color) => color.id));
const legacyMarkerBucketToColor: Record<string, SessionMarkerColorId> = {
  later: "blue",
  review: "purple",
  waiting: "yellow",
  important: "red",
  green: "green",
};

const pinnedSessionsKey = "pi-web-pinned-sessions";
const sessionMarkersKey = "pi-web-session-markers";
const selectedMarkerColorKey = "pi-web-selected-session-marker-color";

export function normalizeMarkerColor(value: unknown): SessionMarkerColorId | undefined {
  return typeof value === "string" && markerColorIds.has(value as SessionMarkerColorId)
    ? value as SessionMarkerColorId
    : undefined;
}

export function normalizePinnedSessions(value: unknown): PinnedSession[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: PinnedSession[] = [];
  for (const item of value) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const cwd = typeof item?.cwd === "string" && item.cwd.trim() ? item.cwd.trim() : undefined;
    result.push({ id, ...(cwd ? { cwd } : {}) });
  }
  return result;
}

export function normalizeSessionLanes(value: unknown, definitions = defaultLaneDefinitions()): SessionLaneEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>(); const result: SessionLaneEntry[] = [];
  for (const item of value) {
    const sessionId = typeof item?.sessionId === "string" ? item.sessionId.trim() : "";
    const lane = item?.lane;
    if (!sessionId || seen.has(sessionId) || !definitions.some((entry) => entry.id === lane)) continue;
    seen.add(sessionId);
    const sinceDate = typeof item.since === "string" ? new Date(item.since) : new Date(NaN);
    const cwd = typeof item.cwd === "string" && item.cwd.trim() ? item.cwd.trim() : undefined;
    result.push({ sessionId, lane, ...(cwd ? { cwd } : {}), since: Number.isNaN(sinceDate.getTime()) ? new Date().toISOString() : sinceDate.toISOString() });
  }
  return result;
}

export function normalizePinnedFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    const cwd = typeof item === "string" ? item.trim() : "";
    if (!cwd || seen.has(cwd)) continue;
    seen.add(cwd);
    result.push(cwd);
  }
  return result;
}

export function normalizeSessionNotes(value: unknown): SessionNote[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: SessionNote[] = [];
  for (const item of value) {
    const sessionId = typeof item?.sessionId === "string" ? item.sessionId.trim() : "";
    const note = typeof item?.note === "string" ? item.note.trim() : "";
    if (!sessionId || !note || seen.has(sessionId)) continue;
    seen.add(sessionId);
    result.push({ sessionId, note, updatedAt: typeof item?.updatedAt === "string" && item.updatedAt.trim() ? item.updatedAt : new Date().toISOString() });
  }
  return result;
}

export function normalizeSessionMarkers(value: unknown): SessionMarker[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: SessionMarker[] = [];
  for (const item of value) {
    const sessionId = typeof item?.sessionId === "string" ? item.sessionId.trim() : "";
    const color = normalizeMarkerColor(item?.color) || (typeof item?.bucket === "string" ? legacyMarkerBucketToColor[item.bucket] : undefined);
    if (!sessionId || !color || seen.has(sessionId)) continue;
    seen.add(sessionId);
    result.push({ sessionId, color, updatedAt: typeof item?.updatedAt === "string" ? item.updatedAt : new Date().toISOString() });
  }
  return result;
}

export function normalizeSessionUnreadStates(value: unknown): SessionUnreadState[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: SessionUnreadState[] = [];
  for (const item of value) {
    const sessionId = typeof item?.sessionId === "string" ? item.sessionId.trim() : "";
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    const unreadAt = typeof item?.unreadAt === "string" && item.unreadAt.trim() ? item.unreadAt : new Date().toISOString();
    const updatedAt = typeof item?.updatedAt === "string" && item.updatedAt.trim() ? item.updatedAt : unreadAt;
    result.push({ sessionId, unreadAt, updatedAt });
  }
  return result;
}

export function normalizeBucketLabels(value: unknown): Partial<Record<SessionMarkerColorId, string>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Partial<Record<SessionMarkerColorId, string>> = {};
  for (const [key, rawLabel] of Object.entries(value)) {
    const color = normalizeMarkerColor(key);
    const label = typeof rawLabel === "string" ? rawLabel.trim().slice(0, 40) : "";
    if (color && label) result[color] = label;
  }
  return result;
}

export function normalizeMarkerColors(value: unknown): SessionMarkerColorId[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<SessionMarkerColorId>();
  const result: SessionMarkerColorId[] = [];
  for (const item of value) {
    const color = normalizeMarkerColor(item);
    if (!color || seen.has(color)) continue;
    seen.add(color);
    result.push(color);
  }
  return result;
}

/** Normalize a persisted bucket order into a complete stable-ID permutation. */
export function normalizeBucketOrder(value: unknown): SessionMarkerColorId[] {
  const ordered = normalizeMarkerColors(value);
  const seen = new Set(ordered);
  return [...ordered, ...sessionMarkerColors.map((color) => color.id).filter((color) => !seen.has(color))];
}

export function orderedSessionMarkerColors(order: unknown): SessionMarkerColor[] {
  const byId = new Map(sessionMarkerColors.map((color) => [color.id, color]));
  return normalizeBucketOrder(order).map((id) => byId.get(id)!);
}

export function normalizeSessionOrigins(value: unknown): SessionOrigin[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: SessionOrigin[] = [];
  for (const item of value) {
    const sessionId = typeof item?.sessionId === "string" ? item.sessionId.trim() : "";
    const originSessionId = typeof item?.originSessionId === "string" ? item.originSessionId.trim() : "";
    if (!sessionId || !originSessionId || sessionId === originSessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    const kind = typeof item?.kind === "string" && item.kind.trim() ? item.kind.trim() : "spawn";
    result.push({ sessionId, originSessionId, kind, updatedAt: typeof item?.updatedAt === "string" ? item.updatedAt : new Date().toISOString() });
  }
  return result;
}

export function normalizeSessionUiState(value: unknown): SessionUiState {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const legacy = normalizePinnedSessions(raw.pinnedSessions);
  const laneDefinitions = sessionLaneDefinitions(raw.laneDefinitions ?? defaultLaneDefinitions());
  const lanes = normalizeSessionLanes(raw.lanes, laneDefinitions);
  const sessionNotes = normalizeSessionNotes(raw.sessionNotes);
  const migratedLaneNotes = normalizeSessionNotes(Array.isArray(raw.lanes) ? raw.lanes : []);
  const noteIds = new Set(sessionNotes.map((item) => item.sessionId));
  return {
    version: raw.version === 3 || raw.version === 4 ? 4 : 5,
    laneDefinitions,
    revision: typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    initialized: raw.initialized === true,
    // Pins from before windows existed go to the starter window they became, or to the first window if that one is gone.
    lanes: lanes.length ? lanes : legacy.map((item) => ({ sessionId: item.id, lane: laneDefinitions.some((entry) => entry.id === "pinned") ? "pinned" : laneDefinitions[0].id, ...(item.cwd ? { cwd: item.cwd } : {}), since: new Date().toISOString() })),
    sessionNotes: [...sessionNotes, ...migratedLaneNotes.filter((item) => !noteIds.has(item.sessionId))],
    pinnedFolders: normalizePinnedFolders(raw.pinnedFolders),
    favoriteFolders: normalizePinnedFolders(raw.favoriteFolders),
    sessionMarkers: normalizeSessionMarkers(raw.sessionMarkers),
    sessionUnreadStates: normalizeSessionUnreadStates(raw.sessionUnreadStates),
    sessionOrigins: normalizeSessionOrigins(raw.sessionOrigins),
    selectedMarkerColor: normalizeMarkerColor(raw.selectedMarkerColor) || defaultSessionUiState.selectedMarkerColor,
    allowedMarkerColors: normalizeMarkerColors(raw.allowedMarkerColors),
    bucketLabels: normalizeBucketLabels(raw.bucketLabels),
    bucketOrder: normalizeBucketOrder(raw.bucketOrder),
  };
}

export type SessionUiStateResponse = { ok: boolean; status?: number; sessionUiState?: unknown };

/** A committed create/delete/clear can carry an optional preferences-write failure. */
export function sessionUiMutationWarning(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const response = value as Record<string, unknown>;
  if (response.ok !== true) return undefined;
  const state = response.state;
  const sessionId = state && typeof state === "object" && !Array.isArray(state)
    ? (state as Record<string, unknown>).sessionId : undefined;
  const committedId = response.sessionId ?? response.id ?? sessionId;
  if (typeof committedId !== "string" || !committedId.trim()) return undefined;
  const warning = response.sessionUiStateWarning;
  return typeof warning === "string" && warning.trim() ? warning.trim().slice(0, 240) : undefined;
}

/** Only an explicit server availability marker is authoritative; omission alone is not first-run state. */
export function sessionUiUnavailableWarning(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const response = value as Record<string, unknown>;
  if (response.sessionUiStateAvailability !== "unavailable") return undefined;
  const warning = response.sessionUiStateWarning;
  return typeof warning === "string" && warning.trim()
    ? warning.trim().slice(0, 240)
    : "Session preferences are unavailable. Chat remains available; preferences are read-only until reload.";
}

/** Parse authoritative v5 or v4 (or starter-only v3) snapshots; local legacy normalization is separate. */
export function parseSessionUiStateSnapshot(value: unknown): SessionUiState | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if ((raw.version !== 3 && raw.version !== 4 && raw.version !== 5) || !Number.isSafeInteger(raw.revision) || (raw.revision as number) < 0 || typeof raw.initialized !== "boolean") return undefined;
  const record = (entry: unknown): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry);
  const nonempty = (entry: unknown) => typeof entry === "string" && entry.trim().length > 0;
  // The backend normalizes all five timestamp-bearing entry kinds before GET/SSE.
  const timestamp = (entry: unknown) => typeof entry === "string" && Number.isFinite(Date.parse(entry));
  const entries = (name: string, valid: (entry: Record<string, unknown>) => boolean) =>
    Array.isArray(raw[name]) && raw[name].every((entry: unknown) => record(entry) && valid(entry))
    && new Set(raw[name].map((entry: { sessionId: string }) => entry.sessionId)).size === raw[name].length;
  const strings = (name: string) => Array.isArray(raw[name]) && raw[name].every(nonempty) && new Set(raw[name]).size === raw[name].length;
  let definitions: SessionLaneDefinition[];
  try { definitions = sessionLaneDefinitions(raw.version === 3 ? defaultLaneDefinitions() : raw.laneDefinitions); } catch { return undefined; }
  if (!entries("lanes", (entry) => nonempty(entry.sessionId) && definitions.some((lane) => lane.id === entry.lane)
    && timestamp(entry.since)
    && (entry.cwd === undefined || nonempty(entry.cwd)))
    || !entries("sessionNotes", (entry) => nonempty(entry.sessionId) && nonempty(entry.note) && timestamp(entry.updatedAt))
    || !entries("sessionMarkers", (entry) => nonempty(entry.sessionId) && Boolean(normalizeMarkerColor(entry.color)) && timestamp(entry.updatedAt))
    || !entries("sessionUnreadStates", (entry) => nonempty(entry.sessionId) && timestamp(entry.unreadAt) && timestamp(entry.updatedAt))
    || !entries("sessionOrigins", (entry) => nonempty(entry.sessionId) && nonempty(entry.originSessionId)
      && entry.sessionId !== entry.originSessionId && nonempty(entry.kind) && timestamp(entry.updatedAt))
    || !strings("pinnedFolders") || !strings("favoriteFolders") || !strings("allowedMarkerColors")
    || !(raw.allowedMarkerColors as string[]).every((color) => normalizeMarkerColor(color))
    || !normalizeMarkerColor(raw.selectedMarkerColor)
    || !record(raw.bucketLabels) || !Object.entries(raw.bucketLabels).every(([color, label]) => normalizeMarkerColor(color) && typeof label === "string")
    || !strings("bucketOrder") || (raw.bucketOrder as string[]).length !== sessionMarkerColors.length
    || !(raw.bucketOrder as string[]).every((color) => normalizeMarkerColor(color))) return undefined;
  return normalizeSessionUiState({ ...raw, laneDefinitions: definitions });
}

export function sessionUiStateFromResponse(response: SessionUiStateResponse): SessionUiState | undefined {
  if (!response.ok || response.status !== undefined && (response.status < 200 || response.status >= 300)) return undefined;
  return parseSessionUiStateSnapshot(response.sessionUiState);
}

export function hasAnySessionUiState(value: SessionUiState) {
  return value.laneDefinitions.length > defaultSessionUiState.laneDefinitions.length
    || value.lanes.length > 0
    || value.sessionNotes.length > 0
    || value.pinnedFolders.length > 0
    || value.favoriteFolders.length > 0
    || value.sessionMarkers.length > 0
    || value.sessionUnreadStates.length > 0
    || value.sessionOrigins.length > 0
    || value.allowedMarkerColors.length > 0
    || Object.keys(value.bucketLabels).length > 0
    || value.bucketOrder.some((id, index) => id !== defaultSessionUiState.bucketOrder[index])
    || value.selectedMarkerColor !== defaultSessionUiState.selectedMarkerColor;
}

export function shouldMigrateLocalUiState(response: SessionUiStateResponse, localState: SessionUiState) {
  const serverState = sessionUiStateFromResponse(response);
  return serverState?.initialized === false && serverState.revision === 0 && hasAnySessionUiState(localState);
}

export function readLegacyPinnedSessions(): PinnedSession[] {
  try {
    return normalizePinnedSessions(JSON.parse(localStorage.getItem(pinnedSessionsKey) || "[]"));
  } catch { return []; }
}

export function readLegacySessionMarkers(): SessionMarker[] {
  try {
    return normalizeSessionMarkers(JSON.parse(localStorage.getItem(sessionMarkersKey) || "[]"));
  } catch { return []; }
}

export function readLegacySelectedMarkerColor(): SessionMarkerColorId | undefined {
  return normalizeMarkerColor(localStorage.getItem(selectedMarkerColorKey));
}

export type SessionRuntimeState = {
  loaded: boolean;
  isRunning: boolean;
  isStreaming: boolean;
  isRetrying: boolean;
  isCompacting: boolean;
  startedAt?: string;
  lastActivityAt?: string;
  pendingMessageCount: number;
  model?: SessionModel;
};

export type SessionInfo = {
  harnessId?: string;
  id: string;
  name?: string;
  firstMessage?: string;
  /** Decided by the server. The client shows it and never works a title out from `name` or `firstMessage`. */
  title?: string;
  created: string;
  modified: string;
  messageCount?: number;
  cwd?: string;
  isCurrent: boolean;
  runtime?: SessionRuntimeState;
  unread?: boolean;
  unreadAt?: string;
};

export type SessionRecord = Partial<Omit<SessionInfo, "id">> & { id: string };

export type HarnessCapabilities = {
  harness: string;
  executionPhases?: boolean;
  modelPreparation?: boolean;
  modelScopedThinking?: boolean;
  models?: boolean;
  attachments?: boolean;
  context?: boolean;
  interactionChoices?: boolean;
  approvalModes?: boolean;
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
};

export type ApprovalModeState = {
  revision: string;
  current?: string;
  pending?: string;
  choices: { id: string; label: string; description: string }[];
  timing: 'immediate' | 'next-turn';
  sandbox?: string;
  reviewer?: string;
};

export type SessionQueueState = {
  steering: string[];
  followUp: string[];
};

/** Canonical client-side projection for one session, whether active or backgrounded. */
export type SessionViewState = SessionRecord & {
  isCreationDraft?: boolean;
  modelSelectionInvalid?: boolean;
  creationLocked?: boolean;
  creationSubmission?: { id: string; status: 'pending' | 'accepted' };
  creationRevision?: number;
  activeExecution?: { id: string };
  snapshotLoaded?: boolean;
  sessionFile?: string;
  model?: SessionModel;
  /** Session-local selection awaiting native turn acceptance; model remains observed. */
  pendingModel?: SessionModel | null;
  approvalMode?: ApprovalModeState | null;
  thinkingLevel?: string;
  thinkingLevels?: string[];
  capabilities?: HarnessCapabilities;
  stats?: SessionStats;
  queue?: SessionQueueState;
  webContributions?: unknown;
};

export type AppState = {
  currentModelKey: string;
  currentModelDisplay: string;
  currentThinkingLevel: string;
  currentSessionId: string;
  mainView: MainView;
  currentCwd: string;
  currentSessionTitle: string;
  statusTitleEditing: boolean;
  wsHasOpened: boolean;
  wsDisconnected: boolean;
  initialSyncComplete: boolean;
  lastRealtimeSeq: number;
  reconnectNoticeTimer: number | undefined;
  connectionLostTimer: number | undefined;
  reconnectedClearTimer: number | undefined;
  /** The sessions shown as tabs: those kept in the window in front. Seeded from pins saved before windows existed. */
  frontWindowSessions: PinnedSession[];
  laneDefinitions: SessionLaneDefinition[];
  lanes: SessionLaneEntry[];
  sessionNotes: SessionNote[];
  sessionsById: Record<string, SessionViewState>;
  pinnedFolders: string[];
  favoriteFolders: string[];
  sessionMarkers: SessionMarker[];
  sessionUnreadStates: SessionUnreadState[];
  sessionOrigins: SessionOrigin[];
  /** Generic extension-declared, currently outstanding session dependencies by parent. */
  settlementDependencies: Record<string, string[]>;
  selectedMarkerColor: SessionMarkerColorId;
  bucketLabels: Partial<Record<SessionMarkerColorId, string>>;
  bucketOrder: SessionMarkerColorId[];
  collapsedSessionFolders: Set<string>;
  expandedSessionFolders: Set<string>;
  expandedWorkerBranches: Set<string>;
  queueMode: QueueMode;
  attachedImages: FileAttachment[];
  editorExpanded: boolean;
  settings: PiWebSettings;
  webSettingsSchemas: WebSettingsSchema[];
};

export const reconnectDelayMs = 1500;
export const reconnectNoticeDelayMs = 2500;
export const connectionLostDelayMs = 15000;
export const sessionFolderPreviewLimit = 8;

export const defaultPiWebSettings: PiWebSettings = {
  version: 1,
  identity: structuredClone(defaultAppIdentity),
  appearance: { density: "comfortable", accentColor: defaultAccentColor, loadingAnimation: defaultLoadingAnimation },
  composer: { queueMode: "steer", expanded: false },
  defaults: {},
  helper: {},
};

const collapsedFoldersStorageKey = "pi-web-collapsed-session-folders";
const expandedWorkerBranchesStorageKey = "pi-web-expanded-worker-branches";
const sessionIdUrlParam = "sessionId";
const sessionIdHistoryStateKey = "piWebSessionId";
const mainViewHistoryStateKey = "piWebMainView";

/** A return reference is not an active/open conversation. */
export type MainView = { kind: "conversation" } | { kind: "overview"; returnSessionId: string };

const sessionScopedHistoryStateKeys = ["piWebArtifactView", "piWebWorkspaceView"] as const;

export type SessionCitation = SessionReference;

export function readActiveSessionIdFromUrl() {
  return new URLSearchParams(location.search).get(sessionIdUrlParam) || "";
}

export function readSessionCitationFromUrl(): SessionCitation | undefined {
  return parseSessionReference(location.href, location.origin) || undefined;
}

/** Parse only canonical, same-origin session links rendered in Markdown. */
export function sessionCitationFromHref(href: string): SessionCitation | undefined {
  return parseSessionReference(href, location.origin) || undefined;
}

export function sessionCitationHref(reference: SessionCitation) {
  return sessionReferenceHref(reference);
}

export function absoluteSessionCitationHref(reference: SessionCitation) {
  return new URL(sessionCitationHref(reference), location.origin).href;
}

function objectHistoryState(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function readActiveSessionIdFromHistoryState(value: unknown = history.state): string | undefined {
  const sessionId = objectHistoryState(value)[sessionIdHistoryStateKey];
  return typeof sessionId === "string" ? sessionId : undefined;
}

/** Old entries are conversations. A stale overview record must not mask a fresh deep link. */
export function readMainViewFromHistoryState(value: unknown = history.state, href = location.href): MainView {
  const record = objectHistoryState(value);
  const candidate = objectHistoryState(record[mainViewHistoryStateKey]);
  if (candidate.kind !== "overview" || typeof candidate.returnSessionId !== "string") return { kind: "conversation" };
  const returnSessionId = candidate.returnSessionId;
  if (returnSessionId !== returnSessionId.trim()
    || record[sessionIdHistoryStateKey] !== returnSessionId
    || (new URL(href).searchParams.get(sessionIdUrlParam) || "") !== returnSessionId) return { kind: "conversation" };
  return { kind: "overview", returnSessionId };
}

/** Overview uses the same navigation entry as panels/artifacts, without owning their keys. */
export function writeOverviewToHistory(returnSessionId: string, mode: "push" | "replace" = "push") {
  const url = new URL(location.href);
  if (readActiveSessionIdFromUrl() !== returnSessionId) url.searchParams.delete("entryId");
  if (returnSessionId) url.searchParams.set(sessionIdUrlParam, returnSessionId);
  else url.searchParams.delete(sessionIdUrlParam);
  const view: MainView = { kind: "overview", returnSessionId };
  const nextState: Record<string, unknown> = {
    ...objectHistoryState(history.state),
    [sessionIdHistoryStateKey]: returnSessionId,
    [mainViewHistoryStateKey]: view,
  };
  if (historySessionReference() !== returnSessionId) for (const key of sessionScopedHistoryStateKeys) delete nextState[key];
  history[mode === "replace" ? "replaceState" : "pushState"](nextState, "", url.toString());
}

export function syncActiveSessionIdHistoryState(sessionId: string) {
  if (readActiveSessionIdFromHistoryState() === sessionId) return;
  history.replaceState({ ...objectHistoryState(history.state), [sessionIdHistoryStateKey]: sessionId }, "");
}

function historySessionReference() {
  return readActiveSessionIdFromUrl() || readActiveSessionIdFromHistoryState() || "";
}

function writeSessionUrl(url: URL, sessionId: string, mode: "push" | "replace", citationNavigation = false, forceHistoryEntry = false) {
  const sameUrl = url.href === location.href;
  if (sameUrl && !forceHistoryEntry && readMainViewFromHistoryState().kind === "conversation") {
    syncActiveSessionIdHistoryState(sessionId);
    return;
  }
  const nextState: Record<string, unknown> = {
    ...objectHistoryState(history.state),
    [sessionIdHistoryStateKey]: sessionId,
    [mainViewHistoryStateKey]: { kind: "conversation" } satisfies MainView,
  };
  if (historySessionReference() !== sessionId || (citationNavigation && !sameUrl)) {
    for (const key of sessionScopedHistoryStateKeys) delete nextState[key];
  }
  history[mode === "replace" ? "replaceState" : "pushState"](nextState, "", url.toString());
}

export function writeActiveSessionIdToUrl(sessionId: string, mode: "push" | "replace" = "push", forceHistoryEntry = false) {
  const url = new URL(location.href);
  if (sessionId) url.searchParams.set(sessionIdUrlParam, sessionId);
  else url.searchParams.delete(sessionIdUrlParam);
  url.searchParams.delete("entryId");
  writeSessionUrl(url, sessionId, mode, false, forceHistoryEntry);
}

/** Citation navigation intentionally drops incidental token and panel query state. */
export function writeSessionCitationToUrl(reference: SessionCitation, mode: "push" | "replace" = "push") {
  writeSessionUrl(new URL(sessionCitationHref(reference), location.origin), reference.sessionId, mode, true);
}

function readCollapsedSessionFolders() {
  try {
    const raw = JSON.parse(localStorage.getItem(collapsedFoldersStorageKey) || "[]");
    return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

export function persistCollapsedSessionFolders(folders: Set<string>) {
  localStorage.setItem(collapsedFoldersStorageKey, JSON.stringify(Array.from(folders)));
}

function readExpandedWorkerBranches() {
  try {
    const raw = JSON.parse(localStorage.getItem(expandedWorkerBranchesStorageKey) || "[]");
    return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string" && value.length > 0) : [];
  } catch {
    return [];
  }
}

export function persistExpandedWorkerBranches(sessionIds: Set<string>) {
  localStorage.setItem(expandedWorkerBranchesStorageKey, JSON.stringify(Array.from(sessionIds)));
}

export function createAppState(): AppState {
  const mainView: MainView = typeof history === "undefined" ? { kind: "conversation" } : readMainViewFromHistoryState();
  return {
    currentModelKey: "",
    currentModelDisplay: "",
    currentThinkingLevel: "off",
    currentSessionId: mainView.kind === "overview" ? "" : readActiveSessionIdFromUrl(),
    mainView,
    currentCwd: "",
    currentSessionTitle: "New session",
    statusTitleEditing: false,
    wsHasOpened: false,
    wsDisconnected: false,
    initialSyncComplete: false,
    lastRealtimeSeq: 0,
    reconnectNoticeTimer: undefined,
    connectionLostTimer: undefined,
    reconnectedClearTimer: undefined,
    frontWindowSessions: readLegacyPinnedSessions(),
    laneDefinitions: defaultLaneDefinitions(),
    lanes: readLegacyPinnedSessions().map((item) => ({ sessionId: item.id, lane: "pinned" as const, ...(item.cwd ? { cwd: item.cwd } : {}), since: new Date().toISOString() })),
    sessionNotes: [],
    sessionsById: {},
    pinnedFolders: [],
    favoriteFolders: [],
    sessionMarkers: readLegacySessionMarkers(),
    sessionUnreadStates: [],
    sessionOrigins: [],
    settlementDependencies: {},
    selectedMarkerColor: readLegacySelectedMarkerColor() || defaultSessionUiState.selectedMarkerColor,
    bucketLabels: {},
    bucketOrder: [...defaultSessionUiState.bucketOrder],
    collapsedSessionFolders: new Set(readCollapsedSessionFolders()),
    expandedSessionFolders: new Set(),
    expandedWorkerBranches: new Set(readExpandedWorkerBranches()),
    queueMode: "steer",
    attachedImages: [],
    editorExpanded: defaultPiWebSettings.composer.expanded,
    settings: defaultPiWebSettings,
    webSettingsSchemas: [],
  };
}
