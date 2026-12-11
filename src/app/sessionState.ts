import type {
  AppState,
  SessionInfo,
  SessionRuntimeState,
  SessionStats,
  SessionViewState,
} from "./types.js";

export const stoppedSessionRuntime: Readonly<SessionRuntimeState> = Object.freeze({
  loaded: false,
  isRunning: false,
  isStreaming: false,
  isRetrying: false,
  isCompacting: false,
  pendingMessageCount: 0,
});

export type SessionRuntimePatch = Partial<SessionRuntimeState>;

export type RuntimeActivityUpdate =
  | { kind: "sync" }
  | { kind: "start"; label?: string; startedAt?: string; lastActivityAt?: string }
  | { kind: "progress"; label?: string; lastActivityAt?: string }
  | { kind: "end" }
  | { kind: "preserve" };

export type SessionRuntimeTransition = {
  sessionId: string;
  previous: SessionRuntimeState;
  next: SessionRuntimeState;
  isActive: boolean;
};

export type ApplySessionSnapshotOptions = {
  activate?: boolean;
  activity?: RuntimeActivityUpdate;
  request?: SessionSnapshotRequest;
};

export type SessionStateController = {
  activate: (sessionId: string) => void;
  captureSnapshotRequest: (sessionId?: string) => SessionSnapshotRequest;
  applySnapshot: (value: unknown, options?: ApplySessionSnapshotOptions) => SessionViewState | undefined;
  mergeSessionInfo: (session: SessionInfo, request?: SessionSnapshotRequest) => SessionViewState | undefined;
  patchRuntime: (sessionId: string, patch: SessionRuntimePatch, activity?: RuntimeActivityUpdate) => SessionRuntimeTransition;
  replaceRuntime: (sessionId: string, runtime: SessionRuntimePatch, activity?: RuntimeActivityUpdate) => SessionRuntimeTransition;
  updateStats: (sessionId: string, stats?: SessionStats | null) => void;
  remove: (sessionId: string) => void;
};

// Ephemeral authority only: no AppState/view/DTO properties or wire/storage fields.
type ViewAuthority = { localRevision: bigint; lastHttpOrder: bigint };
type Bookkeeping = { nextHttpOrder: bigint; views: WeakMap<SessionViewState, ViewAuthority> };
const bookkeeping = new WeakMap<AppState, Bookkeeping>();
const requestCapture = Symbol("session snapshot request");
export type SessionSnapshotRequest = {
  readonly [requestCapture]: {
    readonly state: AppState;
    readonly owner?: string;
    readonly order: bigint;
    readonly known: ReadonlyMap<string, { authority: ViewAuthority; revision: bigint }>;
  };
};

function authorityState(state: AppState): Bookkeeping {
  let value = bookkeeping.get(state);
  if (!value) { value = { nextHttpOrder: 0n, views: new WeakMap() }; bookkeeping.set(state, value); }
  return value;
}

function viewAuthority(state: AppState, view: SessionViewState): ViewAuthority {
  const { views } = authorityState(state);
  let value = views.get(view);
  if (!value) { value = { localRevision: 0n, lastHttpOrder: 0n }; views.set(view, value); }
  return value;
}

function commitView(state: AppState, sessionId: string, next: SessionViewState, authority?: ViewAuthority) {
  const previous = state.sessionsById[sessionId];
  authorityState(state).views.set(next, authority || viewAuthority(state, previous || next));
  state.sessionsById[sessionId] = next;
}

/** Capture once BEFORE the HTTP request, never while interpreting its result. */
export function captureSessionSnapshotRequest(state: AppState, sessionId?: string): SessionSnapshotRequest {
  const owner = optionalString(sessionId);
  const known = new Map<string, { authority: ViewAuthority; revision: bigint }>();
  const views = owner ? [state.sessionsById[owner]] : Object.values(state.sessionsById);
  for (const view of views) {
    if (!view) continue;
    const authority = viewAuthority(state, view);
    known.set(view.id, { authority, revision: authority.localRevision });
  }
  return { [requestCapture]: { state, owner, order: ++authorityState(state).nextHttpOrder, known } };
}

/** The captured request argument, not the currently active owner at receipt. */
export function snapshotRequestOwner(request?: SessionSnapshotRequest): string | undefined {
  return request?.[requestCapture]?.owner;
}

type SnapshotTarget = { sessionId: string; authority: ViewAuthority; eligible: boolean; order?: bigint };
function snapshotTarget(state: AppState, suppliedId: string | undefined, fallback: string, request?: SessionSnapshotRequest): SnapshotTarget | undefined {
  const capture = request?.[requestCapture];
  // Invalid/foreign tickets fail closed, never becoming local authority.
  if (request !== undefined && (!capture || capture.state !== state)) return undefined;
  if (capture?.owner && suppliedId && suppliedId !== capture.owner) return undefined;
  const sessionId = suppliedId || (capture ? capture.owner : fallback);
  if (!sessionId) return undefined;
  const current = state.sessionsById[sessionId];
  const known = capture?.known.get(sessionId);
  const authority = current ? viewAuthority(state, current) : { localRevision: 0n, lastHttpOrder: 0n };
  // Refuse the ENTIRE obsolete known lifetime, including metadata resurrection.
  if (known && (!current || known.authority !== authority)) return undefined;
  return {
    sessionId, authority, order: capture?.order,
    eligible: !capture || (authority.localRevision === (known?.revision ?? 0n) && capture.order >= authority.lastHttpOrder),
  };
}

