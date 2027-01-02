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

// Ephemeral per-session authority; canonical copies preserve lifetime, while
// unexpected replacements invalidate captures. Independent AppStates stay isolated.
type ViewAuthority = { view: SessionViewState | undefined; lifetime: number; localRevision: number; lastHttpOrder: number };
type Bookkeeping = { nextHttpOrder: number; nextLifetime: number; sessions: Map<string, ViewAuthority> };
const bookkeeping = new WeakMap<AppState, Bookkeeping>();
export type SessionSnapshotRequest = {
  readonly state: AppState;
  readonly owner?: string;
  readonly order: number;
  readonly known: ReadonlyMap<string, { lifetime: number; revision: number }>;
};

function nextAuthorityCounter(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Session snapshot authority counter exhausted");
  }
  return value + 1;
}

function authorityState(state: AppState): Bookkeeping {
  let value = bookkeeping.get(state);
  if (!value) { value = { nextHttpOrder: 0, nextLifetime: 0, sessions: new Map() }; bookkeeping.set(state, value); }
  return value;
}

function viewAuthority(state: AppState, sessionId: string): ViewAuthority {
  const registry = authorityState(state);
  let value = registry.sessions.get(sessionId);
  const view = state.sessionsById[sessionId];
  if (!value || value.view !== view) {
    registry.nextLifetime = nextAuthorityCounter(registry.nextLifetime);
    value = { view, lifetime: registry.nextLifetime, localRevision: 0, lastHttpOrder: 0 };
    registry.sessions.set(sessionId, value);
  }
  return value;
}

function commitView(state: AppState, sessionId: string, next: SessionViewState) {
  // Validate the previous reference before carrying authority to a canonical copy.
  if (bookkeeping.get(state)?.sessions.has(sessionId)) viewAuthority(state, sessionId).view = next;
  state.sessionsById[sessionId] = next;
}

/** Capture once BEFORE the HTTP request, never while interpreting its result. */
export function captureSessionSnapshotRequest(state: AppState, sessionId?: string): SessionSnapshotRequest {
  const owner = optionalString(sessionId);
  const known = new Map<string, { lifetime: number; revision: number }>();
  const views = owner ? [state.sessionsById[owner]] : Object.values(state.sessionsById);
  for (const view of views) {
    if (!view) continue;
    const authority = viewAuthority(state, view.id);
    known.set(view.id, { lifetime: authority.lifetime, revision: authority.localRevision });
  }
  const registry = authorityState(state);
  registry.nextHttpOrder = nextAuthorityCounter(registry.nextHttpOrder);
  const request = { state, owner, order: registry.nextHttpOrder, known };
  // Request tickets are internal call arguments, never serialized state/DTO data.
  for (const key of ["state", "owner", "order", "known"] as const) Object.defineProperty(request, key, { enumerable: false });
  return request;
}

/** The captured request argument, not the currently active owner at receipt. */
export function snapshotRequestOwner(request?: SessionSnapshotRequest): string | undefined {
  return request?.owner;
}

type SnapshotTarget = { sessionId: string; authority: ViewAuthority; eligible: boolean; order?: number };
function snapshotTarget(state: AppState, suppliedId: string | undefined, fallback: string, request?: SessionSnapshotRequest): SnapshotTarget | undefined {
  const capture = request;
  if (capture !== undefined && (!capture || capture.state !== state)) return undefined;
  if (capture?.owner && suppliedId && suppliedId !== capture.owner) return undefined;
  const sessionId = suppliedId || (capture ? capture.owner : fallback);
  if (!sessionId) return undefined;
  const current = state.sessionsById[sessionId];
  const known = capture?.known.get(sessionId);
  if (known && !current) return undefined;
  const authority = viewAuthority(state, sessionId);
  // Refuse the ENTIRE obsolete known lifetime, including metadata resurrection.
  if (known && known.lifetime !== authority.lifetime) return undefined;
  return {
    sessionId, authority, order: capture?.order,
    eligible: !capture || (authority.localRevision === (known?.revision ?? 0) && capture.order >= authority.lastHttpOrder),
  };
}