function appliedFacet(target: SnapshotTarget) {
  if (target.order === undefined) target.authority.localRevision++;
  else target.authority.lastHttpOrder = target.order;
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function hasOwn(value: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function stringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function runtimeFromRecord(value: Record<string, unknown>, fallback: SessionRuntimeState): SessionRuntimeState {
  const has = (key: string) => hasOwn(value, key);
  const isStreaming = has("isStreaming") ? Boolean(value.isStreaming) : fallback.isStreaming;
  const isRetrying = has("isRetrying") ? Boolean(value.isRetrying) : fallback.isRetrying;
  const isCompacting = has("isCompacting") ? Boolean(value.isCompacting) : fallback.isCompacting;
  const runtimeFlagChanged = has("isStreaming") || has("isRetrying") || has("isCompacting");
  const explicitlyRunning = has("isRunning") ? Boolean(value.isRunning) : runtimeFlagChanged ? false : fallback.isRunning;
  const next: SessionRuntimeState = {
    loaded: has("loaded") ? Boolean(value.loaded) : fallback.loaded,
    isRunning: explicitlyRunning || isStreaming || isRetrying || isCompacting,
    isStreaming,
    isRetrying,
    isCompacting,
    pendingMessageCount: has("pendingMessageCount") && Number.isFinite(Number(value.pendingMessageCount))
      ? Number(value.pendingMessageCount)
      : fallback.pendingMessageCount,
    ...(has("startedAt") ? { startedAt: optionalString(value.startedAt) } : fallback.startedAt ? { startedAt: fallback.startedAt } : {}),
    ...(has("lastActivityAt") ? { lastActivityAt: optionalString(value.lastActivityAt) } : fallback.lastActivityAt ? { lastActivityAt: fallback.lastActivityAt } : {}),
    ...(has("model") ? { model: recordValue(value.model) as SessionRuntimeState["model"] } : fallback.model ? { model: fallback.model } : {}),
  };
  if (!next.isRunning) {
    delete next.startedAt;
    delete next.lastActivityAt;
  }
  return next;
}

export function normalizeSessionRuntime(value: unknown): SessionRuntimeState {
  return runtimeFromRecord(recordValue(value) || {}, stoppedSessionRuntime as SessionRuntimeState);
}

export function mergeSessionRuntime(previous: SessionRuntimeState | undefined, patch: SessionRuntimePatch): SessionRuntimeState {
  return runtimeFromRecord(patch as Record<string, unknown>, previous || stoppedSessionRuntime as SessionRuntimeState);
}

export function activeSessionState(state: AppState): SessionViewState | undefined {
  return state.currentSessionId ? state.sessionsById[state.currentSessionId] : undefined;
}

export function sessionRuntime(state: AppState, sessionId = state.currentSessionId): SessionRuntimeState {
  return sessionId && state.sessionsById[sessionId]?.runtime
    ? state.sessionsById[sessionId].runtime
    : stoppedSessionRuntime as SessionRuntimeState;
}

export function activeSessionStats(state: AppState): SessionStats | undefined {
  return activeSessionState(state)?.stats;
}

export function selectSession(state: AppState, sessionId: string) {
  const previousId = state.currentSessionId;
  if (previousId && state.sessionsById[previousId]) {
    commitView(state, previousId, { ...state.sessionsById[previousId], isCurrent: false });
  }
  state.currentSessionId = sessionId;
  if (!sessionId) return undefined;
  const current = { ...(state.sessionsById[sessionId] || { id: sessionId }), isCurrent: true };
  commitView(state, sessionId, current);
  return current;
}

function snapshotRuntime(data: Record<string, unknown>): SessionRuntimeState | undefined {
  const nested = recordValue(data.runtime);
  const hasTopLevelRuntime = ["isStreaming", "isRetrying", "isCompacting", "runtimeStartedAt", "runtimeLastActivityAt"]
    .some((key) => hasOwn(data, key));
  if (!nested && !hasTopLevelRuntime) return undefined;

  const source: Record<string, unknown> = { ...(nested || {}) };
  for (const key of ["isStreaming", "isRetrying", "isCompacting"] as const) {
    if (hasOwn(data, key)) source[key] = data[key];
  }
  if (hasOwn(data, "runtimeStartedAt")) source.startedAt = data.runtimeStartedAt;
  if (hasOwn(data, "runtimeLastActivityAt")) source.lastActivityAt = data.runtimeLastActivityAt;
  if (!hasOwn(source, "loaded")) source.loaded = true;
  return normalizeSessionRuntime(source);
}

export function reduceSessionSnapshot(state: AppState, value: unknown, fallbackSessionId = state.currentSessionId, request?: SessionSnapshotRequest): SessionViewState | undefined {
  const data = recordValue(value);
  if (!data) return undefined;
  const target = snapshotTarget(state, optionalString(data.sessionId), fallbackSessionId, request);
  if (!target) return undefined;
  const { sessionId } = target;

  const previous = state.sessionsById[sessionId] || { id: sessionId };
  const next: SessionViewState = { ...previous, id: sessionId };
  const runtime = snapshotRuntime(data);
  const completeSnapshot = ["stats", "isStreaming", "isRetrying", "isCompacting"]
    .every((key) => hasOwn(data, key));

  if (hasOwn(data, "sessionFile")) next.sessionFile = optionalString(data.sessionFile);
  if (hasOwn(data, "sessionName")) next.name = optionalString(data.sessionName);
  else if (completeSnapshot && hasOwn(data, "sessionTitle")) next.name = undefined;
  if (hasOwn(data, "sessionTitle")) next.title = optionalString(data.sessionTitle) || "New session";
  if (hasOwn(data, "cwd") && typeof data.cwd === "string") next.cwd = data.cwd;
  if (hasOwn(data, "model")) next.model = recordValue(data.model) as SessionViewState["model"];
  else if (completeSnapshot) next.model = undefined;
  if (hasOwn(data, "thinkingLevel")) next.thinkingLevel = optionalString(data.thinkingLevel) || "off";
  if (hasOwn(data, "thinkingLevels")) next.thinkingLevels = stringArray(data.thinkingLevels);
  if (hasOwn(data, "capabilities")) next.capabilities = recordValue(data.capabilities) as SessionViewState["capabilities"];
  if (hasOwn(data, "stats")) next.stats = recordValue(data.stats) as SessionStats | undefined;
  // Gate runtime AND pending queues, including implicit full-snapshot empty
  // queues. Metadata/completeness deliberately see the original unstripped DTO.
  if (target.eligible && (runtime || hasOwn(data, "queue") || completeSnapshot)) {
    if (hasOwn(data, "queue")) {
      const queue = recordValue(data.queue);
      next.queue = { steering: stringArray(queue?.steering), followUp: stringArray(queue?.followUp) };
    } else if (completeSnapshot) {
      next.queue = { steering: [], followUp: [] };
    }
    if (runtime) next.runtime = runtime;
    appliedFacet(target);
  }
  for (const key of ["webContributions"] as const) {
    if (hasOwn(data, key)) next[key] = data[key];
  }
  if (completeSnapshot) next.snapshotLoaded = true;

  commitView(state, sessionId, next, target.authority);
  return next;
}

export function mergeSessionInfo(state: AppState, session: SessionInfo, request?: SessionSnapshotRequest): SessionViewState | undefined {
  const target = snapshotTarget(state, session.id, session.id, request);
  if (!target) return undefined;
  const previous = state.sessionsById[session.id] || { id: session.id };
  const next: SessionViewState = { ...previous, ...session, runtime: previous.runtime };
  if (target.eligible && session.runtime) {
    next.runtime = normalizeSessionRuntime(session.runtime);
    appliedFacet(target);
  }
  commitView(state, session.id, next, target.authority);
  return next;
}

export function patchSessionRuntime(state: AppState, sessionId: string, patch: SessionRuntimePatch): SessionRuntimeTransition {
  const previous = sessionRuntime(state, sessionId);
  const next = mergeSessionRuntime(previous, patch);
  const session = state.sessionsById[sessionId] || { id: sessionId };
  const authority = viewAuthority(state, session);
  authority.localRevision++;
  commitView(state, sessionId, { ...session, runtime: next }, authority);
  return { sessionId, previous, next, isActive: sessionId === state.currentSessionId };
}

export function replaceSessionRuntime(state: AppState, sessionId: string, runtime: SessionRuntimePatch): SessionRuntimeTransition {
  const previous = sessionRuntime(state, sessionId);
  const next = normalizeSessionRuntime(runtime);
  const session = state.sessionsById[sessionId] || { id: sessionId };
  const authority = viewAuthority(state, session);
  authority.localRevision++;
  commitView(state, sessionId, { ...session, runtime: next }, authority);
  return { sessionId, previous, next, isActive: sessionId === state.currentSessionId };
}

export function setSessionStats(state: AppState, sessionId: string, stats?: SessionStats | null) {
  const session = state.sessionsById[sessionId] || { id: sessionId };
  commitView(state, sessionId, { ...session, stats: stats || undefined });
}

export function removeSessionState(state: AppState, sessionId: string) {
  delete state.sessionsById[sessionId];
}