function appliedFacet(target: SnapshotTarget) {
  if (target.order === undefined) target.authority.localRevision = nextAuthorityCounter(target.authority.localRevision);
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
  // A prepared draft cannot move backward across configuration or resurrect
  // after admission, including journal replay after a newer hello snapshot.
  if (data.isCreationDraft === true && previous.isCreationDraft === false) return undefined;
  if (typeof data.creationRevision === 'number' && previous.creationRevision !== undefined && data.creationRevision < previous.creationRevision) return undefined;
  const next: SessionViewState = { ...previous, id: sessionId };
  const runtime = snapshotRuntime(data);
  const completeSnapshot = ["stats", "isStreaming", "isRetrying", "isCompacting"]
    .every((key) => hasOwn(data, key));

  if (hasOwn(data, 'isCreationDraft')) { next.isCreationDraft = data.isCreationDraft === true; if (!next.isCreationDraft) next.creationRevision = undefined; }
  if (hasOwn(data, 'creationLocked')) next.creationLocked = data.creationLocked === true;
  // A definitive native refusal removes the pending first receipt. Partial
  // events cannot revoke it; only a complete, unlocked snapshot can.
  if (hasOwn(data, 'creationSubmission') || (completeSnapshot && data.creationLocked === false && previous.creationSubmission?.status === 'pending')) {
    const receipt = recordValue(data.creationSubmission);
    next.creationSubmission = typeof receipt?.id === 'string' && (receipt.status === 'pending' || receipt.status === 'accepted') ? { id: receipt.id, status: receipt.status } : undefined;
  }
  if (hasOwn(data, 'modelSelectionInvalid')) next.modelSelectionInvalid = data.modelSelectionInvalid === true;
  if (hasOwn(data, 'creationRevision') && typeof data.creationRevision === 'number') next.creationRevision = data.creationRevision;
  if (hasOwn(data, 'harnessId')) next.harnessId = optionalString(data.harnessId);
  if (hasOwn(data, "sessionFile")) next.sessionFile = optionalString(data.sessionFile);
  if (hasOwn(data, "sessionName")) next.name = optionalString(data.sessionName);
  else if (completeSnapshot && hasOwn(data, "sessionTitle")) next.name = undefined;
  if (hasOwn(data, "sessionTitle")) next.title = optionalString(data.sessionTitle) || "New session";
  if (hasOwn(data, "cwd") && typeof data.cwd === "string") next.cwd = data.cwd;
  if (hasOwn(data, "model")) next.model = recordValue(data.model) as SessionViewState["model"];
  else if (completeSnapshot) next.model = undefined;
  if (hasOwn(data, "approvalMode")) next.approvalMode = recordValue(data.approvalMode) as SessionViewState["approvalMode"] || null;
  else if (completeSnapshot) next.approvalMode = null;
  if (hasOwn(data, "pendingModel")) next.pendingModel = recordValue(data.pendingModel) as SessionViewState["pendingModel"] || null;
  else if (completeSnapshot) next.pendingModel = null;
  if (hasOwn(data, "thinkingLevel")) next.thinkingLevel = optionalString(data.thinkingLevel) || "off";
  if (hasOwn(data, "thinkingLevels")) next.thinkingLevels = stringArray(data.thinkingLevels);
  if (hasOwn(data, "capabilities")) next.capabilities = recordValue(data.capabilities) as SessionViewState["capabilities"];
  if (hasOwn(data, "stats")) next.stats = recordValue(data.stats) as SessionStats | undefined;
  // Gate runtime AND pending queues, including implicit full-snapshot empty
  // queues. Metadata/completeness deliberately see the original unstripped DTO.
  if (target.eligible && (runtime || hasOwn(data, "queue") || completeSnapshot)) {
    if (hasOwn(data, 'activeExecution') || completeSnapshot) {
      const execution = recordValue(data.activeExecution);
      next.activeExecution = typeof execution?.id === 'string' ? { id: execution.id } : undefined;
    }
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

  commitView(state, sessionId, next);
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
  commitView(state, session.id, next);
  return next;
}

export function patchSessionRuntime(state: AppState, sessionId: string, patch: SessionRuntimePatch): SessionRuntimeTransition {
  const previous = sessionRuntime(state, sessionId);
  const next = mergeSessionRuntime(previous, patch);
  const session = state.sessionsById[sessionId] || { id: sessionId };
  const authority = viewAuthority(state, sessionId);
  authority.localRevision = nextAuthorityCounter(authority.localRevision);
  commitView(state, sessionId, { ...session, runtime: next });
  return { sessionId, previous, next, isActive: sessionId === state.currentSessionId };
}

export function replaceSessionRuntime(state: AppState, sessionId: string, runtime: SessionRuntimePatch): SessionRuntimeTransition {
  const previous = sessionRuntime(state, sessionId);
  const next = normalizeSessionRuntime(runtime);
  const session = state.sessionsById[sessionId] || { id: sessionId };
  const authority = viewAuthority(state, sessionId);
  authority.localRevision = nextAuthorityCounter(authority.localRevision);
  commitView(state, sessionId, { ...session, runtime: next });
  return { sessionId, previous, next, isActive: sessionId === state.currentSessionId };
}

export function setSessionStats(state: AppState, sessionId: string, stats?: SessionStats | null) {
  const session = state.sessionsById[sessionId] || { id: sessionId };
  commitView(state, sessionId, { ...session, stats: stats || undefined });
}

export function removeSessionState(state: AppState, sessionId: string) {
  delete state.sessionsById[sessionId];
  bookkeeping.get(state)?.sessions.delete(sessionId);
}
