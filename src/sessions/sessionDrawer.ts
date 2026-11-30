import type { ApiClient } from "../app/api.js";
import { ResponsePreviews } from "./responsePreviews.js";
import { renderTranscriptPreview } from "./transcriptPreview.js";
import { installOverviewGesture } from "./overviewGesture.js";
import { createOverviewTransition } from "./overviewTransition.js";
import { createOverviewRestoration, readOverviewPreferences, writeOverviewPreferences } from "./overviewPreferences.js";
import type { ResponsePreview } from "../../server/shared/responsePreview.js";
import type { AppElements } from "../app/elements.js";
import { iconElement, setIcon, type IconName } from "../app/icons.js";
import { blurActiveEditableOnMobile } from "../app/focus.js";
import type { RightPanelHandle, RightPanelManager } from "../layout/rightPanel.js";
import { sessionDrawerAutoCloseQuery } from "../layout/responsive.js";
import type { AppState, SessionInfo, SessionLaneEntry, SessionLaneId, SessionMarkerColorId, SessionUiState } from "../app/types.js";
import { sessionRuntime, type SessionStateController } from "../app/sessionState.js";
import { defaultSessionUiState, normalizeSessionUiState, orderedSessionMarkerColors, persistCollapsedSessionFolders, persistExpandedWorkerBranches, sessionFolderPreviewLimit, sessionMarkerColors, sessionUiStateFromResponse, sessionUiMutationWarning, sessionUiUnavailableWarning, writeActiveSessionIdToUrl } from "../app/types.js";
import { SessionUiCoordinator, type UiIntent } from "./sessionUiSync.js";
import { activeWorkersFrom, runningChildIdsOf, sessionIndicatorKind, waitingInfoFrom, type ActiveWorker, type WaitingInfo } from "./lineage.js";
import { buildSpawnWorkerForest, deriveWorkerBranchView, type WorkerBranchView } from "./workerBranches.js";
import { buildSessionInspector } from "./sessionInspector.js";
import { sessionLaneIcon } from "./lanes.js";
import { laneName } from "../../server/shared/sessionLanes.js";
import { renderSessionActivity } from "./sessionActivity.js";
import { emptySessionCandidates, queueNewSession, reusableEmptySession } from "./newSession.js";
import { animateReorderLayout, edgeScrollVelocity, insertionIndex, prefersReducedReorderMotion } from "../components/reorderMotion.js";
import { openFolderPicker as showFolderPicker, type FolderListing } from "../files/folderPicker.js";

export async function fetchSessionList(url: string, headers: HeadersInit, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { headers, signal: controller.signal }); }
  finally { window.clearTimeout(timeout); }
}

export type SessionsController = {
  init: () => void;
  refreshSessions: () => Promise<void>;
  updateResponsePreview: (sessionId: string, preview: ResponsePreview) => void;
  reconcileResponsePreviews: () => void;
  setSessionDrawerOpen: (open: boolean) => void;
  startNewSession: (cwd?: string) => Promise<void>;
  toggleCurrentSessionPin: () => void;
  openAdjacentPinnedSession: (direction: -1 | 1) => Promise<void>;
  moveCurrentSessionToLane: (lane: SessionLaneId) => void;
  focusedLaneSessionCount: () => number;
  updateSessionRuntime: (sessionId: string, runtime: SessionInfo["runtime"]) => void;
  updateSessionName: (sessionId: string, name: string) => void;
  removeSession: (sessionId: string) => void;
  beginTranscriptLoading: () => void;
  updateEmptyCwdChooser: () => void;
  finishTranscriptLoading: () => void;
  renderSessionBar: () => void;
  renderCurrentSessionBucketButton: () => void;
  applySessionUiState: (value: unknown) => void;
  startUiStateAfterAuth: () => Promise<boolean>;
  markUiStateUnavailable: () => void;
  canEditUiState: () => boolean;
  saveBucketPreference: (patch: Pick<Partial<SessionUiState>, "bucketLabels" | "bucketOrder">, order?: UiIntent) => Promise<boolean>;
  markSessionRead: (sessionId?: string) => Promise<void>;
  waitingInfoFor: (sessionId: string) => WaitingInfo | undefined;
  activeWorkersFor: (sessionId: string) => ActiveWorker[];
  openSessionTab: (sessionId: string, cwd: string) => Promise<"opened" | "missing" | "failed">;
  openSessionById: (sessionId: string) => Promise<void>;
};

function formatRelativeTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

function sessionTitle(session: SessionInfo) {
  return session.name || session.firstMessage?.trim() || "New session";
}

function folderPathParts(path: string) {
  return path.split(/[\\/]+/).filter(Boolean);
}

function folderName(path: string) {
  const parts = folderPathParts(path);
  return parts.at(-1) || path || "Folder";
}

function folderPathSuffix(path: string, count: number) {
  const parts = folderPathParts(path);
  return parts.length > 0 ? parts.slice(-count).join("/") : path || "Folder";
}

function folderDisplayNames(cwds: string[]) {
  const labels = new Map<string, string>();
  const uniqueCwds = Array.from(new Set(cwds));
  for (const cwd of uniqueCwds) {
    const maxDepth = Math.min(3, Math.max(1, folderPathParts(cwd).length));
    const minDepth = Math.min(2, maxDepth);
    for (let depth = minDepth; depth <= maxDepth; depth += 1) {
      const label = folderPathSuffix(cwd, depth);
      const unique = uniqueCwds.every((other) => other === cwd || folderPathSuffix(other, depth) !== label);
      if (unique || depth === maxDepth) {
        labels.set(cwd, label);
        break;
      }
    }
  }
  return labels;
}

function shouldCloseDrawerAfterSessionSwitch() {
  return window.matchMedia(sessionDrawerAutoCloseQuery).matches;
}

const knownSessionCwdsStorageKey = "pi-web-known-session-cwds";
const sessionDrawerOpenStorageKey = "pi-web-session-drawer-open";
const sessionLaneFocusStorageKey = "pi-web-session-lane-focus";

type PersistedLaneFocus = { lane: SessionLaneId; sessions: Partial<Record<SessionLaneId, string>> };

function readPersistedLaneFocus(): PersistedLaneFocus {
  try {
    const value = JSON.parse(localStorage.getItem(sessionLaneFocusStorageKey) || "null") as Partial<PersistedLaneFocus> | null;
    const lane = typeof value?.lane === "string" ? value.lane : "pinned";
    const sessions: Partial<Record<SessionLaneId, string>> = {};
    for (const [id, session] of Object.entries(value?.sessions ?? {})) if (typeof session === "string") sessions[id] = session;
    return { lane, sessions };
  } catch { return { lane: "pinned", sessions: {} }; }
}

function persistLaneFocus(value: PersistedLaneFocus) {
  try { localStorage.setItem(sessionLaneFocusStorageKey, JSON.stringify(value)); } catch { /* Storage is optional. */ }
}

function readPersistedSessionDrawerOpen() {
  try {
    return localStorage.getItem(sessionDrawerOpenStorageKey) === "true";
  } catch {
    return false;
  }
}

function persistSessionDrawerOpen(open: boolean) {
  try {
    localStorage.setItem(sessionDrawerOpenStorageKey, open ? "true" : "false");
  } catch {
    // Ignore storage failures (private browsing, quota, etc.).
  }
}

function readKnownSessionCwds() {
  try {
    const raw = JSON.parse(localStorage.getItem(knownSessionCwdsStorageKey) || "[]");
    return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string" && value.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function rememberSessionCwd(cwd?: string) {
  const value = cwd?.trim();
  if (!value) return;
  const cwds = new Set(readKnownSessionCwds());
  cwds.add(value);
  localStorage.setItem(knownSessionCwdsStorageKey, JSON.stringify(Array.from(cwds)));
}

export function createSessions(options: {
  state: AppState;
  elements: AppElements;
  api: ApiClient;
  rightPanels?: RightPanelManager;
  sessionState: SessionStateController;
  updateThinkingOptions: (levels?: string[]) => void;
  refreshModels: () => Promise<void>;
  refreshMessages: () => Promise<void>;
  refreshState: () => Promise<void>;
  refreshSessionTitle: () => Promise<void>;
  checkpointTranscript: () => { restore: () => void };
  clearMessages: () => void;
  addMessage: (role: "system", text: string, extraClass?: string) => void;
  hasSessionDraft: (sessionId: string) => boolean;
  /** Called whenever derived per-session state (e.g. waiting-on-spawned/active workers) may have changed. */
  onDerivedSessionStateChanged?: () => void;
  onUiStateUnavailable?: (warning: string) => void;
}): SessionsController {
  const initialSessionDeepLink = new URLSearchParams(window.location.search).get("sessionId")?.trim();
  const {
    state,
    elements,
    api,
    rightPanels,
    sessionState,
    updateThinkingOptions,
    refreshModels,
    refreshMessages,
    refreshState,
    refreshSessionTitle,
    clearMessages,
    addMessage,
  } = options;
  const onDerivedSessionStateChanged = options.onDerivedSessionStateChanged;

  let cachedSessions: SessionInfo[] = [];
  const pendingAutoPins = new Map<string, string>();
  let uiStateInitialization: Promise<boolean> | undefined;
  const knownSessionNames = new Map<string, string>();
  let sessionRefreshPromise: Promise<void> | undefined;
  // TTL dedupe (issue #112): a message_end-driven refetch arriving within a short
  // window of the last list fetch is redundant — the just-fetched list already
  // includes it (e.g. the drawer-open refresh right before the prompt). The
  // knowledge "did we just fetch?" lives HERE, not in realtime inspecting drawer
  // timestamps. `force` bypasses for paths where the list actually changed.
  const SESSION_LIST_TTL_MS = 1000;
  let lastListFetchedAt = 0;
  let closeSessionActionsMenu: (() => void) | undefined;
  const overviewTransition = createOverviewTransition(elements.messagesEl);
  let closeLaneDrawer: ((select?: () => void, anchorSessionId?: string | null) => void) | undefined;
  let removeLaneDrawer: (() => void) | undefined;
  let laneDrawerReturnFocus: HTMLElement | undefined;
  let updateLaneDrawerVisibility: (() => void) | undefined;
  let cancelLaneDrawerReorder: (() => void) | undefined;
  const overviewPreferences = readOverviewPreferences();
  const overviewRestoration = createOverviewRestoration(overviewPreferences?.open === true);
  let overviewIsOpen = overviewRestoration.pending;
  let laneDrawerScrollTop = overviewPreferences?.scrollTop || 0;
  let laneDrawerBucketFilter: SessionMarkerColorId | undefined = overviewPreferences?.bucket;
  let laneDrawerShowRead = overviewPreferences?.showRead || false;
  let laneDrawerSearch = overviewPreferences?.search || "";
  let laneDrawerLayout: "list" | "cards" = overviewPreferences?.layout || "cards";
  let laneDrawerEntries = "";
  const responsePreviews = new ResponsePreviews(patchLaneDrawer, async (ids, signal) => {
    const query = new URLSearchParams(ids.map((id) => ["id", id]));
    const response = await fetch(`/api/sessions/response-previews?${query}`, { headers: api.headers(), signal });
    if (!response.ok) throw new Error("Could not load response previews");
    return (await response.json()).previews;
  });
  let sessionPanelHandle: RightPanelHandle | undefined;
  let sessionDrawerVisibilityRevision = 0;
  let currentSessionPinButton: HTMLButtonElement | undefined;
  let sessionSearchInput: HTMLInputElement | undefined;
  let sessionWorkerCollapseAllButton: HTMLButtonElement | undefined;
  let sessionColorFilterButton: HTMLButtonElement | undefined;
  let closeSessionColorFilterMenu: (() => void) | undefined;
  let closeCurrentSessionBucketMenu: (() => void) | undefined;
  const allowedMarkerColors = new Set<SessionMarkerColorId>();
  // Capture legacy input once, synchronously at construction. /api/state or
  // realtime may update AppState before auth permits the preferences GET.
  const legacyBootSeed = normalizeSessionUiState({
    laneDefinitions: state.laneDefinitions,
    lanes: state.lanes,
    sessionNotes: state.sessionNotes,
    pinnedFolders: state.pinnedFolders,
    favoriteFolders: state.favoriteFolders,
    sessionMarkers: state.sessionMarkers,
    sessionUnreadStates: state.sessionUnreadStates,
    sessionOrigins: state.sessionOrigins,
    selectedMarkerColor: state.selectedMarkerColor,
    allowedMarkerColors: [],
    bucketLabels: state.bucketLabels,
    bucketOrder: state.bucketOrder,
  });
  let quickBucketColor: SessionMarkerColorId | undefined;
  let unreadFilterActive = false;
  let transcriptLoading = true;
  let transcriptLoadGeneration = 0;
  let lastReplayedGeneration = -1;
  // Every open is a navigation intent, including refreshes of the active tab.
  let sessionOpenGeneration = 0;
  // One stable rollback source per navigation transaction, never the blank
  // optimistic transcript of an earlier pending click.
  let pendingOpen: {
    sessionId: string;
    lane: SessionLaneId;
    checkpoint: ReturnType<typeof options.checkpointTranscript>;
    targetId: string;
  } | undefined;
  let sessionBarGestureInFlight = false;
  let sessionBarRenderQueued = false;
  let sessionListRenderFrame: number | undefined;
  let lastSessionBarRenderKey = "";
  let suppressTabClickUntil = 0;
  let laneFilter: SessionLaneId | "all" = "all";
  const persistedLaneFocus = readPersistedLaneFocus();
  let focusedLane: SessionLaneId = persistedLaneFocus.lane;
  let overviewLane: SessionLaneId = overviewPreferences?.lane || focusedLane;
  const laneOrder = () => state.laneDefinitions.map((lane) => lane.id);
  const laneStructureKey = () => JSON.stringify(state.laneDefinitions) + state.lanes.map((entry) => `${entry.sessionId}:${entry.lane}`).join("|");
  const laneLabel = (id: SessionLaneId) => state.laneDefinitions.find((lane) => lane.id === id)?.name ?? "Lane";
  const focusedSessionByLane = persistedLaneFocus.sessions;
  function saveLaneFocus() { persistLaneFocus({ lane: focusedLane, sessions: focusedSessionByLane }); }
  function laneEntry(sessionId: string) { return state.lanes.find((entry) => entry.sessionId === sessionId); }
  function laneOf(sessionId: string) { return laneEntry(sessionId)?.lane; }
  function noteForSession(sessionId: string) { return state.sessionNotes.find((entry) => entry.sessionId === sessionId)?.note; }
  function sessionsInLane(lane: SessionLaneId) { return state.lanes.filter((entry) => entry.lane === lane); }
  function syncPinnedProjection() { state.pinnedSessions = sessionsInLane("pinned").map((entry) => ({ id: entry.sessionId, ...(entry.cwd ? { cwd: entry.cwd } : {}) })); }
  function commitLanes(order?: UiIntent) { syncPinnedProjection(); persistSessionUiState({ lanes: state.lanes }, order); renderSessionList(cachedSessions); renderSessionBar(); }
  function commitSessionNotes() { const drawerScrollTop = document.querySelector<HTMLElement>(".sessionLaneDrawerBody")?.scrollTop; persistSessionUiState({ sessionNotes: state.sessionNotes }); renderSessionList(cachedSessions); renderSessionBar(); if (drawerScrollTop !== undefined) openLaneDrawer(drawerScrollTop); }
  function setSessionNote(sessionId: string, value: string) {
    if (!uiSync.ready) return;
    const note = value.trim();
    if (note === (noteForSession(sessionId) || "")) return;
    state.sessionNotes = note
      ? [{ sessionId, note, updatedAt: new Date().toISOString() }, ...state.sessionNotes.filter((entry) => entry.sessionId !== sessionId)]
      : state.sessionNotes.filter((entry) => entry.sessionId !== sessionId);
    commitSessionNotes();
  }
  let closeSessionNoteEditor: (() => void) | undefined;
  function openSessionNoteEditor(title: string, initial: string, onCommit: (note: string) => void, validate?: (value: string) => string | undefined) {
    closeSessionNoteEditor?.();
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const backdrop = document.createElement("div"); backdrop.className = "sessionNoteEditorBackdrop";
    const prompt = document.createElement("form"); prompt.className = "sessionNoteEditor"; prompt.setAttribute("role", "dialog"); prompt.setAttribute("aria-modal", "true"); prompt.setAttribute("aria-label", title);
    const label = document.createElement("label"); label.textContent = title;
    const input = document.createElement("textarea"); input.className = "sessionNoteEditorInput"; input.value = initial; input.placeholder = "Add a note…"; input.rows = 5; label.append(input);
    const error = document.createElement("p"); error.className = "sessionNoteEditorError"; error.id = "session-note-editor-error"; error.setAttribute("role", "alert"); error.hidden = true;
    const actions = document.createElement("div"); const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel"; const save = document.createElement("button"); save.type = "submit"; save.textContent = "Save"; actions.append(cancel, save); prompt.append(label, error, actions); backdrop.append(prompt); document.body.append(backdrop);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!backdrop.isConnected) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== "Tab") return;
      const first = input; const last = save;
      if (!prompt.contains(document.activeElement) || event.shiftKey && document.activeElement === first) { event.preventDefault(); event.stopPropagation(); (event.shiftKey ? last : first).focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); event.stopPropagation(); first.focus(); }
    };
    const close = () => {
      document.removeEventListener("keydown", onKeyDown, true);
      backdrop.remove();
      if (closeSessionNoteEditor === close) closeSessionNoteEditor = undefined;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else { const drawer = document.querySelector<HTMLElement>(".sessionLaneDrawer"); (drawer?.querySelector<HTMLElement>('.sessionOverviewTabs [aria-selected="true"]') ?? drawer ?? document.querySelector<HTMLElement>(".sessionOverviewButton"))?.focus({ preventScroll: true }); }
    };
    closeSessionNoteEditor = close;
    document.addEventListener("keydown", onKeyDown, true);
    cancel.addEventListener("click", close); backdrop.addEventListener("click", (event) => { if (event.target === backdrop) close(); });
    prompt.addEventListener("submit", (event) => {
      event.preventDefault(); const note = input.value.trim(); const invalid = validate?.(note);
      if (invalid) { error.textContent = invalid; error.hidden = false; input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", error.id); input.focus(); return; }
      close(); onCommit(note);
    });
    input.addEventListener("input", () => { error.hidden = true; input.removeAttribute("aria-invalid"); input.removeAttribute("aria-describedby"); });
    input.addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); prompt.requestSubmit(); } });
    requestAnimationFrame(() => { if (backdrop.isConnected) { input.focus(); input.scrollIntoView({ block: "nearest" }); } });
  }
  function editSessionNote(sessionId: string) { openSessionNoteEditor("Session note", noteForSession(sessionId) || "", (note) => setSessionNote(sessionId, note)); }
  function moveToLane(sessionId: string, lane: SessionLaneId, opts: { cwd?: string } = {}) {
    // A successful new chat can report a failed metadata write. Do not update
    // local pins or focus when the authoritative preferences writer is read-only.
    if (!uiSync.ready) return;
    const previous = laneEntry(sessionId);
    const entry: SessionLaneEntry = { sessionId, lane, ...(opts.cwd || previous?.cwd ? { cwd: opts.cwd || previous?.cwd } : {}), since: previous?.lane === lane ? previous.since : new Date().toISOString() };
    const promptForNote = lane === "parked" && previous?.lane !== "parked" && !noteForSession(sessionId);
    const isActive = sessionId === state.currentSessionId;
    if (isActive) { focusedLane = lane; focusedSessionByLane[lane] = sessionId; }
    // The gesture appends within its destination lane. Capture that placement
    // separately from the entry update so a CAS rebase cannot leave an existing
    // source entry at its old global index (ahead of the destination's pins).
    const after = sessionsInLane(lane).filter((item) => item.sessionId !== sessionId).at(-1)?.sessionId;
    state.lanes = [...state.lanes.filter((item) => item.sessionId !== sessionId), entry];
    if (previous && previous.lane !== lane && focusedSessionByLane[previous.lane] === sessionId) delete focusedSessionByLane[previous.lane];
    saveLaneFocus(); commitLanes({ kind: "order", field: "lanes", id: sessionId, ...(after ? { after } : {}) });
    if (promptForNote) requestAnimationFrame(() => promptForParkedNote(sessionId));
  }
  function promptForParkedNote(sessionId: string) {
    if (laneOf(sessionId) !== "parked" || noteForSession(sessionId)) return;
    openSessionNoteEditor("Optional parking note", "", (note) => {
      if (!note || laneOf(sessionId) !== "parked") return;
      setSessionNote(sessionId, note);
    });
  }
  function removeFromLanes(sessionId: string) { if (!uiSync.ready) return; const next = state.lanes.filter((entry) => entry.sessionId !== sessionId); if (next.length === state.lanes.length) return; const lane = laneOf(sessionId); state.lanes = next; if (lane && focusedSessionByLane[lane] === sessionId) delete focusedSessionByLane[lane]; saveLaneFocus(); commitLanes(); }
  function isStale(entry: SessionLaneEntry) { return entry.lane === "parked" && Date.now() - new Date(entry.since).getTime() > 14 * 864e5; }
  const sessionInspector = buildSessionInspector({
    laneDefinitions: () => state.laneDefinitions,
    item: (sessionId) => { const live = cachedSessions.find((entry) => entry.id === sessionId); return { sessionId, name: live ? sessionTitle(live) : titleForSessionId(sessionId), lane: laneOf(sessionId), bucket: markerForSession(sessionId)?.color, note: noteForSession(sessionId), unread: Boolean(unreadStateForSession(sessionId)) }; },
    moveToLane: (sessionId, lane) => moveToLane(sessionId, lane, { cwd: cachedSessions.find((entry) => entry.id === sessionId)?.cwd || laneEntry(sessionId)?.cwd || state.currentCwd }),
    setBucket: (sessionId, color) => setSessionMarker(sessionId, color),
    bucketColors: () => bucketColors().map((color) => ({ id: color.id, label: markerColorLabel(color.id) })),
    editNote: editSessionNote,
    removeFromLanes,
    openSession: (sessionId) => { if (closeLaneDrawer) closeLaneDrawer(() => { void openSessionById(sessionId); }, sessionId); else void openSessionById(sessionId); },
    setUnread: (sessionId, unread) => { (unread ? markSessionUnread(sessionId) : markSessionRead(sessionId)).catch((error) => addMessage("system", error instanceof Error ? error.message : String(error), "error")); },
  });

  type SessionAction = {
    id: string;
    label: string;
    icon?: IconName;
    danger?: boolean;
    disabled?: boolean;
    disabledReason?: string;
    run: () => Promise<void> | void;
  };

  function beginTranscriptLoading() {
    // New/clear and other external transcript navigation supersede tab opens.
    ++sessionOpenGeneration;
    pendingOpen = undefined;
    markTranscriptLoading();
  }

  function markTranscriptLoading() {
    transcriptLoading = true;
    transcriptLoadGeneration += 1;
    updateEmptyCwdChooser();
  }

  function updateEmptyCwdChooser() {
    elements.emptyCwdPathEl.textContent = state.currentCwd;
    elements.emptyCwdChooserEl.hidden = transcriptLoading || elements.messagesEl.children.length > 0 || sessionRuntime(state).isStreaming;
  }

  function finishTranscriptLoading() {
    if (!transcriptLoading) {
      updateEmptyCwdChooser();
      return;
    }
    if (elements.messagesEl.children.length === 0 && !sessionRuntime(state).isStreaming) {
      const generation = transcriptLoadGeneration;
      if (lastReplayedGeneration !== generation) {
        lastReplayedGeneration = generation;
        void restartNewChatAnimation(generation);
      }
      return;
    }
    transcriptLoading = false;
    updateEmptyCwdChooser();
  }

  let animationBlob: Promise<Blob> | undefined;
  let animationBlobSource: string | undefined;
  let animationObjectUrl: string | undefined;
  // Avatar switches (including reduced-motion changes) replace the media node.
  // Release a replay URL as soon as its image is no longer the current media.
  new MutationObserver(() => {
    if (!animationObjectUrl) return;
    const current = elements.emptyCwdChooserEl.querySelector<HTMLImageElement>("#identityNewSessionAnimation");
    if (current?.src === animationObjectUrl) return;
    URL.revokeObjectURL(animationObjectUrl);
    animationObjectUrl = undefined;
  }).observe(elements.emptyCwdChooserEl, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  async function restartNewChatAnimation(generation: number) {
    if (generation !== transcriptLoadGeneration) return;
    transcriptLoading = false;
    updateEmptyCwdChooser();
    const animation = elements.emptyCwdChooserEl.querySelector<HTMLImageElement>("#identityNewSessionAnimation");
    if (!animation) return;
    const canonicalUrl = animation.dataset.canonicalUrl || animation.src.split("?")[0];
    if (animationBlobSource !== canonicalUrl) {
      animationBlobSource = canonicalUrl;
      animationBlob = undefined;
    }
    try {
      if (!animationBlob) {
        const download = fetch(canonicalUrl).then(response => {
          if (!response.ok) throw new Error(`Avatar animation failed (${response.status})`);
          return response.blob();
        });
        const pending = download.catch(error => {
          if (animationBlob === pending) animationBlob = undefined;
          throw error;
        });
        animationBlob = pending;
      }
      const blob = await animationBlob;
      if (generation !== transcriptLoadGeneration || animationBlobSource !== canonicalUrl) return;
      // Settings may replace the media node while the first download is in flight.
      const current = elements.emptyCwdChooserEl.querySelector<HTMLImageElement>("#identityNewSessionAnimation");
      if (current !== animation || (current.dataset.canonicalUrl || current.src.split("?")[0]) !== canonicalUrl) return;
      const next = URL.createObjectURL(blob);
      const previous = animationObjectUrl;
      animationObjectUrl = next;
      current.dataset.canonicalUrl = canonicalUrl;
      current.src = next;
      if (previous) URL.revokeObjectURL(previous);
    } catch {
      // The original image remains visible when offline or unavailable.
    }
  }

  async function selectSessionCwd(cwd: string) {
    const res = await fetch("/api/session/cwd", {
      method: "POST",
      headers: api.headers(),
      body: JSON.stringify({ cwd, sessionId: state.currentSessionId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || await res.text());
    const nextState = data.state && typeof data.state === "object" ? data.state : data;
    rememberSessionCwd(cwd);
    if (nextState.sessionId) writeActiveSessionIdToUrl(nextState.sessionId);
    sessionState.applySnapshot(nextState, { activate: true });
    if (nextState.thinkingLevels) updateThinkingOptions(nextState.thinkingLevels);
    const warning = sessionUiMutationWarning(data);
    if (warning) options.onUiStateUnavailable?.(warning);
    await refreshModels();
    await refreshMessages();
    refreshSessionTitle();
  }

  function openFolderPicker(startPath: string) {
    blurActiveEditableOnMobile();
    showFolderPicker({
      startPath,
      getBookmarks: () => state.favoriteFolders,
      setBookmarks: (favoriteFolders) => {
        if (!uiSync.ready) return;
        state.favoriteFolders = favoriteFolders;
        persistSessionUiState({ favoriteFolders });
      },
      api: {
        list: async (path, signal): Promise<FolderListing> => {
          const res = await fetch(`/api/fs/dirs?path=${encodeURIComponent(path)}`, { headers: api.headers(), signal });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok === false) throw new Error(data.error || "Could not list directory");
          return { path: data.path, parent: data.parent, dirs: Array.isArray(data.dirs) ? data.dirs : [] };
        },
        create: async (parent, name) => {
          const res = await fetch("/api/fs/dirs", { method: "POST", headers: api.headers(), body: JSON.stringify({ parent, name }) });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok === false) throw new Error(data.error || "Could not create folder");
          return data.path;
        },
        select: selectSessionCwd,
      },
    });
  }

  const startNewSession = queueNewSession(
    () => state.currentCwd,
    (cwd) => startOrReuseSession(cwd, cwd || state.currentCwd, state.currentSessionId),
  );

  async function startOrReuseSession(cwd: string | undefined, targetCwd: string, previousSessionId: string) {
    const drawerVisibilityRevision = sessionDrawerVisibilityRevision;
    const wasDrawerOpen = !elements.sessionDrawer.hidden;
    const pinNewSessions = state.settings.defaults.pinNewSessions === true;
    let reusable: ReturnType<typeof reusableEmptySession>;
    if (pinNewSessions) {
      // Discover candidates from the local projection, not a full corpus fetch.
      // Cached emptiness is only a hint: openSessionTab below rechecks the
      // authoritative snapshot before accepting even an already-active tab.
      // Finish an existing bootstrap scan so cold pinned tabs are discoverable,
      // but never start or force another corpus request on this path.
      if (sessionRefreshPromise) await sessionRefreshPromise;
      reusable = reusableEmptySession(state, targetCwd, options.hasSessionDraft);
      if (!reusable) {
        // Cold listings deliberately omit counts. Read candidate snapshots without
        // moving this browser's viewer lease or opening/changing the active tab.
        const headers = api.headers();
        delete headers["x-pi-web-client-id"];
        // Local slash-command output can make the active tab's optimistic
        // projection look non-empty even though its authoritative transcript is
        // blank. Validate it alongside ordinary empty candidates.
        const activeCandidate = state.sessionsById[state.currentSessionId];
        const candidates = [
          ...(activeCandidate && activeCandidate.cwd === targetCwd && !options.hasSessionDraft(activeCandidate.id) ? [activeCandidate] : []),
          ...emptySessionCandidates(state, targetCwd, options.hasSessionDraft),
        ];
        for (const candidate of Array.from(new Map(candidates.map((item) => [item.id, item])).values())) {
          const res = await fetch(`/api/state?sessionId=${encodeURIComponent(candidate.id)}&includeSessionUiState=false`, { headers });
          if (res.status === 404) {
            discardMissingSession(candidate.id);
            continue; // A stale pin may point at a deleted session.
          }
          if (!res.ok) throw new Error(await res.text());
          sessionState.applySnapshot(await res.json());
          reusable = reusableEmptySession(state, targetCwd, options.hasSessionDraft);
          if (reusable) break;
        }
      }
    }
    while (reusable) {
      // Opening is the authoritative existence check and also refreshes an
      // already-active candidate, which removes transient local-only output.
      // A cached pin can disappear or gain a message between discovery and open.
      const openedId = reusable.id;
      const result = await openSessionTab(openedId, targetCwd);
      if (result === "failed") return; // Never create a duplicate after a network/server failure.
      reusable = reusableEmptySession(state, targetCwd, options.hasSessionDraft);
      if (result === "opened" && reusable?.id === openedId) break;
    }
    if (!reusable) {
      const res = await fetch("/api/sessions/new", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ ...(cwd ? { cwd } : {}), sessionId: previousSessionId }),
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      if (data.sessionId) writeActiveSessionIdToUrl(data.sessionId);
      rememberSessionCwd(cwd || data.cwd || state.currentCwd);
      beginTranscriptLoading();
      clearMessages();
      sessionState.applySnapshot(data, { activate: true });
      const warning = sessionUiMutationWarning(data);
      if (warning) options.onUiStateUnavailable?.(warning);
      if (pinNewSessions && data.sessionId) {
        if (uiSync.ready) moveToLane(data.sessionId, "pinned", { cwd: data.cwd || targetCwd });
        else if (!uiSync.unavailable) pendingAutoPins.set(data.sessionId, data.cwd || targetCwd);
      }
      await refreshState();
      finishTranscriptLoading();
    }
    // Session activation never owns a newer explicit panel open/close intent.
    if (drawerVisibilityRevision !== sessionDrawerVisibilityRevision) return;
    if (shouldCloseDrawerAfterSessionSwitch()) {
      setSessionDrawerOpen(false);
    } else if (wasDrawerOpen) {
      await setSessionDrawerOpen(true);
      scrollCurrentSessionIntoView();
    }
  }

  function applySessionDrawerOpen(open: boolean, visibilityChanged = true) {
    if (visibilityChanged) sessionDrawerVisibilityRevision++;
    persistSessionDrawerOpen(open);
    document.body.classList.toggle("sessionDrawerOpen", open);
    if (!open) {
      closeOpenSessionActionsMenu();
      closeOpenSessionColorFilterMenu();
      return;
    }
    // The session index may have been fetched while the drawer was closed. Render
    // that cache immediately even when the TTL correctly suppresses another fetch.
    renderSessionList(cachedSessions);
    return refreshSessions().catch((error) => addMessage("system", error instanceof Error ? error.message : String(error), "error"));
  }

  function setSessionDrawerOpen(open: boolean) {
    if (sessionPanelHandle) {
      sessionPanelHandle.setOpen(open);
      return;
    }
    if (open) blurActiveEditableOnMobile();
    const visibilityChanged = elements.sessionDrawer.hidden === open;
    elements.sessionDrawer.hidden = !open;
    elements.sessionBackdrop.hidden = !open;
    return applySessionDrawerOpen(open, visibilityChanged);
  }

  function scrollCurrentSessionIntoView() {
    elements.sessionListEl.querySelector<HTMLElement>(".sessionItem.current")
      ?.scrollIntoView({ block: "nearest" });
  }

  /** Coalesce bursts of background runtime/UI-state events into one drawer pass. */
  function scheduleSessionListRender() {
    if (elements.sessionDrawer.hidden || sessionListRenderFrame !== undefined) return;
    sessionListRenderFrame = window.requestAnimationFrame(() => {
      sessionListRenderFrame = undefined;
      renderSessionList(cachedSessions);
    });
  }

  function refreshSessions(force = false): Promise<void> {
    if (sessionRefreshPromise) return sessionRefreshPromise; // in-flight reuse
    if (!force && Date.now() - lastListFetchedAt < SESSION_LIST_TTL_MS) return Promise.resolve();
    sessionRefreshPromise = (async () => {
      rememberSessionCwd(state.currentCwd);
      const params = new URLSearchParams();
      for (const cwd of readKnownSessionCwds()) params.append("cwd", cwd);
      const url = params.toString() ? `/api/sessions?${params}` : "/api/sessions";
      const res = await fetchSessionList(url, api.headers());
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      const warning = sessionUiUnavailableWarning(data);
      if (warning) { uiSync.markUnavailable(); options.onUiStateUnavailable?.(warning); }
      cachedSessions = (data.sessions || []).map((item: SessionInfo) => ({ ...item, isCurrent: item.id === state.currentSessionId }));
      for (const session of cachedSessions) sessionState.mergeSessionInfo(session);
      let laneCwdsChanged = false;
      state.lanes = state.lanes.map((entry) => {
        const live = cachedSessions.find((session) => session.id === entry.sessionId);
        if (live?.cwd && live.cwd !== entry.cwd) {
          laneCwdsChanged = true;
          return { ...entry, cwd: live.cwd };
        }
        return entry;
      });
      if (laneCwdsChanged) {
        syncPinnedProjection();
        if (uiSync.ready) persistSessionUiState({ lanes: state.lanes });
      }
      scheduleSessionListRender();
      renderSessionBar();
      updateSessionButtonUnread();
      options.onDerivedSessionStateChanged?.();
      lastListFetchedAt = Date.now();
    })().finally(() => { sessionRefreshPromise = undefined; });
    return sessionRefreshPromise;
  }

  async function applyOpenedSession(openRes: Response, ownsOpen: () => boolean) {
    if (!ownsOpen()) return false;
    const data = await openRes.json();
    if (!ownsOpen()) return false;
    const responseSessionId = typeof data.sessionId === "string" ? data.sessionId : "";
    sessionState.applySnapshot(data, { activate: Boolean(responseSessionId && responseSessionId === state.currentSessionId) });
    if (responseSessionId && responseSessionId !== state.currentSessionId) return false;
    if (data.thinkingLevels) updateThinkingOptions(data.thinkingLevels);
    await Promise.all([refreshModels(), refreshMessages()]);
    return ownsOpen() && (!responseSessionId || responseSessionId === state.currentSessionId);
  }

  function markCachedCurrentSession(sessionId: string, cwd: string) {
    cachedSessions = cachedSessions.map((session) => ({
      ...session,
      isCurrent: session.id === sessionId && (session.cwd || cwd) === cwd,
    }));
    renderSessionList(cachedSessions);
    renderSessionBar();
  }

  function updateSessionName(sessionId: string, name: string) {
    if (!sessionId) return;
    // Remember the name even when the session is not in the cached list yet: a
    // just-spawned session is named before it appears in a list refresh, and
    // without this its links would fall back to showing a raw id fragment.
    if (name) knownSessionNames.set(sessionId, name);
    let changed = false;
    cachedSessions = cachedSessions.map((session) => {
      if (session.id !== sessionId) return session;
      changed = true;
      return { ...session, name: name || undefined };
    });
    sessionState.applySnapshot({ sessionId, sessionName: name });
    if (changed) scheduleSessionListRender();
    else void refreshSessionsSoon(); // bring the new session into the list
    renderSessionBar();
    options.onDerivedSessionStateChanged?.();
  }

  /** Coalesce list refreshes triggered by newly discovered sessions. */
  let refreshSoonTimer: number | undefined;
  function refreshSessionsSoon() {
    if (refreshSoonTimer !== undefined) return;
    refreshSoonTimer = window.setTimeout(() => {
      refreshSoonTimer = undefined;
      // Newly discovered sessions (just spawned / named) must appear immediately,
      // so bypass the TTL dedupe.
      void refreshSessions(true);
    }, 400);
  }

  function removeSession(sessionId: string) {
    if (!sessionId) return;
    cachedSessions = cachedSessions.filter((session) => session.id !== sessionId);
    sessionState.remove(sessionId);
    state.sessionNotes = state.sessionNotes.filter((entry) => entry.sessionId !== sessionId);
    if (!elements.sessionDrawer.hidden) renderSessionList(cachedSessions);
    renderSessionBar();
    updateSessionButtonUnread();
    options.onDerivedSessionStateChanged?.();
  }

  function updateSessionRuntime(sessionId: string, runtime: SessionInfo["runtime"]) {
    if (!sessionId || !runtime) return;
    cachedSessions = cachedSessions.map((session) => session.id === sessionId ? { ...session, runtime } : session);
    if (!patchRenderedRuntimeBranch(sessionId)) scheduleSessionListRender();
    renderSessionBar();
    options.onDerivedSessionStateChanged?.();
  }

  // ── Markers and pinning ────────────────────────────────────────────────────

  let restoredPersistedLaneFocus = false;
  function applySessionUiStateValue(next: SessionUiState) {
    state.laneDefinitions = next.laneDefinitions;
    if (!laneOrder().includes(focusedLane)) focusedLane = "pinned";
    if (overviewLane !== "all" && !laneOrder().includes(overviewLane)) overviewLane = "pinned";
    if (laneFilter !== "all" && !laneOrder().includes(laneFilter)) laneFilter = "all";
    for (const id of Object.keys(focusedSessionByLane)) if (!laneOrder().includes(id)) delete focusedSessionByLane[id];
    state.lanes = next.lanes;
    state.sessionNotes = next.sessionNotes;
    state.pinnedSessions = next.lanes.filter((entry) => entry.lane === "pinned").map((entry) => ({ id: entry.sessionId, ...(entry.cwd ? { cwd: entry.cwd } : {}) }));
    state.pinnedFolders = next.pinnedFolders;
    state.favoriteFolders = next.favoriteFolders;
    state.sessionMarkers = next.sessionMarkers;
    state.sessionUnreadStates = next.sessionUnreadStates;
    state.sessionOrigins = next.sessionOrigins;
    syncCachedUnreadFromState();
    state.selectedMarkerColor = next.selectedMarkerColor;
    const bucketsChanged = JSON.stringify(state.bucketLabels) !== JSON.stringify(next.bucketLabels)
      || JSON.stringify(state.bucketOrder) !== JSON.stringify(next.bucketOrder);
    state.bucketLabels = next.bucketLabels;
    state.bucketOrder = next.bucketOrder;
    if (bucketsChanged) document.dispatchEvent(new CustomEvent("pi-web-bucket-labels-changed"));
    allowedMarkerColors.clear();
    for (const color of next.allowedMarkerColors) allowedMarkerColors.add(color);
    document.body.classList.toggle("hasPinnedSessions", state.pinnedSessions.length > 0 || Boolean(state.currentSessionId));
    scheduleSessionListRender();
    renderSessionBar();
    updateSessionButtonUnread();
    updateCurrentSessionPinButton();
    renderCurrentSessionBucketButton();
    options.onDerivedSessionStateChanged?.();
    // Durable worker origins need an initial runtime snapshot too, even when
    // no sessions are pinned and the drawer has never been opened.
    if ((state.pinnedSessions.length > 0 || spawnOrigins().length > 0) && cachedSessions.length === 0) refreshSessions().catch(() => undefined);
    if (!restoredPersistedLaneFocus) {
      restoredPersistedLaneFocus = true;
      // An explicit startup link takes priority over remembered lane focus.
      if (!initialSessionDeepLink && !overviewRestoration.pending) {
        window.setTimeout(() => { void switchFocusedLane(focusedLane); }, 0);
      } else if (initialSessionDeepLink) {
        const initialLane = laneOf(initialSessionDeepLink);
        if (initialLane) {
          focusedLane = initialLane;
          focusedSessionByLane[initialLane] = initialSessionDeepLink;
          saveLaneFocus();
          renderSessionBar();
        }
      }
    }
  }


  function applySessionUiState(value: unknown) { uiSync.accept(value); }

  const uiSync = new SessionUiCoordinator({
    async read() {
      const res = await fetch("/api/session-ui-state", { headers: api.headers() });
      const data = await res.json().catch(() => ({}));
      return sessionUiStateFromResponse({ ok: res.ok && data.ok === true, status: res.status, sessionUiState: data.sessionUiState });
    },
    async patch(patch) {
      const res = await fetch("/api/session-ui-state", { method: "PATCH", headers: api.headers(), body: JSON.stringify(patch) });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, state: sessionUiStateFromResponse({ ok: res.ok && data.ok === true, sessionUiState: data.sessionUiState }), error: data.error as string | undefined };
    },
    async postUnread(sessionId, unread) {
      const res = await fetch(`/api/session-ui-state/${unread ? "unread" : "read"}`, {
        method: "POST", headers: api.headers(), body: JSON.stringify({ sessionId }),
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, state: sessionUiStateFromResponse({ ok: res.ok && data.ok === true, sessionUiState: data.sessionUiState }), error: data.error as string | undefined };
    },
  }, applySessionUiStateValue, (message) => {
    if (uiSync.unavailable) options.onUiStateUnavailable?.(message);
    else addMessage("system", message, "error");
  });

  function persistSessionUiState(patch: Partial<SessionUiState>, order?: UiIntent) { return uiSync.mutate(patch, order); }

  function persistAllowedMarkerColors() {
    persistSessionUiState({ allowedMarkerColors: Array.from(allowedMarkerColors) });
  }

  function startUiStateAfterAuth(): Promise<boolean> {
    // The authorized /api/state path alone starts the existing coordinator.
    // A new chat may finish while its first GET is pending: drain only after
    // that same initialization settles, without holding up chat setup.
    uiStateInitialization ??= uiSync.start(legacyBootSeed).then(() => {
      const ready = uiSync.ready;
      for (const [sessionId, cwd] of pendingAutoPins) {
        pendingAutoPins.delete(sessionId);
        if (ready && uiSync.ready && state.sessionsById[sessionId] && !laneEntry(sessionId)) moveToLane(sessionId, "pinned", { cwd });
      }
      overviewRestoration.settle(ready, () => {
        // Canonical lane definitions have arrived. No transition or focus steal.
        openLaneDrawerImmediately(laneDrawerScrollTop, true);
      });
      return uiSync.ready;
    });
    return uiStateInitialization.then(() => uiSync.ready).finally(() => {
      // Pending restoration is not an actual cover. Failed/unavailable startup
      // must not strand implicit read suppression after initialization settles.
      overviewRestoration.settle(false, () => undefined);
    });
  }

  function unreadStateForSession(sessionId: string) {
    return state.sessionUnreadStates.find((item) => item.sessionId === sessionId);
  }

  function syncCachedUnreadFromState() {
    cachedSessions = cachedSessions.map((session) => {
      const unread = unreadStateForSession(session.id);
      return { ...session, unread: Boolean(unread), unreadAt: unread?.unreadAt };
    });
  }

  function runtimeForSession(sessionId: string) {
    return state.sessionsById[sessionId]?.runtime ?? cachedSessions.find((session) => session.id === sessionId)?.runtime;
  }

  function isSessionRunning(sessionId: string, fallbackRunning = false) {
    return Boolean(fallbackRunning || runtimeForSession(sessionId)?.isRunning);
  }

  // ── Session origin (creation provenance) helpers ────────────────────────

  function spawnOrigins() {
    return (state.sessionOrigins || []).filter((item) => item.kind === "spawn");
  }

  function originParentOf(sessionId: string) {
    return spawnOrigins().find((item) => item.sessionId === sessionId)?.originSessionId;
  }

  function runningChildrenOf(sessionId: string) {
    return runningChildIdsOf(sessionId, spawnOrigins(), (childId) => {
      const cached = cachedSessions.find((item) => item.id === childId);
      return isSessionRunning(childId, Boolean(cached?.runtime?.isRunning));
    });
  }

  /**
   * Derived "waiting" state: session is idle but sessions it spawned are still
   * running. Computed purely from origins + live runtimes — nothing to reset.
   */
  function describeWorker(childId: string) {
    const cached = cachedSessions.find((item) => item.id === childId);
    const cachedName = (cached ? sessionTitle(cached) : "").replace(/^[⑂⤑]\s*/, "");
    return {
      name: cachedName || knownSessionNames.get(childId) || "",
      cwd: cached?.cwd,
    };
  }

  function waitingInfoFor(sessionId: string): WaitingInfo | undefined {
    const self = cachedSessions.find((item) => item.id === sessionId);
    return waitingInfoFrom(sessionId, state.settlementDependencies[sessionId] || [], {
      selfRunning: isSessionRunning(sessionId, Boolean(self?.runtime?.isRunning)),
      isRunning: (childId) => {
        const runtime = runtimeForSession(childId);
        return Boolean(runtime?.isRunning || Number(runtime?.pendingMessageCount || 0) > 0);
      },
      describe: describeWorker,
    });
  }

  function activeWorkersFor(sessionId: string): ActiveWorker[] {
    return activeWorkersFrom(sessionId, state.settlementDependencies[sessionId] || [], {
      runtime: runtimeForSession,
      describe: describeWorker,
    });
  }

  /**
   * Single precedence rule for per-session indicators: running > waiting >
   * unread. Exactly one indicator is shown per session, everywhere (tab bar
   * and drawer rows).
   */
  function sessionIndicator(sessionId: string, fallbacks: { running?: boolean; unread?: boolean; includeCurrentUnread?: boolean }):
    | { kind: "running" }
    | { kind: "waiting"; waiting: { count: number; names: string[] } }
    | { kind: "unread" }
    | { kind: "none" } {
    const waiting = waitingInfoFor(sessionId);
    const kind = sessionIndicatorKind({
      running: isSessionRunning(sessionId, Boolean(fallbacks.running)),
      waiting: Boolean(waiting),
      unread: fallbacks.includeCurrentUnread ? Boolean(fallbacks.unread) : isSessionUnread(sessionId, Boolean(fallbacks.unread), Boolean(fallbacks.running)),
    });
    if (kind === "waiting" && waiting) return { kind: "waiting", waiting };
    if (kind === "running") return { kind: "running" };
    if (kind === "unread") return { kind: "unread" };
    return { kind: "none" };
  }

  function isSessionUnread(sessionId: string, fallbackUnread = false, fallbackRunning = false) {
    return Boolean(
      sessionId
      && sessionId !== state.currentSessionId
      && !isSessionRunning(sessionId, fallbackRunning)
      && (fallbackUnread || unreadStateForSession(sessionId)),
    );
  }

  function hasVisibleUnreadSessions() {
    if (cachedSessions.length > 0) {
      return cachedSessions.some((item) => isSessionUnread(item.id, Boolean(item.unread), Boolean(item.runtime?.isRunning)));
    }
    return state.sessionUnreadStates.some((item) => item.sessionId !== state.currentSessionId && !isSessionRunning(item.sessionId));
  }

  function updateSessionButtonUnread() {
    const unread = hasVisibleUnreadSessions();
    elements.sessionButton.classList.toggle("unread", unread);
    const title = unread ? "Sessions · unread activity" : "Sessions";
    elements.sessionButton.title = title;
    elements.sessionButton.setAttribute("aria-label", title);
    renderSessionColorFilterButton();
  }

  async function markSessionRead(sessionId?: string) {
    // A covered conversation is not being read. Explicit user read actions still work.
    if (!sessionId && (closeLaneDrawer || overviewRestoration.pending)) return;
    sessionId ||= state.currentSessionId;
    const id = sessionId.trim();
    if (id) await uiSync.setUnread(id, false);
  }

  async function markSessionUnread(sessionId = state.currentSessionId) {
    const id = sessionId.trim();
    if (id) await uiSync.setUnread(id, true);
  }

  function markSessionReadBestEffort(sessionId?: string) {
    markSessionRead(sessionId).catch((error) => addMessage("system", error instanceof Error ? error.message : String(error), "error"));
  }

  function markerForSession(sessionId: string) {
    return state.sessionMarkers.find((marker) => marker.sessionId === sessionId);
  }

  function colorForMarker(colorId?: string) {
    return sessionMarkerColors.find((color) => color.id === colorId);
  }

  function bucketColors() {
    return orderedSessionMarkerColors(state.bucketOrder);
  }

  function selectedMarkerColor() {
    return colorForMarker(state.selectedMarkerColor) || bucketColors()[0];
  }

  function markerColorLabel(color: SessionMarkerColorId) {
    return state.bucketLabels[color] || colorForMarker(color)?.label || color;
  }

  function sortedAllowedMarkerColors() {
    return bucketColors()
      .map((color) => color.id)
      .filter((color) => allowedMarkerColors.has(color));
  }

  function renderSessionColorFilterButton() {
    if (!sessionColorFilterButton) return;
    const colors = sortedAllowedMarkerColors();
    sessionColorFilterButton.textContent = "";
    const active = colors.length > 0 || unreadFilterActive || laneFilter !== "all";
    sessionColorFilterButton.classList.toggle("active", active);
    const parts = [
      laneFilter === "all" ? "all lanes" : `${laneLabel(laneFilter)} lane`,
      colors.length === 0 ? "all colors allowed" : `colors: ${colors.map(markerColorLabel).join(", ")}`,
      unreadFilterActive ? "unread only" : "read and unread",
    ];
    sessionColorFilterButton.title = `Filter sessions: ${parts.join("; ")}`;
    sessionColorFilterButton.setAttribute("aria-label", sessionColorFilterButton.title);
    sessionColorFilterButton.setAttribute("aria-expanded", String(Boolean(closeSessionColorFilterMenu)));

    sessionColorFilterButton.append(iconElement("funnel"));
    if (unreadFilterActive) {
      const unreadDot = document.createElement("span");
      unreadDot.className = "sessionUnreadDot sessionFilterUnreadDot";
      unreadDot.title = "Unread only";
      unreadDot.setAttribute("aria-hidden", "true");
      sessionColorFilterButton.append(unreadDot);
    }
    if (colors.length === 0) return;

    const dots = document.createElement("span");
    dots.className = "sessionColorFilterDots";
    for (const color of colors) {
      const dot = document.createElement("span");
      dot.className = `sessionColorFilterDot marker-${color}`;
      dot.setAttribute("aria-hidden", "true");
      dots.append(dot);
    }
    sessionColorFilterButton.append(dots);
  }

  function setSessionMarker(sessionId: string, color: SessionMarkerColorId) {
    if (!uiSync.ready) return;
    const next = { sessionId, color, updatedAt: new Date().toISOString() };
    state.sessionMarkers = [next, ...state.sessionMarkers.filter((marker) => marker.sessionId !== sessionId)];
    renderSessionList(cachedSessions);
    renderSessionBar();
    renderCurrentSessionBucketButton();
    persistSessionUiState({ sessionMarkers: state.sessionMarkers });
  }

  function clearSessionMarker(sessionId: string) {
    if (!uiSync.ready) return;
    const count = state.sessionMarkers.length;
    state.sessionMarkers = state.sessionMarkers.filter((marker) => marker.sessionId !== sessionId);
    if (state.sessionMarkers.length === count) return;
    renderSessionList(cachedSessions);
    renderSessionBar();
    renderCurrentSessionBucketButton();
    persistSessionUiState({ sessionMarkers: state.sessionMarkers });
  }

  function closeOpenSessionColorFilterMenu() {
    closeSessionColorFilterMenu?.();
    closeSessionColorFilterMenu = undefined;
    renderSessionColorFilterButton();
  }

  function closeOpenCurrentSessionBucketMenu() {
    closeCurrentSessionBucketMenu?.();
    closeCurrentSessionBucketMenu = undefined;
    renderCurrentSessionBucketButton();
  }

  function renderCurrentSessionBucketButton() {
    const button = elements.currentSessionBucketButton;
    const marker = state.currentSessionId ? markerForSession(state.currentSessionId) : undefined;
    const color = colorForMarker(marker?.color);
    button.textContent = "";
    button.append(iconElement("flag"));
    for (const item of sessionMarkerColors) button.classList.remove(`marker-${item.id}`);
    button.classList.toggle("marked", Boolean(color));
    if (color) button.classList.add(`marker-${color.id}`);
    button.disabled = !state.currentSessionId;
    button.title = !state.currentSessionId
      ? "Open a session to set its bucket"
      : color
        ? `Current session bucket: ${markerColorLabel(color.id)}. Click to change or unset.`
        : "Set current session bucket";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", String(Boolean(closeCurrentSessionBucketMenu)));
  }

  function openSessionTabMenu(sessionId: string, anchor: HTMLElement) {
    closeOpenSessionActionsMenu();
    closeOpenSessionColorFilterMenu();
    closeOpenCurrentSessionBucketMenu();

    const marker = markerForSession(sessionId);
    const menu = document.createElement("div");
    menu.className = "sessionColorFilterMenu sessionBucketMenu";
    menu.setAttribute("role", "menu");

    const title = document.createElement("div");
    title.className = "sessionColorFilterTitle";
    title.textContent = "Session color";
    menu.append(title);

    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = `sessionColorFilterMenuItem all${marker ? "" : " selected"}`;
    clearButton.setAttribute("role", "menuitemradio");
    clearButton.setAttribute("aria-checked", String(!marker));
    const clearLabel = document.createElement("span");
    clearLabel.textContent = "No bucket";
    clearButton.append(clearLabel);
    clearButton.addEventListener("click", () => {
      clearSessionMarker(sessionId);
      closeOpenCurrentSessionBucketMenu();
    });
    menu.append(clearButton);

    for (const color of bucketColors()) {
      const selected = marker?.color === color.id;
      const item = document.createElement("button");
      item.type = "button";
      item.className = `sessionColorFilterMenuItem marker-${color.id}${selected ? " selected" : ""}`;
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(selected));
      const swatch = document.createElement("span");
      swatch.className = "sessionColorFilterMenuSwatch";
      swatch.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = markerColorLabel(color.id);
      item.append(swatch, label);
      item.addEventListener("click", () => {
        setSessionMarker(sessionId, color.id);
        closeOpenCurrentSessionBucketMenu();
      });
      menu.append(item);
    }

    document.body.append(menu);
    positionSessionMenu(menu, anchor);

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || anchor.contains(target))) return;
      closeOpenCurrentSessionBucketMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeOpenCurrentSessionBucketMenu(); }
    };
    const onResize = () => closeOpenCurrentSessionBucketMenu();
    const installPointerListener = window.setTimeout(() => document.addEventListener("pointerdown", onPointerDown), 0);
    closeCurrentSessionBucketMenu = () => {
      window.clearTimeout(installPointerListener);
      menu.remove();
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    renderCurrentSessionBucketButton();
  }

  function positionSessionMenu(menu: HTMLElement, anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(Math.max(margin, rect.right - menuRect.width), window.innerWidth - menuRect.width - margin);
    const below = rect.bottom + 4;
    const top = below + menuRect.height <= window.innerHeight - margin
      ? below
      : Math.max(margin, rect.top - menuRect.height - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function installSessionMenuCloseHandlers(menu: HTMLElement, anchor: HTMLElement) {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || anchor.contains(target))) return;
      closeOpenSessionActionsMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeOpenSessionActionsMenu(); }
    };
    const onResize = () => closeOpenSessionActionsMenu();
    const installPointerListener = window.setTimeout(() => document.addEventListener("pointerdown", onPointerDown), 0);
    closeSessionActionsMenu = () => {
      window.clearTimeout(installPointerListener);
      menu.remove();
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
  }

  function openSessionColorFilterMenu(anchor: HTMLButtonElement) {
    closeOpenSessionActionsMenu();
    closeOpenSessionColorFilterMenu();

    const menu = document.createElement("div");
    menu.className = "sessionColorFilterMenu";
    menu.setAttribute("role", "menu");

    const title = document.createElement("div");
    title.className = "sessionColorFilterTitle";
    title.textContent = "Filter sessions";
    menu.append(title);

    const laneTitle = document.createElement("div");
    laneTitle.className = "sessionColorFilterTitle";
    laneTitle.textContent = "Lane";
    menu.append(laneTitle);

    const laneButtons: Array<{ lane: SessionLaneId | "all"; button: HTMLButtonElement }> = [];
    for (const lane of ["all", ...laneOrder()]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sessionColorFilterMenuItem lane";
      button.setAttribute("role", "menuitemradio");
      const label = document.createElement("span");
      label.textContent = lane === "all" ? "All lanes" : laneLabel(lane);
      button.append(label);
      button.addEventListener("click", () => {
        laneFilter = lane;
        renderSessionList(cachedSessions);
        closeOpenSessionColorFilterMenu();
      });
      laneButtons.push({ lane, button });
      menu.append(button);
    }

    const stateTitle = document.createElement("div");
    stateTitle.className = "sessionColorFilterTitle";
    stateTitle.textContent = "State";
    menu.append(stateTitle);

    const allButton = document.createElement("button");
    allButton.type = "button";
    allButton.className = "sessionColorFilterMenuItem all";
    allButton.setAttribute("role", "menuitemcheckbox");
    const allLabel = document.createElement("span");
    allLabel.textContent = "All colors";
    allButton.append(allLabel);
    menu.append(allButton);

    const unreadButton = document.createElement("button");
    unreadButton.type = "button";
    unreadButton.className = "sessionColorFilterMenuItem unread";
    unreadButton.setAttribute("role", "menuitemcheckbox");
    const unreadLabel = document.createElement("span");
    unreadLabel.textContent = "Unread only";
    unreadButton.append(unreadLabel);
    menu.append(unreadButton);

    const colorTitle = document.createElement("div");
    colorTitle.className = "sessionColorFilterTitle";
    colorTitle.textContent = "Marker colors";
    menu.append(colorTitle);

    const colorButtons: Array<{ color: SessionMarkerColorId; button: HTMLButtonElement }> = [];
    const updateMenuState = () => {
      for (const item of laneButtons) {
        const selected = laneFilter === item.lane;
        item.button.classList.toggle("selected", selected);
        item.button.setAttribute("aria-checked", String(selected));
      }
      const allSelected = allowedMarkerColors.size === 0;
      allButton.classList.toggle("selected", allSelected);
      allButton.setAttribute("aria-checked", String(allSelected));
      allButton.title = allSelected ? "All marker colors are allowed" : "Allow all marker colors";
      unreadButton.classList.toggle("selected", unreadFilterActive);
      unreadButton.setAttribute("aria-checked", String(unreadFilterActive));
      unreadButton.title = unreadFilterActive ? "Showing unread sessions only" : "Show unread sessions only";
      for (const item of colorButtons) {
        const selected = allowedMarkerColors.has(item.color);
        item.button.classList.toggle("selected", selected);
        item.button.setAttribute("aria-checked", String(selected));
        item.button.title = selected ? `${markerColorLabel(item.color)} allowed` : `Allow ${markerColorLabel(item.color)}`;
      }
    };

    allButton.addEventListener("click", () => {
      allowedMarkerColors.clear();
      renderSessionColorFilterButton();
      renderSessionList(cachedSessions);
      updateMenuState();
      persistAllowedMarkerColors();
    });

    unreadButton.addEventListener("click", () => {
      unreadFilterActive = !unreadFilterActive;
      renderSessionColorFilterButton();
      renderSessionList(cachedSessions);
      updateMenuState();
    });

    for (const color of bucketColors()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `sessionColorFilterMenuItem marker-${color.id}`;
      button.setAttribute("role", "menuitemcheckbox");
      const swatch = document.createElement("span");
      swatch.className = "sessionColorFilterMenuSwatch";
      swatch.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = markerColorLabel(color.id);
      button.append(swatch, label);
      button.addEventListener("click", () => {
        if (allowedMarkerColors.has(color.id)) allowedMarkerColors.delete(color.id);
        else allowedMarkerColors.add(color.id);
        renderSessionColorFilterButton();
        renderSessionList(cachedSessions);
        updateMenuState();
        persistAllowedMarkerColors();
      });
      colorButtons.push({ color: color.id, button });
      menu.append(button);
    }

    updateMenuState();
    document.body.append(menu);
    positionSessionMenu(menu, anchor);

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || anchor.contains(target))) return;
      closeOpenSessionColorFilterMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeOpenSessionColorFilterMenu(); }
    };
    const onResize = () => closeOpenSessionColorFilterMenu();
    const installPointerListener = window.setTimeout(() => document.addEventListener("pointerdown", onPointerDown), 0);
    closeSessionColorFilterMenu = () => {
      window.clearTimeout(installPointerListener);
      menu.remove();
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    renderSessionColorFilterButton();
  }

  function isPinned(id: string) {
    return laneOf(id) === "pinned";
  }

  function pinSession(item: SessionInfo) {
    if (isPinned(item.id)) return;
    sessionState.mergeSessionInfo(item);
    moveToLane(item.id, "pinned", { cwd: item.cwd || state.currentCwd });
    document.body.classList.toggle("hasPinnedSessions", state.pinnedSessions.length > 0 || Boolean(state.currentSessionId));
    renderSessionList(cachedSessions);
    renderSessionBar();
    updateCurrentSessionPinButton();
  }

  function unpinSession(sessionId: string) {
    if (!isPinned(sessionId)) return;
    removeFromLanes(sessionId);
    document.body.classList.toggle("hasPinnedSessions", state.pinnedSessions.length > 0 || Boolean(state.currentSessionId));
    renderSessionList(cachedSessions);
    renderSessionBar();
    updateCurrentSessionPinButton();
  }

  function togglePin(item: SessionInfo) {
    if (isPinned(item.id)) unpinSession(item.id);
    else pinSession(item);
  }

  function isFolderPinned(cwd: string) {
    return state.pinnedFolders.includes(cwd);
  }

  function pinFolder(cwd: string) {
    if (!uiSync.ready || isFolderPinned(cwd)) return;
    state.pinnedFolders = [...state.pinnedFolders, cwd];
    persistSessionUiState({ pinnedFolders: state.pinnedFolders });
    renderSessionList(cachedSessions);
  }

  function unpinFolder(cwd: string) {
    if (!uiSync.ready) return;
    const pinnedCount = state.pinnedFolders.length;
    state.pinnedFolders = state.pinnedFolders.filter((folder) => folder !== cwd);
    if (state.pinnedFolders.length === pinnedCount) return;
    persistSessionUiState({ pinnedFolders: state.pinnedFolders });
    renderSessionList(cachedSessions);
  }

  function toggleFolderPin(cwd: string) {
    if (isFolderPinned(cwd)) unpinFolder(cwd);
    else pinFolder(cwd);
  }

  function titleForSessionId(sessionId: string) {
    if (sessionId === state.currentSessionId) return state.currentSessionTitle || "New session";
    const session = state.sessionsById[sessionId];
    if (session) return sessionTitle(session as SessionInfo);
    return "Session";
  }

  function discardMissingSession(sessionId: string) {
    cachedSessions = cachedSessions.filter((session) => session.id !== sessionId);
    sessionState.remove(sessionId);
    const lane = laneOf(sessionId);
    state.lanes = state.lanes.filter((entry) => entry.sessionId !== sessionId);
    if (lane && focusedSessionByLane[lane] === sessionId) delete focusedSessionByLane[lane];
    saveLaneFocus();
    // Preserve notes, markers, and all other preferences: only the vanished
    // session's cached projection and lane are no longer meaningful.
    if (lane) persistSessionUiState({ lanes: state.lanes });
    syncPinnedProjection();
    renderSessionList(cachedSessions);
    renderSessionBar();
  }

  async function openSessionTab(sessionId: string, cwd: string): Promise<"opened" | "missing" | "failed"> {
    const openGeneration = ++sessionOpenGeneration;
    if (pendingOpen && pendingOpen.targetId !== state.currentSessionId) pendingOpen = undefined;
    const transaction = pendingOpen ?? {
      sessionId: state.currentSessionId,
      lane: focusedLane,
      checkpoint: options.checkpointTranscript(),
      targetId: sessionId,
    };
    pendingOpen = transaction;
    transaction.targetId = sessionId;
    const targetLane = laneOf(sessionId);
    let missing = false;
    const ownsOpen = () => openGeneration === sessionOpenGeneration && pendingOpen === transaction && state.currentSessionId === sessionId;
    if (targetLane) focusedLane = targetLane;
    sessionState.activate(sessionId);
    markTranscriptLoading();
    clearMessages();
    renderSessionBar();
    try {
      const openRes = await fetch("/api/sessions/open", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ sessionId, cwd, clientId: api.clientId }),
      });
      if (!openRes.ok) {
        missing = openRes.status === 404;
        throw new Error(await openRes.text());
      }
      if (!ownsOpen()) return "failed";
      const applied = await applyOpenedSession(openRes, ownsOpen);
      if (openGeneration !== sessionOpenGeneration || state.currentSessionId !== sessionId) return "failed";
      if (!applied) throw new Error("Unable to load session");
      writeActiveSessionIdToUrl(sessionId);
      rememberSessionCwd(cwd);
      markCachedCurrentSession(sessionId, cwd);
      if (targetLane) { focusedSessionByLane[targetLane] = sessionId; saveLaneFocus(); }
      markSessionReadBestEffort(sessionId);
      pendingOpen = undefined; // Release retained DOM/controller state after hydration.
      options.onDerivedSessionStateChanged?.();
      return "opened";
    } catch (error) {
      if (!ownsOpen()) return "failed";
      // Any earlier pending open may already have acquired the viewer lease,
      // even when this latest request failed before acceptance. A fresh sequence
      // restores the stable lease and fences out older requests still in flight.
      if (transaction.sessionId) {
        try { await fetch(`/api/state?sessionId=${encodeURIComponent(transaction.sessionId)}`, { headers: api.headers() }); } catch { /* Offline rollback still preserves local history. */ }
        if (!ownsOpen()) return "failed";
      }
      sessionState.activate(transaction.sessionId);
      focusedLane = transaction.lane;
      transaction.checkpoint.restore();
      pendingOpen = undefined;
      finishTranscriptLoading();
      renderSessionBar();
      if (missing) discardMissingSession(sessionId);
      else addMessage("system", error instanceof Error ? error.message : String(error), "error");
      options.onDerivedSessionStateChanged?.();
      return missing ? "missing" : "failed";
    } finally {
      // External activation can bypass beginTranscriptLoading. Do not retain
      // its obsolete checkpoint, or release one owned by a newer tab click.
      if (openGeneration === sessionOpenGeneration && pendingOpen === transaction && state.currentSessionId !== sessionId) pendingOpen = undefined;
    }
  }

  /**
   * Open a session knowing only its id: resolve its cwd from the cached list
   * (falling back to the current one) and switch in place. This is what session
   * links elsewhere in the UI use, so they never need a full page reload.
   */
  async function openSessionById(sessionId: string) {
    if (!sessionId) return;
    const cached = cachedSessions.find((item) => item.id === sessionId);
    await openSessionTab(sessionId, cached?.cwd || laneEntry(sessionId)?.cwd || state.currentCwd || "");
  }

  async function switchFocusedLane(lane: SessionLaneId) {
    const currentLane = state.currentSessionId ? laneOf(state.currentSessionId) : undefined;
    if (currentLane === focusedLane && state.currentSessionId) focusedSessionByLane[focusedLane] = state.currentSessionId;
    focusedLane = lane;
    const entries = sessionsInLane(lane);
    const remembered = focusedSessionByLane[lane];
    const target = entries.find((entry) => entry.sessionId === remembered) || entries[0];
    if (!target) { delete focusedSessionByLane[lane]; saveLaneFocus(); renderSessionBar(); return; }
    focusedSessionByLane[lane] = target.sessionId;
    saveLaneFocus();
    if (state.currentSessionId === target.sessionId) renderSessionBar();
    else await openSessionTab(target.sessionId, cachedSessions.find((item) => item.id === target.sessionId)?.cwd || target.cwd || state.currentCwd || "");
  }

  let laneSwipeTransitionInFlight = false;
  async function switchFocusedLaneFromSwipe(lane: SessionLaneId) {
    if (laneSwipeTransitionInFlight) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      await switchFocusedLane(lane);
      return;
    }
    laneSwipeTransitionInFlight = true;
    const bar = elements.sessionBarEl;
    const animate = (className: string, duration: number) => new Promise<void>((resolve) => {
      bar.classList.add(className);
      window.setTimeout(() => { bar.classList.remove(className); resolve(); }, duration);
    });
    try {
      await animate("lane-swipe-exit", 120);
      // Lane selection and active-session state change synchronously before the
      // session-open request resolves. Render that state now so network latency
      // cannot make the outgoing strip snap back while we wait.
      const switching = switchFocusedLane(lane);
      renderSessionBar();
      await animate("lane-swipe-enter", 160);
      await switching;
    } finally {
      bar.classList.remove("lane-swipe-exit", "lane-swipe-enter");
      laneSwipeTransitionInFlight = false;
    }
  }

  async function openAdjacentPinnedSession(direction: -1 | 1) {
    const pinned = sessionsInLane(focusedLane).map((entry) => ({ id: entry.sessionId, cwd: entry.cwd }));
    if (pinned.length < 2) return;
    const currentIndex = pinned.findIndex((item) => item.id === state.currentSessionId);
    const targetIndex = currentIndex < 0
      ? (direction < 0 ? pinned.length - 1 : 0)
      : (currentIndex + direction + pinned.length) % pinned.length;
    const target = pinned[targetIndex];
    const cached = cachedSessions.find((item) => item.id === target.id);
    await openSessionTab(target.id, cached?.cwd || target.cwd || state.currentCwd || "");
  }

  function moveCurrentSessionToLane(lane: SessionLaneId) {
    const sessionId = state.currentSessionId;
    if (!sessionId) return;
    moveToLane(sessionId, lane, { cwd: cachedSessions.find((item) => item.id === sessionId)?.cwd || laneEntry(sessionId)?.cwd || state.currentCwd });
  }

  function focusedLaneSessionCount() { return sessionsInLane(focusedLane).length; }

  function updateCurrentSessionPinButton() {
    if (!currentSessionPinButton) return;
    const currentId = state.currentSessionId;
    const pinned = Boolean(currentId && isPinned(currentId));
    currentSessionPinButton.hidden = !currentId;
    currentSessionPinButton.disabled = false;
    currentSessionPinButton.classList.toggle("pinned", pinned);
    currentSessionPinButton.title = pinned
      ? "Unpin current session from tab bar"
      : "Pin current session to tab bar";
    currentSessionPinButton.setAttribute("aria-label", currentSessionPinButton.title);
    currentSessionPinButton.setAttribute("aria-pressed", String(pinned));
  }

  function toggleCurrentSessionPin() {
    const currentId = state.currentSessionId;
    if (!currentId) return;
    const live = cachedSessions.find((session) => session.id === currentId);
    if (live) {
      togglePin(live);
      return;
    }
    if (isPinned(currentId)) unpinSession(currentId);
    else moveToLane(currentId, "pinned", { cwd: state.currentCwd });
  }

  // ── Session bar ────────────────────────────────────────────────────────────

  function flushQueuedSessionBarRender(force = false) {
    sessionBarGestureInFlight = false;
    if (!force && !sessionBarRenderQueued) return;
    sessionBarRenderQueued = false;
    renderSessionBar();
  }

  function attachLaneTabReorder(tab: HTMLElement) {
    const bar = elements.sessionBarEl;
    const holdDelayMs = 300;
    const touchMoveTolerancePx = 10;
    const liftDistancePx = 6;
    const edgeZonePx = 48;
    const maxScrollPerFrame = 14;
    const reducedMotion = prefersReducedReorderMotion();
    const settleDurationMs = reducedMotion ? 0 : 180;

    tab.addEventListener("pointerdown", (downEvent) => {
      if (!uiSync.ready || sessionBarGestureInFlight || !downEvent.isPrimary) return;
      if (downEvent.pointerType === "mouse" && downEvent.button !== 0) return;
      if ((downEvent.target as Element | null)?.closest(".sessionBarTabAction")) return;

      const pointerId = downEvent.pointerId;
      const startX = downEvent.clientX;
      const startY = downEvent.clientY;
      let lastClientX = startX;
      let lifted = false;
      let longPressReady = false;
      let pressActive = true;
      let holdTimer: number | undefined;
      let autoScrollFrame: number | undefined;
      let dragFrame: number | undefined;
      let tabs: HTMLElement[] = [];
      let rects: DOMRect[] = [];
      let others: Array<{ tab: HTMLElement; domIndex: number }> = [];
      let originalIndex = -1;
      let newIndex = -1;
      let draggedWidth = 0;
      let minDx = 0;
      let maxDx = 0;
      let scrollLeft0 = 0;
      let maxScrollLeft = 0;
      let barRect: DOMRect | undefined;

      sessionBarGestureInFlight = true;
      if (downEvent.pointerType !== "mouse") tab.classList.add("touch-gesture-active");

      const clearListeners = () => {
        if (holdTimer !== undefined) window.clearTimeout(holdTimer);
        if (autoScrollFrame !== undefined) cancelAnimationFrame(autoScrollFrame);
        if (dragFrame !== undefined) cancelAnimationFrame(dragFrame);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
        tab.removeEventListener("session-inspector-open", onInspectorOpen);
      };

      const finishPress = (delay = 0) => {
        if (!pressActive) return;
        pressActive = false;
        tab.classList.remove("reorder-ready", "touch-gesture-active");
        clearListeners();
        if (delay > 0) window.setTimeout(() => flushQueuedSessionBarRender(), delay);
        else flushQueuedSessionBarRender();
      };

      const updateDrag = () => {
        dragFrame = undefined;
        if (!lifted) return;
        const previousIndex = newIndex;
        const rawDx = (lastClientX - startX) + (bar.scrollLeft - scrollLeft0);
        const dx = Math.min(maxDx, Math.max(minDx, rawDx));
        const center = rects[originalIndex].left + draggedWidth / 2 + dx;
        if (dx <= minDx + 0.5) newIndex = 0;
        else if (dx >= maxDx - 0.5) newIndex = tabs.length - 1;
        else {
          // Resolve an exact center-to-center drop in the drag direction. Without
          // the nudge, moving right stopped on the target's center while moving
          // left reordered, making a natural tab-on-tab drop asymmetric.
          newIndex = insertionIndex(rects, center + Math.sign(rawDx) * 0.5, "x", originalIndex);
        }
        if (newIndex !== previousIndex) navigator.vibrate?.(5);

        tab.style.transform = `translateX(${dx}px) scale(1.06)`;
        for (let position = 0; position < others.length; position += 1) {
          const item = others[position];
          let shift = 0;
          if (item.domIndex > originalIndex && position < newIndex) shift = -draggedWidth;
          else if (item.domIndex < originalIndex && position >= newIndex) shift = draggedWidth;
          item.tab.style.transform = shift ? `translateX(${shift}px)` : "";
        }
      };

      const scheduleDragUpdate = () => {
        if (dragFrame === undefined) dragFrame = requestAnimationFrame(updateDrag);
      };

      const runAutoScroll = () => {
        if (!lifted || !barRect) return;
        const velocity = edgeScrollVelocity(lastClientX, barRect.left, barRect.right, edgeZonePx, maxScrollPerFrame);
        if (velocity !== 0) {
          const nextScrollLeft = Math.min(maxScrollLeft, Math.max(0, bar.scrollLeft + velocity));
          if (nextScrollLeft !== bar.scrollLeft) {
            bar.scrollLeft = nextScrollLeft;
            scheduleDragUpdate();
          }
        }
        autoScrollFrame = requestAnimationFrame(runAutoScroll);
      };

      const lift = () => {
        if (!pressActive || lifted) return;
        tabs = Array.from(bar.querySelectorAll<HTMLElement>(".sessionBarTab.laned"));
        originalIndex = tabs.indexOf(tab);
        if (originalIndex < 0 || tabs.length < 2) {
          finishPress();
          return;
        }

        rects = tabs.map((item) => item.getBoundingClientRect());
        others = tabs.flatMap((item, domIndex) => item === tab ? [] : [{ tab: item, domIndex }]);
        newIndex = originalIndex;
        draggedWidth = rects[originalIndex].width;
        minDx = rects[0].left - rects[originalIndex].left;
        maxDx = rects.at(-1)!.right - draggedWidth - rects[originalIndex].left;
        scrollLeft0 = bar.scrollLeft;
        maxScrollLeft = Math.max(0, bar.scrollWidth - bar.clientWidth);
        barRect = bar.getBoundingClientRect();
        lifted = true;
        tab.classList.remove("reorder-ready");
        if (holdTimer !== undefined) window.clearTimeout(holdTimer);
        try {
          tab.setPointerCapture(pointerId);
        } catch {
          // The pointer may already have been released by the browser.
        }
        bar.classList.add("reordering");
        tab.classList.add("dragging");
        navigator.vibrate?.(10);
        scheduleDragUpdate();
        if (maxScrollLeft > 0) autoScrollFrame = requestAnimationFrame(runAutoScroll);
      };

      const settle = (commit: boolean) => {
        if (!pressActive) return;
        commit = commit && uiSync.ready;
        pressActive = false;
        clearListeners();
        suppressTabClickUntil = performance.now() + 400;
        bar.classList.remove("reordering");
        tab.classList.remove("reorder-ready", "dragging", "touch-gesture-active");
        tab.classList.add("settling");

        let targetOffset = 0;
        if (commit && newIndex > originalIndex) {
          for (let index = originalIndex + 1; index <= newIndex; index += 1) targetOffset += rects[index].width;
        } else if (commit && newIndex < originalIndex) {
          for (let index = newIndex; index < originalIndex; index += 1) targetOffset -= rects[index].width;
        }
        if (commit && newIndex !== originalIndex) targetOffset = rects[newIndex].left - rects[originalIndex].left;
        tab.style.transform = `translateX(${targetOffset}px) scale(1)`;
        if (!commit) {
          for (const item of others) item.tab.style.transform = "";
        }

        window.setTimeout(() => {
          if (commit && uiSync.ready && newIndex !== originalIndex) {
            const visualIds = tabs.map((item) => item.dataset.sessionId).filter((id): id is string => Boolean(id));
            const [draggedId] = visualIds.splice(originalIndex, 1);
            if (draggedId) visualIds.splice(newIndex, 0, draggedId);
            const entriesById = new Map(sessionsInLane(focusedLane).map((entry) => [entry.sessionId, entry]));
            const reordered = visualIds.flatMap((id) => {
              const entry = entriesById.get(id);
              if (!entry) return [];
              entriesById.delete(id);
              return [entry];
            });
            state.lanes = [...reordered, ...entriesById.values(), ...state.lanes.filter((entry) => entry.lane !== focusedLane)];
            syncPinnedProjection();
            persistSessionUiState({ lanes: state.lanes }, draggedId ? {
              kind: "order", field: "lanes", id: draggedId,
              before: visualIds[newIndex + 1], after: visualIds[newIndex - 1],
            } : undefined);
          }
          tab.classList.remove("settling");
          flushQueuedSessionBarRender(true);
        }, settleDurationMs);
      };

      function onPointerMove(event: PointerEvent) {
        if (!pressActive || event.pointerId !== pointerId) return;
        lastClientX = event.clientX;
        const distance = Math.hypot(event.clientX - startX, event.clientY - startY);
        if (!lifted) {
          if (downEvent.pointerType === "mouse" && distance > liftDistancePx) {
            lift();
          } else if (downEvent.pointerType !== "mouse") {
            const dx = event.clientX - startX;
            const dy = event.clientY - startY;
            if (!longPressReady && distance >= touchMoveTolerancePx) {
              // Movement before the hold belongs to the browser. Do not capture
              // it: the overflowing bar must retain native horizontal panning
              // and inertia, and this gesture must not select or reorder a tab.
              finishPress();
            } else if (longPressReady && distance > liftDistancePx) {
              lift();
            }
          }
        }
        if (lifted) {
          event.preventDefault();
          scheduleDragUpdate();
        }
      }

      function onPointerUp(event: PointerEvent) {
        if (!pressActive || event.pointerId !== pointerId) return;
        // Keep the last move coordinate. Chromium's trusted touchEnd can expose
        // clientX=0 after its contact list becomes empty, which otherwise snaps
        // a successfully lifted tab back to the first slot at drop time.
        if (lifted) {
          updateDrag();
          settle(true);
        } else if (longPressReady) {
          suppressTabClickUntil = performance.now() + 400;
          sessionInspector.openAt(tab, tab.dataset.sessionId!, "tab");
          finishPress();
        } else {
          // Keep the old tab alive until the synthetic click following pointerup.
          finishPress(250);
        }
      }

      function onPointerCancel(event: PointerEvent) {
        if (!pressActive || event.pointerId !== pointerId) return;
        if (lifted) settle(false);
        else finishPress();
      }

      function onInspectorOpen() { finishPress(); }
      tab.addEventListener("session-inspector-open", onInspectorOpen);
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      if (downEvent.pointerType !== "mouse") {
        holdTimer = window.setTimeout(() => {
          if (!pressActive) return;
          longPressReady = true;
          tab.classList.add("reorder-ready");
          suppressTabClickUntil = performance.now() + 400;
          navigator.vibrate?.(10);
        }, holdDelayMs);
      }
    });

    tab.addEventListener("touchmove", (event) => {
      // Once a stationary hold has armed, claim subsequent movement before the
      // browser turns it into a native pan/pointercancel. Before that point this
      // listener deliberately does nothing so the strip scrolls normally.
      if (tab.classList.contains("reorder-ready") || tab.classList.contains("dragging")) event.preventDefault();
    }, { passive: false });
    tab.addEventListener("contextmenu", (event) => {
      if (sessionBarGestureInFlight || tab.classList.contains("dragging")) event.preventDefault();
    });
  }

  function patchLaneDrawer() {
    // The bar already defers layout work during reorder. Do the same for the
    // drawer: a just-hydrated transcript must not move a drop target under a
    // held pointer. Projection values keep updating; release paints the latest.
    const entries = laneStructureKey();
    if (document.querySelector(".sessionLaneDrawerBackdrop .sessionLaneDrawerCard.reorder-pressed, .sessionLaneDrawerBackdrop .sessionLaneDrawerCard.dragging")) {
      if (laneDrawerEntries === entries) return;
      // A remote structural mutation wins over the local drag's old DOM order.
      cancelLaneDrawerReorder?.();
    }
    const drawer = document.querySelector<HTMLElement>(".sessionLaneDrawer");
    if (!drawer) return;
    if (laneDrawerEntries !== entries) {
      const search = drawer.querySelector<HTMLInputElement>('input[type="search"]');
      const focusedSearch = document.activeElement === search;
      const scrollTop = drawer.querySelector<HTMLElement>(".sessionLaneDrawerBody")?.scrollTop || 0;
      openLaneDrawer(scrollTop);
      if (focusedSearch) document.querySelector<HTMLInputElement>('.sessionLaneDrawer input[type="search"]')?.focus({ preventScroll: true });
      return;
    }
    drawer.dataset.layout = laneDrawerLayout;
    const query = laneDrawerSearch.trim().toLowerCase();
    for (const card of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) {
      const id = card.dataset.sessionId!;
      const live = cachedSessions.find((item) => item.id === id);
      const running = isSessionRunning(id, Boolean(live?.runtime?.isRunning));
      // Covered conversations can have unread completion even when they are current.
      // Keep that raw unread state; the tab indicator intentionally suppresses it.
      const unread = Boolean(unreadStateForSession(id) || live?.unread);
      const indicator = sessionIndicator(id, { running, unread, includeCurrentUnread: true });
      const waiting = indicator.kind === "waiting";
      // Use the same marker and activity cascade as tabs; remove stale colors.
      for (const name of Array.from(card.classList)) if (name.startsWith("marker-")) card.classList.remove(name);
      const marker = markerForSession(id);
      card.classList.toggle("marked", Boolean(marker));
      card.classList.toggle("current", state.currentSessionId === id);
      if (marker) card.classList.add(`marker-${marker.color}`);
      const title = card.querySelector<HTMLElement>(".sessionLaneDrawerItemTitle")!;
      title.textContent = live ? sessionTitle(live) : titleForSessionId(id);
      const item = card.querySelector<HTMLButtonElement>(".sessionLaneDrawerItem")!;
      item.title = [title.textContent, marker ? `${markerColorLabel(marker.color)} marker` : "", unread ? "Unread activity" : ""].filter(Boolean).join(" · ");
      const preview = responsePreviews.values.get(id);
      const text = preview?.status === "ready" ? (preview.messages?.map((message) => message.text).join("\n") || preview.text) : "";
      const previewElement = card.querySelector<HTMLElement>(".sessionLaneDrawerPreview");
      if (previewElement) renderTranscriptPreview(previewElement, preview, id);
      const status = card.querySelector<HTMLElement>(".sessionLaneDrawerStatus")!;
      status.textContent = running ? "Running" : waiting ? (laneDrawerLayout === "list" ? "Waiting" : "Waiting on workers") : unread ? "Unread" : "Read";
      status.title = indicator.kind === "waiting" ? `Waiting on ${indicator.waiting.count} spawned session${indicator.waiting.count === 1 ? "" : "s"}: ${indicator.waiting.names.join(", ")}` : "";
      status.setAttribute("aria-label", status.title || status.textContent);
      renderSessionActivity(card, indicator);
      const matches = `${title.textContent} ${text} ${noteForSession(id) || ""}`.toLowerCase().includes(query);
      // Current is an anchor, not an unread mutation. Explicit search, lane
      // and bucket constraints still apply to it in both layouts.
      card.hidden = !matches || (!laneDrawerShowRead && id !== state.currentSessionId && !unread && indicator.kind === "none");
      card.querySelector<HTMLButtonElement>(".sessionLaneDragHandle")!.disabled = !uiSync.ready || Boolean(laneDrawerBucketFilter || query || !laneDrawerShowRead);
    }
    for (const section of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")) {
      section.hidden = overviewLane !== "all" && section.dataset.lane !== overviewLane;
      const count = Array.from(section.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")).filter((card) => !card.hidden).length;
      section.querySelector<HTMLElement>(".sessionLaneDrawerCount")!.textContent = String(count);
      let empty = section.querySelector<HTMLElement>(".sessionLaneDrawerEmpty");
      if (!empty) { empty = document.createElement("p"); empty.className = "sessionLaneDrawerEmpty"; section.append(empty); }
      empty.hidden = count > 0;
      empty.textContent = query ? "No matching sessions" : laneDrawerShowRead ? "No sessions" : "No unread or active sessions";
    }
    if (closeLaneDrawer) saveOverviewPreferences();
  }

  function overviewCardAnchor(sessionId: string | null | undefined) {
    if (!sessionId) return;
    const body = document.querySelector<HTMLElement>(".sessionLaneDrawerBody");
    const card = body?.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(sessionId)}"]`);
    if (!body || !card || card.hidden || card.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden) return;
    const bounds = body.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    // Never invent a point from clipped geometry or reuse a previous lane's
    // position. A visible actual card/row center anchors; everything else centers.
    if (rect.width > 0 && rect.height > 0 && x >= Math.max(0, bounds.left) && x <= Math.min(window.innerWidth, bounds.right)
      && y >= Math.max(0, bounds.top) && y <= Math.min(window.innerHeight, bounds.bottom)) return { x, y };
  }

  function openLaneDrawer(scrollTop = 0) {
    // Every call here is a newer explicit intent or a rebuild of that intent.
    // Startup alone uses the immediate restoring path below.
    overviewRestoration.cancel();
    overviewTransition.flush();
    if (closeLaneDrawer) { openLaneDrawerImmediately(scrollTop); return; }
    overviewTransition.run("overview", () => openLaneDrawerImmediately(scrollTop), () => overviewCardAnchor(state.currentSessionId));
  }

  function saveOverviewPreferences(open = overviewIsOpen) {
    writeOverviewPreferences({ open, lane: overviewLane, layout: laneDrawerLayout, showRead: laneDrawerShowRead, search: laneDrawerSearch, bucket: laneDrawerBucketFilter, scrollTop: laneDrawerScrollTop });
  }

  function openLaneDrawerImmediately(scrollTop = 0, restoring = false) {
    const initialOpen = !closeLaneDrawer;
    overviewIsOpen = true;
    const returnFocus = closeLaneDrawer ? laneDrawerReturnFocus : document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
    removeLaneDrawer?.();
    laneDrawerReturnFocus = returnFocus;
    laneDrawerEntries = laneStructureKey();
    if (cachedSessions.length === 0) void refreshSessions().then(() => { if (document.querySelector(".sessionLaneDrawerBackdrop")) patchLaneDrawer(); });
    const backdrop = document.createElement("div");
    backdrop.className = "sessionLaneDrawerBackdrop";
    const drawer = document.createElement("section");
    drawer.className = "sessionLaneDrawer";
    drawer.dataset.singleLane = String(overviewLane !== "all");
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-label", "Session overview");
    drawer.tabIndex = -1;

    const header = document.createElement("header");
    const heading = document.createElement("h2"); heading.textContent = "Sessions";
    const allEntries = overviewLane === "all" ? state.lanes : sessionsInLane(overviewLane);
    const visibleEntries = laneDrawerBucketFilter
      ? allEntries.filter((entry) => markerForSession(entry.sessionId)?.color === laneDrawerBucketFilter)
      : allEntries;
    const summary = document.createElement("span"); summary.className = "sessionLaneDrawerSummary"; summary.textContent = laneDrawerBucketFilter
      ? `${visibleEntries.length} of ${allEntries.length} sessions`
      : String(allEntries.length);
    header.append(heading, summary); drawer.append(header);

    const controls = document.createElement("div"); controls.className = "sessionLaneDrawerControls";
    const search = document.createElement("input"); search.type = "search"; search.placeholder = "Search lanes"; search.setAttribute("aria-label", "Search lanes"); search.value = laneDrawerSearch;
    search.addEventListener("input", () => { cancelLaneDrawerReorder?.(); laneDrawerSearch = search.value; patchLaneDrawer(); updateLaneDrawerVisibility?.(); });
    const iconButton = (name: string, icon: IconName, action: () => void) => {
      const button = document.createElement("button"); button.type = "button"; button.title = name; button.setAttribute("aria-label", name); button.append(iconElement(icon)); button.addEventListener("click", action); return button;
    };
    const showRead = iconButton("Show read", "circle-check", () => { cancelLaneDrawerReorder?.(); laneDrawerShowRead = !laneDrawerShowRead; showRead.setAttribute("aria-pressed", String(laneDrawerShowRead)); patchLaneDrawer(); updateLaneDrawerVisibility?.(); });
    showRead.setAttribute("aria-pressed", String(laneDrawerShowRead));
    const modes = document.createElement("div"); modes.className = "sessionOverviewModes"; modes.setAttribute("role", "group"); modes.setAttribute("aria-label", "View mode");
    for (const mode of ["cards", "list"] as const) {
      const button = iconButton(mode === "cards" ? "Cards" : "List", mode === "cards" ? "layout-grid" : "list", () => { cancelLaneDrawerReorder?.(); laneDrawerLayout = mode; openLaneDrawer(body.scrollTop); document.querySelector<HTMLButtonElement>(`.sessionOverviewModes [aria-label="${mode === "cards" ? "Cards" : "List"}"]`)?.focus({ preventScroll: true }); });
      button.setAttribute("aria-pressed", String(laneDrawerLayout === mode)); modes.append(button);
    }
    const recents = iconButton("Recents and unassigned sessions", "history", () => closeLaneDrawer?.(() => setSessionDrawerOpen(true), null));
    header.append(recents);
    const tabs = document.createElement("div"); tabs.className = "sessionOverviewTabs"; tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Session lanes");
    const selectLane = (id: string) => { cancelLaneDrawerReorder?.(); overviewLane = id; openLaneDrawer(); const selected = document.querySelector<HTMLButtonElement>(`.sessionOverviewTabs [data-lane="${CSS.escape(id)}"]`); selected?.focus({ preventScroll: true }); selected?.scrollIntoView({ block: "nearest", inline: "nearest" }); };
    for (const definition of [{ id: "all", name: "All lanes" }, ...state.laneDefinitions]) {
      const tab = document.createElement("button"); tab.type = "button"; tab.dataset.lane = definition.id; tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", String(overviewLane === definition.id)); tab.tabIndex = overviewLane === definition.id ? 0 : -1; tab.textContent = definition.name; tab.title = definition.name;
      tab.addEventListener("click", () => selectLane(definition.id)); tabs.append(tab);
    }
    tabs.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const buttons = Array.from(tabs.querySelectorAll<HTMLButtonElement>("button")); const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
      event.preventDefault(); selectLane(buttons[next].dataset.lane!);
    });
    const create = iconButton("Create lane", "plus", () => {
      openSessionNoteEditor("Create lane", "", async (value) => {
        const name = laneName(value)!;
        const definition = { id: `lane-${crypto.randomUUID()}`, name };
        if (await persistSessionUiState({ laneDefinitions: [...state.laneDefinitions, definition] })) { overviewLane = definition.id; openLaneDrawer(); document.querySelector<HTMLElement>('.sessionOverviewTabs [aria-selected="true"]')?.focus({ preventScroll: true }); }
      }, value => laneName(value) ? undefined : "Use a lane name of 1–40 characters without control characters.");
    });
    create.disabled = !uiSync.ready;
    const laneNavigation = document.createElement("div"); laneNavigation.className = "sessionOverviewNavigation"; laneNavigation.append(tabs, create); drawer.append(laneNavigation);
    controls.append(search, showRead, modes); drawer.append(controls);

    const filters = document.createElement("div"); filters.className = "sessionLaneDrawerBucketFilters"; filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "Filter lanes by bucket");
    const allBuckets = document.createElement("button"); allBuckets.type = "button"; allBuckets.className = `sessionLaneDrawerBucketFilterAll${laneDrawerBucketFilter ? "" : " selected"}`; allBuckets.textContent = "All"; allBuckets.setAttribute("aria-pressed", String(!laneDrawerBucketFilter)); allBuckets.addEventListener("click", () => { laneDrawerBucketFilter = undefined; openLaneDrawer(); }); filters.append(allBuckets);
    for (const color of bucketColors()) {
      const selected = laneDrawerBucketFilter === color.id;
      const button = document.createElement("button"); button.type = "button"; button.className = `sessionLaneDrawerBucketFilter marker-${color.id}${selected ? " selected" : ""}`;
      const label = markerColorLabel(color.id); button.title = label; button.setAttribute("aria-label", `Show ${label} bucket`); button.setAttribute("aria-pressed", String(selected));
      const swatch = document.createElement("span"); swatch.setAttribute("aria-hidden", "true"); const text = document.createElement("span"); text.textContent = label; button.append(swatch, text);
      button.addEventListener("click", () => { laneDrawerBucketFilter = selected ? undefined : color.id; openLaneDrawer(); }); filters.append(button);
    }
    {
      const buckets = document.createElement("details"); buckets.className = "sessionOverviewBuckets";
      const toggle = document.createElement("summary"); toggle.append(iconElement("funnel")); toggle.title = "Filter lanes by bucket"; toggle.setAttribute("role", "button"); toggle.setAttribute("aria-label", "Filter lanes by bucket"); toggle.setAttribute("aria-expanded", "false");
      buckets.addEventListener("toggle", () => toggle.setAttribute("aria-expanded", String(buckets.open)));
      if (laneDrawerBucketFilter) { toggle.className = "selected"; toggle.title = `Filtered to ${markerColorLabel(laneDrawerBucketFilter)} bucket`; }
      buckets.append(toggle, filters); controls.append(buckets);
    }

    const body = document.createElement("div"); body.className = "sessionLaneDrawerBody";
    body.addEventListener("scroll", () => { laneDrawerScrollTop = body.scrollTop; saveOverviewPreferences(); }, { passive: true });
    let cancelActiveReorder: (() => void) | undefined;
    cancelLaneDrawerReorder = () => cancelActiveReorder?.();
    for (const lane of laneOrder()) {
      const entries = sessionsInLane(lane).filter((entry) => !laneDrawerBucketFilter || markerForSession(entry.sessionId)?.color === laneDrawerBucketFilter);
      const section = document.createElement("section"); section.className = `sessionLaneDrawerSection lane-${lane}`; section.dataset.lane = lane;
      const laneHeading = document.createElement("div"); laneHeading.className = "sessionLaneDrawerHeading"; laneHeading.setAttribute("role", "button"); laneHeading.tabIndex = 0; laneHeading.title = `Switch to ${laneLabel(lane)}`; laneHeading.append(sessionLaneIcon(lane));
      const activateLane = () => closeLaneDrawer?.(() => { void switchFocusedLane(lane); }, null);
      laneHeading.addEventListener("click", activateLane);
      laneHeading.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activateLane(); } });
      const laneLabelElement = document.createElement("strong"); laneLabelElement.textContent = laneLabel(lane);
      const count = document.createElement("span"); count.className = "sessionLaneDrawerCount"; count.textContent = String(entries.length); laneHeading.append(laneLabelElement, count);
      if (lane === focusedLane) { const more = document.createElement("span"); more.className = "sessionLaneDrawerMore"; more.textContent = "in tab bar"; laneHeading.append(more); }
      section.append(laneHeading);
      if (entries.length === 0) { const empty = document.createElement("p"); empty.className = "sessionLaneDrawerEmpty"; empty.textContent = laneDrawerBucketFilter ? `No ${markerColorLabel(laneDrawerBucketFilter)} sessions` : "No sessions"; section.append(empty); }
      for (const entry of entries) {
        const live = cachedSessions.find((item) => item.id === entry.sessionId);
        const card = document.createElement("div"); card.className = `sessionLaneDrawerCard${state.currentSessionId === entry.sessionId ? " current" : ""}`; card.dataset.sessionId = entry.sessionId; card.dataset.lane = lane;
        let suppressOpenUntil = 0;
        const open = document.createElement("button"); open.type = "button"; open.className = "sessionLaneDrawerItem";
        const copy = document.createElement("span"); copy.className = "sessionLaneDrawerItemCopy";
        const title = document.createElement("span"); title.className = "sessionLaneDrawerItemTitle"; title.textContent = live ? sessionTitle(live) : titleForSessionId(entry.sessionId); copy.append(title);
        const sessionNote = noteForSession(entry.sessionId);
        if (sessionNote && laneDrawerLayout === "cards") { const note = document.createElement("span"); note.className = "sessionLaneDrawerItemNote"; note.textContent = sessionNote; copy.append(note); }
        const meta = document.createElement("span"); meta.className = "sessionLaneDrawerItemMeta";
        const marker = markerForSession(entry.sessionId);
        // List rows use the tab's marked background/title cascade, not a
        // second dot that can be mistaken for unread activity.
        if (marker && laneDrawerLayout === "cards") { const bucket = document.createElement("span"); bucket.className = `sessionLaneDrawerBucket marker-${marker.color}`; bucket.title = `${markerColorLabel(marker.color)} bucket`; meta.append(bucket); }
        if (live?.modified) { const age = document.createElement("span"); age.textContent = formatRelativeTime(live.modified); meta.append(age); }
        if (isStale(entry)) { const stale = document.createElement("span"); stale.className = "sessionStaleBadge"; stale.textContent = "stale"; meta.append(stale); }
        const status = document.createElement("span"); status.className = "sessionLaneDrawerStatus"; meta.append(status);
        if (laneDrawerLayout === "cards") { const preview = document.createElement("span"); preview.className = "sessionLaneDrawerPreview"; copy.append(preview); }
        copy.append(meta); open.append(copy);
        open.addEventListener("click", () => { if (performance.now() < suppressOpenUntil) return; closeLaneDrawer?.(() => { void openSessionTab(entry.sessionId, live?.cwd || entry.cwd || state.currentCwd); }, entry.sessionId); });
        card.append(open);
        const dragHandle = document.createElement("button"); dragHandle.type = "button"; dragHandle.className = "sessionLaneDragHandle"; dragHandle.disabled = Boolean(laneDrawerBucketFilter) || !uiSync.ready; dragHandle.title = laneDrawerBucketFilter ? "Show all buckets to reorder sessions" : "Drag to reorder or move between lanes"; dragHandle.setAttribute("aria-label", dragHandle.title); dragHandle.textContent = "⠿"; card.append(dragHandle);
        let dragPointer: number | undefined; let dragStartY = 0; let dragClientY = 0; let dragScrollTop = 0; let dragging = false; let originLane: SessionLaneId = lane;
        let dragRect: DOMRect | undefined; let destinationSlot: HTMLElement | undefined; let dragFrame: number | undefined;
        const reducedReorderMotion = prefersReducedReorderMotion();
        const clearDragFrame = () => { if (dragFrame !== undefined) cancelAnimationFrame(dragFrame); dragFrame = undefined; };
        const clearFloatingStyles = () => {
          Object.assign(card.style, { position: "", left: "", top: "", width: "", height: "", margin: "", transform: "" });
        };
        const finishDrag = () => {
          if (dragPointer === undefined) return;
          if (!uiSync.ready || laneDrawerEntries !== laneStructureKey()) { cancelDrag(); return; }
          clearDragFrame();
          if (dragging && destinationSlot) {
            suppressOpenUntil = performance.now() + 350;
            const painted = card.getBoundingClientRect();
            destinationSlot.replaceWith(card); destinationSlot = undefined;
            clearFloatingStyles();
            if (!reducedReorderMotion) {
              const natural = card.getBoundingClientRect();
              card.style.transition = "none";
              card.style.transform = `translate(${painted.left - natural.left}px, ${painted.top - natural.top}px)`;
              requestAnimationFrame(() => { card.style.transition = ""; card.style.transform = ""; });
            }
            card.classList.remove("dragging"); card.classList.add("settling");
            window.setTimeout(() => card.classList.remove("settling"), reducedReorderMotion ? 0 : 180);
            const byId = new Map(state.lanes.map((item) => [item.sessionId, item]));
            const orderedIds = laneOrder().flatMap((laneId) =>
              Array.from(drawer.querySelectorAll<HTMLElement>(`.sessionLaneDrawerSection[data-lane="${laneId}"] .sessionLaneDrawerCard`)).map((node) => node.dataset.sessionId!).filter(Boolean));
            const nextLanes = orderedIds.map((id) => {
              const item = byId.get(id)!; const nextLane = drawer.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(id)}"]`)?.dataset.lane as SessionLaneId || item.lane;
              return { ...item, lane: nextLane, since: item.lane === nextLane ? item.since : new Date().toISOString() };
            });
            const moved = nextLanes.find((item) => item.sessionId === entry.sessionId);
            if (moved && moved.lane !== entry.lane) {
              if (focusedSessionByLane[entry.lane] === entry.sessionId) delete focusedSessionByLane[entry.lane];
              if (entry.sessionId === state.currentSessionId) {
                focusedLane = moved.lane;
                focusedSessionByLane[moved.lane] = entry.sessionId;
              }
              saveLaneFocus();
            }
            state.lanes = nextLanes;
            const movedIndex = nextLanes.findIndex((item) => item.sessionId === entry.sessionId);
            commitLanes(movedIndex >= 0 ? {
              kind: "order", field: "lanes", id: entry.sessionId,
              before: nextLanes[movedIndex + 1]?.sessionId, after: nextLanes[movedIndex - 1]?.sessionId,
            } : undefined);
            if (moved?.lane === "parked" && entry.lane !== "parked" && !noteForSession(entry.sessionId)) requestAnimationFrame(() => promptForParkedNote(entry.sessionId));
          }
          card.classList.remove("reorder-pressed");
          dragPointer = undefined; dragging = false; dragRect = undefined;
          if (cancelActiveReorder === cancelDrag) cancelActiveReorder = undefined;
          responsePreviews.refresh();
        };
        const paintDrag = () => {
          dragFrame = undefined;
          if (!dragging || !dragRect || !destinationSlot) return;
          const bodyRect = body.getBoundingClientRect();
          if (dragClientY < bodyRect.top + 48) body.scrollTop -= 18;
          else if (dragClientY > bodyRect.bottom - 48) body.scrollTop += 18;
          const sections = Array.from(drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")).filter(section => !section.hidden);
          const targetSection = sections.reduce((target, candidate) => candidate.querySelector<HTMLElement>(".sessionLaneDrawerHeading")!.getBoundingClientRect().top <= dragClientY ? candidate : target, sections[0]);
          const siblings = Array.from(targetSection.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard"));
          const before = siblings.find((node) => dragClientY < node.getBoundingClientRect().top + node.offsetHeight / 2);
          if (destinationSlot.parentElement !== targetSection || destinationSlot.nextElementSibling !== (before || null)) {
            const cards = Array.from(drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard"));
            animateReorderLayout(cards, () => targetSection.insertBefore(destinationSlot!, before || null), { exclude: card, reducedMotion: reducedReorderMotion });
          }
          card.dataset.lane = targetSection.dataset.lane as SessionLaneId;
          const scrollDelta = body.scrollTop - dragScrollTop;
          let translateY = dragClientY - dragStartY + scrollDelta;
          const scale = reducedReorderMotion ? "" : " scale(1.015)";
          card.style.transform = `translateY(${translateY}px)${scale}`;
          translateY += dragRect.top + dragClientY - dragStartY - card.getBoundingClientRect().top;
          card.style.transform = `translateY(${translateY}px)${scale}`;
        };
        const moveDrag = (event: PointerEvent) => {
          if (dragPointer !== event.pointerId) return;
          dragClientY = event.clientY;
          if (!dragging && Math.abs(dragClientY - dragStartY) < 8) return;
          if (!dragging) {
            dragRect = card.getBoundingClientRect(); dragScrollTop = body.scrollTop; originLane = card.dataset.lane as SessionLaneId || lane;
            destinationSlot = document.createElement("div"); destinationSlot.className = "sessionLaneDrawerDropSlot"; destinationSlot.style.height = `${dragRect.height}px`;
            dragging = true; card.after(destinationSlot); backdrop.append(card);
            Object.assign(card.style, { position: "fixed", left: `${dragRect.left}px`, top: `${dragRect.top}px`, width: `${dragRect.width}px`, height: `${dragRect.height}px`, margin: "0" });
            const fixedRect = card.getBoundingClientRect();
            card.style.left = `${dragRect.left + dragRect.left - fixedRect.left}px`; card.style.top = `${dragRect.top + dragRect.top - fixedRect.top}px`;
            suppressOpenUntil = performance.now() + 350; card.classList.add("dragging"); card.classList.remove("reorder-pressed");
          }
          event.preventDefault();
          if (dragFrame === undefined) dragFrame = requestAnimationFrame(paintDrag);
        };
        const cancelOnBlur = () => cancelDrag();
        const removeDragListeners = () => { window.removeEventListener("pointermove", moveDrag); window.removeEventListener("pointerup", endDrag); window.removeEventListener("pointercancel", cancelDrag); window.removeEventListener("blur", cancelOnBlur); };
        const endDrag = (event: PointerEvent) => { if (dragPointer !== event.pointerId) return; removeDragListeners(); paintDrag(); finishDrag(); };
        const cancelDrag = (event?: PointerEvent) => {
          if (dragPointer === undefined) return;
          if (event && dragPointer !== event.pointerId) return;
          removeDragListeners(); clearDragFrame(); destinationSlot?.remove(); destinationSlot = undefined;
          const originSection = drawer.querySelector<HTMLElement>(`.sessionLaneDrawerSection[data-lane="${originLane}"]`);
          if (originSection) {
            const originIds = state.lanes.filter((item) => item.lane === originLane).map((item) => item.sessionId);
            const originIndex = originIds.indexOf(entry.sessionId);
            const nextCard = originIds.slice(originIndex + 1).map((id) => originSection.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(id)}"]`)).find(Boolean) || null;
            originSection.insertBefore(card, nextCard);
          }
          card.dataset.lane = originLane; clearFloatingStyles(); card.classList.remove("dragging", "settling", "reorder-pressed");
          dragPointer = undefined; dragging = false; dragRect = undefined;
          if (cancelActiveReorder === cancelDrag) cancelActiveReorder = undefined;
          responsePreviews.refresh();
        };
        dragHandle.addEventListener("lostpointercapture", () => cancelDrag());
        card.addEventListener("session-inspector-open", () => cancelDrag());
        dragHandle.addEventListener("pointerdown", (event) => {
          if (!uiSync.ready || dragPointer !== undefined || (event.pointerType === "mouse" && event.button !== 0)) return;
          cancelActiveReorder?.(); cancelActiveReorder = cancelDrag;
          dragPointer = event.pointerId; dragStartY = dragClientY = event.clientY; originLane = card.dataset.lane as SessionLaneId || lane; card.classList.add("reorder-pressed");
          window.addEventListener("pointermove", moveDrag, { passive: false }); window.addEventListener("pointerup", endDrag); window.addEventListener("pointercancel", cancelDrag); window.addEventListener("blur", cancelOnBlur);
        });
        sessionInspector.attach(card, entry.sessionId, "lane");
        if (live) { const actions = document.createElement("button"); actions.type = "button"; actions.className = "sessionLaneDrawerActions"; actions.textContent = "⋯"; actions.title = "Session actions"; actions.setAttribute("aria-label", actions.title); actions.addEventListener("click", (event) => { event.stopPropagation(); sessionInspector.openAt(actions, entry.sessionId, "lane"); }); card.append(actions); }
        section.append(card);
      }
      body.append(section);
    }
    drawer.append(body);
    backdrop.append(drawer); document.body.append(backdrop);
    const close = iconButton("Close session overview", "x", () => closeLaneDrawer?.()); header.append(close);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) return;
      if (event.key === "Escape") {
        const buckets = drawer.querySelector<HTMLDetailsElement>(".sessionOverviewBuckets[open]");
        if (buckets) { event.preventDefault(); buckets.open = false; buckets.querySelector("summary")?.focus(); return; }
        closeLaneDrawer?.();
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(drawer.querySelectorAll<HTMLElement>('button:not(:disabled), input, summary, [tabindex="0"]')).filter((node) => node.getClientRects().length);
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === drawer)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === drawer)) { event.preventDefault(); first?.focus(); }
    };
    const visibleCards = new Set<string>();
    // User filters/layout changes take effect before the next observer frame;
    // register their actual viewport immediately so a racing wire update is not lost.
    updateLaneDrawerVisibility = () => {
      const bounds = body.getBoundingClientRect(); visibleCards.clear();
      for (const card of body.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) {
        if (card.hidden || card.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden) continue;
        const rect = card.getBoundingClientRect();
        if (rect.bottom > bounds.top && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right) visibleCards.add(card.dataset.sessionId!);
      }
      responsePreviews.visible(laneDrawerLayout === "cards" ? [...visibleCards] : []);
    };
    const observer = new IntersectionObserver((entries) => {
      if (!backdrop.isConnected) return;
      for (const entry of entries) {
        const card = entry.target as HTMLElement;
        if (entry.isIntersecting && !card.hidden && !card.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden) visibleCards.add(card.dataset.sessionId!);
        else visibleCards.delete(card.dataset.sessionId!);
      }
      responsePreviews.visible(laneDrawerLayout === "cards" ? [...visibleCards] : []);
    }, { root: body });
    const removeCloseGesture = installOverviewGesture(drawer, () => closeLaneDrawer?.(), "out");
    removeLaneDrawer = () => { removeCloseGesture(); cancelActiveReorder?.(); cancelLaneDrawerReorder = undefined; observer.disconnect(); updateLaneDrawerVisibility = undefined; window.removeEventListener("keydown", onKeyDown); responsePreviews.close(); backdrop.remove(); closeLaneDrawer = undefined; removeLaneDrawer = undefined; const target = laneDrawerReturnFocus?.isConnected ? laneDrawerReturnFocus : document.querySelector<HTMLElement>(".sessionOverviewButton"); laneDrawerReturnFocus = undefined; if (!document.querySelector(".sessionNoteEditorBackdrop,.sessionInspectorBackdrop")) target?.focus({ preventScroll: true }); };
    closeLaneDrawer = (select, anchorSessionId = state.currentSessionId) => {
      overviewRestoration.cancel();
      laneDrawerScrollTop = body.scrollTop;
      overviewIsOpen = false;
      saveOverviewPreferences(false);
      overviewTransition.run("session", () => { removeLaneDrawer?.(); select?.(); }, () => overviewCardAnchor(anchorSessionId));
    };
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) closeLaneDrawer?.(); });
    window.addEventListener("keydown", onKeyDown);
    responsePreviews.open([]);
    patchLaneDrawer();
    // Restore before yielding: snapshot capture may defer rAF until after the
    // user has already searched/scrolled the newly connected overview.
    body.scrollTop = scrollTop;
    // Only a fresh open reveals the selected anchor. Rebuilds, live patches,
    // filters and layout switches retain their existing scroll choices. Scroll
    // the body alone: scrollIntoView can also move the covered conversation.
    if (initialOpen && !restoring) {
      const selected = body.querySelector<HTMLElement>(".sessionLaneDrawerCard.current");
      if (selected && !selected.hidden && !selected.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden) {
        const bounds = body.getBoundingClientRect();
        const rect = selected.getBoundingClientRect();
        if (rect.top < bounds.top) body.scrollTop += rect.top - bounds.top;
        else if (rect.bottom > bounds.bottom) body.scrollTop += Math.min(rect.top - bounds.top, rect.bottom - bounds.bottom);
      }
    }
    laneDrawerScrollTop = body.scrollTop;
    saveOverviewPreferences(true);
    updateLaneDrawerVisibility();
    for (const card of body.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) observer.observe(card);
    requestAnimationFrame(() => { if (!backdrop.isConnected) return; backdrop.classList.add("open"); if (!restoring && !drawer.contains(document.activeElement) && !document.querySelector(".sessionNoteEditorBackdrop,.sessionInspectorBackdrop")) drawer.focus({ preventScroll: true }); });
  }

  function renderSessionBar() {
    // Runtime events arrive per token; share the projection's 100ms paint gate.
    if (closeLaneDrawer) responsePreviews.refresh();
    if (sessionBarGestureInFlight) {
      sessionBarRenderQueued = true;
      return;
    }
    const bar = elements.sessionBarEl;
    const laneEntries = sessionsInLane(focusedLane).map((entry) => ({ id: entry.sessionId, cwd: entry.cwd }));
    updateSessionButtonUnread();

    const currentId = state.currentSessionId;
    const currentIsInFocusedLane = Boolean(currentId && laneEntries.some((entry) => entry.id === currentId));
    const renderedIds = [...laneEntries.map((entry) => entry.id), ...(currentId && !currentIsInFocusedLane ? [currentId] : [])];
    const barRenderKey = JSON.stringify({
      focusedLane,
      laneDefinitions: state.laneDefinitions,
      currentId,
      laneEntries,
      tabs: renderedIds.map((sessionId) => {
        const live = cachedSessions.find((session) => session.id === sessionId);
        const running = (state.sessionsById[sessionId]?.runtime ?? live?.runtime)?.isRunning
          ?? (sessionId === currentId ? sessionRuntime(state).isRunning : false);
        const indicator = sessionIndicator(sessionId, { running, unread: live?.unread });
        return {
          sessionId,
          title: live ? sessionTitle(live) : titleForSessionId(sessionId),
          cwd: live?.cwd || laneEntries.find((entry) => entry.id === sessionId)?.cwd || state.currentCwd,
          running,
          indicator: indicator.kind,
          waiting: indicator.kind === "waiting" ? indicator.waiting.names : undefined,
          marker: markerForSession(sessionId)?.color,
          note: noteForSession(sessionId),
          origin: originParentOf(sessionId),
        };
      }),
    });
    if (barRenderKey === lastSessionBarRenderKey) {
      updateCurrentSessionPinButton();
      return;
    }
    lastSessionBarRenderKey = barRenderKey;

    if (laneEntries.length === 0 && !currentId) {
      bar.hidden = true;
      document.body.classList.remove("hasPinnedSessions");
      updateCurrentSessionPinButton();
      return;
    }

    bar.hidden = false;
    document.body.classList.add("hasPinnedSessions");
    bar.textContent = "";
    let laneSwipe: { id: number; x: number; y: number } | undefined;
    bar.onpointerdown = (event) => { if (event.pointerType !== "mouse") laneSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY }; };
    const continueLaneSwipe = (event: PointerEvent) => {
      if (!laneSwipe || laneSwipe.id !== event.pointerId) return;
      const dx = Math.abs(event.clientX - laneSwipe.x); const dy = event.clientY - laneSwipe.y;
      // The bar sits at the viewport edge, so recognize a short, strongly
      // vertical flick as soon as it crosses the threshold. Waiting for
      // pointerup loses the gesture when tab-drag cleanup rerenders the bar.
      if (dy < 16 || dx > 12 || dx > dy * 0.55) return;
      laneSwipe = undefined;
      suppressTabClickUntil = performance.now() + 400;
      const order = laneOrder();
      const next = order[(order.indexOf(focusedLane) + 1) % order.length];
      void switchFocusedLaneFromSwipe(next);
    };
    bar.onpointermove = continueLaneSwipe;
    bar.onpointerup = (event) => { continueLaneSwipe(event); laneSwipe = undefined; };
    bar.onpointercancel = () => { laneSwipe = undefined; };
    const overview = document.createElement("button"); overview.type = "button"; overview.className = "sessionOverviewButton"; overview.title = "Session overview"; overview.setAttribute("aria-label", overview.title); overview.append(iconElement("layout-grid")); overview.addEventListener("click", () => { openLaneDrawer(); }); bar.append(overview);

    updateCurrentSessionPinButton();

    let activeTab: HTMLElement | undefined;
    const appendTab = (sessionId: string, label: string, cwd: string, options: { laned: boolean; running?: boolean; unread?: boolean }) => {
      const isActive = currentId === sessionId;
      const indicator = sessionIndicator(sessionId, { running: options.running, unread: options.unread });
      const unread = indicator.kind === "unread";
      const markerColor = colorForMarker(markerForSession(sessionId)?.color);
      const tab = document.createElement("div");
      tab.className = `sessionBarTab${focusedLane !== "pinned" ? " away" : ""}${isActive ? " active" : ""}${unread ? " unread" : ""}${options.running ? " running" : ""}${options.laned ? ` laned${focusedLane === "pinned" ? " pinned" : ""}` : " temporary"}${markerColor ? ` marked marker-${markerColor.id}` : ""}`;
      tab.dataset.sessionId = sessionId;
      // Give the reorder gesture a clear head start; a stationary hold still
      // opens the Inspector, while hold-and-move reliably becomes a drag.
      sessionInspector.attach(tab, sessionId, "tab", 650, options.laned ? "external" : "inspector");
      if (options.laned) attachLaneTabReorder(tab);
      if (isActive) activeTab = tab;
      renderSessionActivity(tab, indicator);

      const open = document.createElement("button");
      open.type = "button";
      open.className = "sessionBarTabOpen";
      if (isActive) open.setAttribute("aria-current", "page");
      const sessionNote = noteForSession(sessionId);
      open.title = [label, sessionNote ? `Note: ${sessionNote}` : "", markerColor ? `${markerColor.label} marker` : "", unread ? "Unread activity" : ""].filter(Boolean).join(" · ");

      const labelEl = document.createElement("span");
      labelEl.className = "sessionBarTabLabel";
      labelEl.textContent = label;
      open.append(labelEl);
      if (sessionNote) {
        const noteIndicator = document.createElement("span");
        noteIndicator.className = "sessionBarNoteIndicator";
        noteIndicator.title = sessionNote;
        noteIndicator.setAttribute("aria-hidden", "true");
        open.append(noteIndicator);
      }
      if (originParentOf(sessionId)) {
        const lineage = document.createElement("span");
        lineage.className = "sessionBarLineageGlyph";
        lineage.textContent = "⑂";
        lineage.title = "Spawned by another session";
        lineage.setAttribute("aria-hidden", "true");
        open.prepend(lineage);
      }
      if (unread) {
        const unreadDot = document.createElement("span");
        unreadDot.className = "sessionUnreadDot sessionBarUnreadDot";
        unreadDot.title = "Unread activity";
        unreadDot.setAttribute("aria-hidden", "true");
        open.append(unreadDot);
      }
      open.addEventListener("click", (event) => {
        if (performance.now() < suppressTabClickUntil) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        void openSessionTab(sessionId, cwd);
      });
      tab.append(open);

      if (options.laned) {
        const close = document.createElement("button");
        close.type = "button";
        close.className = "sessionBarTabAction";
        close.title = focusedLane === "pinned" ? "Unpin tab" : `Remove from ${laneLabel(focusedLane)}`;
        close.setAttribute("aria-label", `${close.title}: ${label}`);
        setIcon(close, "x");
        close.addEventListener("click", () => focusedLane === "pinned" ? unpinSession(sessionId) : removeFromLanes(sessionId));
        tab.append(close);
      } else {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "sessionBarTabAction";
        pin.title = "Pin tab";
        pin.setAttribute("aria-label", `Pin ${label}`);
        setIcon(pin, "pin");
        pin.addEventListener("click", toggleCurrentSessionPin);
        tab.append(pin);
      }

      bar.append(tab);
    };

    for (const pinnedEntry of laneEntries) {
      const live = cachedSessions.find((s) => s.id === pinnedEntry.id);
      appendTab(
        pinnedEntry.id,
        titleForSessionId(pinnedEntry.id),
        live?.cwd || pinnedEntry.cwd || state.currentCwd,
        { laned: true, running: (state.sessionsById[pinnedEntry.id]?.runtime ?? live?.runtime)?.isRunning ?? false, unread: live?.unread },
      );
    }

    if (currentId && !currentIsInFocusedLane) {
      const live = cachedSessions.find((s) => s.id === currentId);
      if (laneEntries.length > 0) {
        const separator = document.createElement("div");
        separator.className = "sessionBarSeparator";
        separator.setAttribute("aria-hidden", "true");
        bar.append(separator);
      }
      appendTab(currentId, live ? sessionTitle(live) : titleForSessionId(currentId), live?.cwd || state.currentCwd, {
        laned: false,
        running: (state.sessionsById[currentId]?.runtime ?? live?.runtime)?.isRunning ?? sessionRuntime(state).isRunning,
        unread: live?.unread,
      });
    }

    if (activeTab) {
      requestAnimationFrame(() => activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    }
  }

  // ── Session actions ───────────────────────────────────────────────────────

  function closeOpenSessionActionsMenu() {
    closeSessionActionsMenu?.();
    closeSessionActionsMenu = undefined;
  }

  async function deleteSession(item: SessionInfo, cwd: string) {
    if (item.isCurrent) throw new Error("Switch to another session before deleting the current session.");
    if (item.runtime?.isRunning) throw new Error("Wait for the session to finish before deleting it.");

    const title = sessionTitle(item);
    if (!window.confirm(`Delete session “${title}”?`)) return;

    const res = await fetch("/api/sessions/delete", {
      method: "POST",
      headers: api.headers(),
      body: JSON.stringify({ sessionId: item.id, cwd: item.cwd || cwd, activeSessionId: state.currentSessionId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || await res.text());

    cachedSessions = cachedSessions.filter((session) => session.id !== item.id);
    pendingAutoPins.delete(item.id);
    sessionState.remove(item.id);
    state.lanes = state.lanes.filter((entry) => entry.sessionId !== item.id);
    state.sessionNotes = state.sessionNotes.filter((entry) => entry.sessionId !== item.id);
    syncPinnedProjection();
    state.sessionMarkers = state.sessionMarkers.filter((marker) => marker.sessionId !== item.id);
    if (data.id === item.id) uiSync.hideDeletedSession(item.id);
    renderSessionList(cachedSessions);
    renderSessionBar();
    const warning = sessionUiMutationWarning(data);
    if (warning) options.onUiStateUnavailable?.(warning);
    addMessage("system", data.disposition === "trashed" ? "Session moved to trash." : "Session deleted.");
  }

  function getSessionActions(item: SessionInfo, cwd: string): SessionAction[] {
    const deleteDisabledReason = item.isCurrent
      ? "Switch to another session before deleting the current session"
      : item.runtime?.isRunning
        ? "Wait for the session to finish before deleting it"
        : undefined;
    const pinned = isPinned(item.id);
    const lane = laneOf(item.id);
    return [
      {
        id: unreadStateForSession(item.id) ? "mark-read" : "mark-unread",
        label: unreadStateForSession(item.id) ? "Mark as read" : "Mark as unread",
        run: () => unreadStateForSession(item.id) ? markSessionRead(item.id) : markSessionUnread(item.id),
      },
      ...laneOrder().map((target) => ({ id: `lane-${target}`, label: `${lane === target ? "✓ " : ""}Move to ${laneLabel(target)}`, icon: target === "pinned" ? "pin" as IconName : undefined, run: () => moveToLane(item.id, target, { cwd: item.cwd || cwd }) })),
      { id: "edit-session-note", label: noteForSession(item.id) ? "Edit note" : "Add note", run: () => editSessionNote(item.id) },
      ...(lane ? [
        { id: "drop-lane", label: "Remove from lanes", run: () => removeFromLanes(item.id) },
      ] : []),
      {
        id: pinned ? "unpin" : "pin",
        label: pinned ? "Unpin from tab bar" : "Pin to tab bar",
        icon: "pin",
        run: () => togglePin(item),
      },
      {
        id: "delete",
        label: "Delete",
        icon: "trash-2",
        danger: true,
        disabled: Boolean(deleteDisabledReason),
        disabledReason: deleteDisabledReason,
        run: () => deleteSession(item, cwd),
      },
    ];
  }

  function buildSessionMarkerActionRow(item: SessionInfo) {
    const marker = markerForSession(item.id);
    const row = document.createElement("div");
    row.className = "sessionActionsMarkerRow";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Session marker color");

    const label = document.createElement("span");
    label.className = "sessionActionsMarkerLabel";
    label.textContent = "Marker";
    row.append(label);

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = `sessionActionsMarkerButton clear${marker ? "" : " selected"}`;
    clear.title = marker ? "Clear marker" : "No marker";
    clear.setAttribute("aria-label", clear.title);
    clear.setAttribute("aria-pressed", String(!marker));
    clear.textContent = "○";
    clear.addEventListener("click", () => {
      closeOpenSessionActionsMenu();
      clearSessionMarker(item.id);
    });
    row.append(clear);

    for (const color of bucketColors()) {
      const selected = marker?.color === color.id;
      const button = document.createElement("button");
      button.type = "button";
      button.className = `sessionActionsMarkerButton marker-${color.id}${selected ? " selected" : ""}`;
      button.title = selected ? `${markerColorLabel(color.id)} marker selected` : `Mark ${markerColorLabel(color.id)}`;
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(selected));
      const swatch = document.createElement("span");
      swatch.className = "sessionActionsMarkerSwatch";
      swatch.setAttribute("aria-hidden", "true");
      button.append(swatch);
      button.addEventListener("click", () => {
        closeOpenSessionActionsMenu();
        setSessionMarker(item.id, color.id);
      });
      row.append(button);
    }

    return row;
  }

  function openSessionActionsMenu(anchor: HTMLButtonElement, item: SessionInfo, cwd: string) {
    closeOpenSessionActionsMenu();
    closeOpenSessionColorFilterMenu();

    const menu = document.createElement("div");
    menu.className = "sessionActionsMenu";
    menu.setAttribute("role", "menu");
    menu.append(buildSessionMarkerActionRow(item));

    for (const action of getSessionActions(item, cwd)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `sessionActionsMenuItem${action.danger ? " danger" : ""}`;
      button.setAttribute("role", "menuitem");
      button.disabled = Boolean(action.disabled);
      button.title = action.disabledReason || action.label;
      if (action.icon) setIcon(button, action.icon);
      const label = document.createElement("span");
      label.textContent = action.label;
      button.append(label);
      button.addEventListener("click", async () => {
        closeOpenSessionActionsMenu();
        try {
          await action.run();
        } catch (error) {
          addMessage("system", error instanceof Error ? error.message : String(error), "error");
          if (!elements.sessionDrawer.hidden) refreshSessions().catch(() => undefined);
        }
      });
      menu.append(button);
    }

    document.body.append(menu);
    positionSessionMenu(menu, anchor);
    installSessionMenuCloseHandlers(menu, anchor);
  }

  // ── Session list ───────────────────────────────────────────────────────────

  const unattachedWorkersExpansionId = "__unattached-workers__";

  function branchContainsSession(branch: WorkerBranchView<SessionInfo>, sessionId: string) {
    if (!sessionId) return false;
    const stack = [branch];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current.node.id === sessionId) return true;
      stack.push(...current.children);
    }
    return false;
  }

  function appendWorkerBranch(container: HTMLElement, branch: WorkerBranchView<SessionInfo>, cwd: string, depth = 0) {
    container.append(buildSessionItem(branch.node.item, cwd, { branch, workerDepth: depth }));
    if (!branch.expanded) return;
    for (const child of branch.children) appendWorkerBranch(container, child, cwd, depth + 1);
  }

  function hasActiveSessionListFilters() {
    return Boolean(
      sessionSearchInput?.value.trim()
      || laneFilter !== "all"
      || allowedMarkerColors.size > 0
      || unreadFilterActive,
    );
  }

  /** Patch only the affected visible branch rows for frequent runtime changes. */
  function patchRenderedRuntimeBranch(sessionId: string) {
    if (elements.sessionDrawer.hidden || hasActiveSessionListFilters()) return false;
    const forest = buildSpawnWorkerForest(cachedSessions, state.sessionOrigins || [], {
      isRunning: (item) => isSessionRunning(item.id, Boolean(item.runtime?.isRunning)),
    });
    const view = deriveWorkerBranchView(forest, {
      expandedParentIds: state.expandedWorkerBranches,
      forceExpandedSessionIds: originParentOf(state.currentSessionId) ? new Set([state.currentSessionId]) : new Set(),
    });
    const byId = new Map<string, WorkerBranchView<SessionInfo>>();
    const stack = [...view.roots, ...view.unattachedWorkers];
    while (stack.length > 0) {
      const branch = stack.pop()!;
      byId.set(branch.node.id, branch);
      stack.push(...branch.children);
    }

    const affectedIds = new Set<string>();
    let currentId: string | undefined = sessionId;
    while (currentId && !affectedIds.has(currentId)) {
      affectedIds.add(currentId);
      currentId = byId.get(currentId)?.node.parentId;
    }
    for (const affectedId of affectedIds) {
      const branch = byId.get(affectedId);
      if (!branch) continue;
      const rows = elements.sessionListEl.querySelectorAll<HTMLElement>(`.sessionItem[data-session-id="${CSS.escape(affectedId)}"]`);
      for (const row of rows) {
        const depth = Number(row.dataset.workerDepth || "0");
        row.replaceWith(buildSessionItem(branch.node.item, branch.node.item.cwd || state.currentCwd || "", {
          branch,
          workerDepth: Number.isFinite(depth) ? depth : 0,
        }));
      }
    }
    return true;
  }

  function renderSessionList(sessions: SessionInfo[]) {
    if (sessionListRenderFrame !== undefined) {
      window.cancelAnimationFrame(sessionListRenderFrame);
      sessionListRenderFrame = undefined;
    }
    closeOpenSessionActionsMenu();
    elements.sessionListEl.textContent = "";

    if (sessions.length === 0) {
      if (sessionWorkerCollapseAllButton) sessionWorkerCollapseAllButton.hidden = true;
      const empty = document.createElement("p");
      empty.className = "sessionEmpty";
      empty.textContent = "No saved sessions yet.";
      elements.sessionListEl.append(empty);
      return;
    }

    const query = sessionSearchInput?.value.trim().toLowerCase() || "";
    const matchesFilter = (item: SessionInfo) => {
      const marker = markerForSession(item.id);
      if (laneFilter !== "all" && laneOf(item.id) !== laneFilter) return false;
      if (allowedMarkerColors.size > 0 && !allowedMarkerColors.has(marker?.color as SessionMarkerColorId)) return false;
      if (unreadFilterActive && !isSessionUnread(item.id, Boolean(item.unread), Boolean(item.runtime?.isRunning))) return false;
      if (!query) return true;
      return [sessionTitle(item), item.cwd || "", item.firstMessage || ""]
        .some((value) => value.toLowerCase().includes(query));
    };
    const filterActive = Boolean(query || laneFilter !== "all" || allowedMarkerColors.size > 0 || unreadFilterActive);
    renderSessionColorFilterButton();
    const laneFilters = document.createElement("div");
    laneFilters.className = "sessionLaneFilters";
    laneFilters.setAttribute("aria-label", "Filter sessions");
    if (sessionColorFilterButton) laneFilters.append(sessionColorFilterButton);
    const bucketFilters = document.createElement("span"); bucketFilters.className = "sessionBucketFilters"; bucketFilters.setAttribute("role", "group"); bucketFilters.setAttribute("aria-label", "Quick bucket selection");
    for (const color of bucketColors()) {
      const selected = quickBucketColor === color.id;
      const dot = document.createElement("button"); dot.type = "button"; dot.className = `sessionBucketFilter marker-${color.id}${selected ? " selected" : ""}`;
      dot.title = selected ? `Stop marking ${markerColorLabel(color.id)}` : `Mark multiple sessions ${markerColorLabel(color.id)}`;
      dot.setAttribute("aria-label", dot.title);
      dot.setAttribute("aria-pressed", String(selected));
      dot.addEventListener("click", () => {
        quickBucketColor = selected ? undefined : color.id;
        if (!selected && state.selectedMarkerColor !== color.id) {
          state.selectedMarkerColor = color.id;
          persistSessionUiState({ selectedMarkerColor: color.id });
        }
        renderSessionList(cachedSessions);
      });
      bucketFilters.append(dot);
    }
    laneFilters.append(bucketFilters); elements.sessionListEl.append(laneFilters);

    const workerForest = buildSpawnWorkerForest(sessions, state.sessionOrigins || [], {
      isRunning: (item) => isSessionRunning(item.id, Boolean(item.runtime?.isRunning)),
    });
    const currentIsWorker = Boolean(
      state.currentSessionId
      && originParentOf(state.currentSessionId)
      && sessions.some((session) => session.id === state.currentSessionId),
    );
    const workerView = deriveWorkerBranchView(workerForest, {
      ...(filterActive ? { matches: matchesFilter } : {}),
      expandedParentIds: state.expandedWorkerBranches,
      forceExpandedSessionIds: currentIsWorker ? new Set([state.currentSessionId]) : new Set(),
    });

    const validExpansionIds = new Set<string>();
    const expansionStack = [...workerForest.roots, ...workerForest.unattachedWorkers];
    while (expansionStack.length > 0) {
      const branch = expansionStack.pop()!;
      if (branch.children.length > 0) validExpansionIds.add(branch.id);
      expansionStack.push(...branch.children);
    }
    if (workerForest.unattachedWorkers.length > 0) validExpansionIds.add(unattachedWorkersExpansionId);
    let prunedExpansion = false;
    // Opening/restoring the drawer renders before its index and UI-state
    // bootstrap complete. An empty/incomplete forest is not evidence that a
    // persisted expansion is stale (and must not erase it during reload).
    if (uiSync.ready && lastListFetchedAt > 0) {
      for (const sessionId of state.expandedWorkerBranches) {
        if (validExpansionIds.has(sessionId)) continue;
        state.expandedWorkerBranches.delete(sessionId);
        prunedExpansion = true;
      }
    }
    if (prunedExpansion) persistExpandedWorkerBranches(state.expandedWorkerBranches);
    if (sessionWorkerCollapseAllButton) {
      sessionWorkerCollapseAllButton.hidden = state.expandedWorkerBranches.size === 0;
      sessionWorkerCollapseAllButton.title = `Collapse ${state.expandedWorkerBranches.size} open worker ${state.expandedWorkerBranches.size === 1 ? "branch" : "branches"}`;
    }

    const groups = new Map<string, WorkerBranchView<SessionInfo>[]>();
    for (const branch of workerView.roots) {
      const cwd = branch.node.item.cwd || state.currentCwd || "";
      groups.set(cwd, [...(groups.get(cwd) || []), branch]);
    }

    const pinnedEntries: Array<[string, WorkerBranchView<SessionInfo>[]]> = state.pinnedFolders
      .filter((cwd) => groups.has(cwd))
      .map((cwd) => [cwd, groups.get(cwd)!]);
    const pinnedFolders = new Set(state.pinnedFolders);
    const unpinnedEntries = Array.from(groups.entries()).filter(([cwd]) => !pinnedFolders.has(cwd));
    const orderedEntries = [...pinnedEntries, ...unpinnedEntries];
    const folderLabels = folderDisplayNames(orderedEntries.map(([cwd]) => cwd));

    for (const [cwd, branches] of orderedEntries) {
      const folderPinned = isFolderPinned(cwd);
      const folderCollapsed = state.collapsedSessionFolders.has(cwd);
      const containsCurrentWorker = currentIsWorker && branches.some((branch) => branchContainsSession(branch, state.currentSessionId));
      const folderOpen = !folderCollapsed || filterActive || containsCurrentWorker;
      const group = document.createElement("section");
      group.className = `sessionFolderGroup${folderPinned ? " pinned" : ""}`;

      const header = document.createElement("div");
      header.className = "sessionFolderHeader";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "sessionFolderToggle";
      toggle.setAttribute("aria-expanded", String(folderOpen));
      toggle.title = folderOpen ? "Collapse folder" : "Expand folder";
      const chevron = document.createElement("span");
      chevron.className = "sessionFolderChevron";
      chevron.textContent = folderOpen ? "▾" : "▸";
      const labels = document.createElement("span");
      labels.className = "sessionFolderLabels";
      const name = document.createElement("span");
      name.className = "sessionFolderName";
      name.textContent = folderLabels.get(cwd) || folderName(cwd);
      name.title = cwd;
      const count = document.createElement("span");
      count.className = "sessionFolderMatchCount";
      count.textContent = String(branches.length);
      labels.append(name, count);
      toggle.append(chevron, labels);
      toggle.addEventListener("click", () => {
        if (state.collapsedSessionFolders.has(cwd)) state.collapsedSessionFolders.delete(cwd);
        else state.collapsedSessionFolders.add(cwd);
        persistCollapsedSessionFolders(state.collapsedSessionFolders);
        renderSessionList(cachedSessions);
      });

      const pinButton = document.createElement("button");
      pinButton.type = "button";
      pinButton.className = `iconButton sessionFolderPinButton${folderPinned ? " pinned" : ""}`;
      pinButton.title = folderPinned ? `Unpin ${folderName(cwd)} folder` : `Pin ${folderName(cwd)} folder`;
      pinButton.setAttribute("aria-label", pinButton.title);
      pinButton.setAttribute("aria-pressed", String(folderPinned));
      setIcon(pinButton, "pin");
      pinButton.addEventListener("click", () => toggleFolderPin(cwd));

      const newButton = document.createElement("button");
      newButton.type = "button";
      newButton.className = "iconButton sessionFolderNewButton";
      newButton.title = `New session in ${folderName(cwd)}`;
      newButton.setAttribute("aria-label", newButton.title);
      setIcon(newButton, "square-pen");
      newButton.addEventListener("click", async () => {
        try {
          await startNewSession(cwd);
        } catch (error) {
          addMessage("system", error instanceof Error ? error.message : String(error), "error");
        }
      });
      header.append(toggle, pinButton, newButton);
      group.append(header);

      if (!folderOpen) {
        elements.sessionListEl.append(group);
        continue;
      }

      const folderExpanded = state.expandedSessionFolders.has(cwd);
      let visibleBranches = folderExpanded ? branches : branches.slice(0, sessionFolderPreviewLimit);
      if (!folderExpanded && containsCurrentWorker && !visibleBranches.some((branch) => branchContainsSession(branch, state.currentSessionId))) {
        const activeBranch = branches.find((branch) => branchContainsSession(branch, state.currentSessionId));
        if (activeBranch) visibleBranches = [...visibleBranches.slice(0, Math.max(0, sessionFolderPreviewLimit - 1)), activeBranch];
      }
      for (const branch of visibleBranches) appendWorkerBranch(group, branch, cwd);

      if (branches.length > sessionFolderPreviewLimit) {
        const moreButton = document.createElement("button");
        moreButton.type = "button";
        moreButton.className = "sessionFolderMoreButton";
        moreButton.textContent = folderExpanded ? "Show fewer" : `Show all ${branches.length} sessions`;
        moreButton.addEventListener("click", () => {
          if (folderExpanded) state.expandedSessionFolders.delete(cwd);
          else state.expandedSessionFolders.add(cwd);
          renderSessionList(cachedSessions);
        });
        group.append(moreButton);
      }

      elements.sessionListEl.append(group);
    }

    if (workerView.unattachedWorkers.length > 0) {
      const forcedOpen = filterActive || workerView.unattachedWorkers.some((branch) => branchContainsSession(branch, state.currentSessionId));
      const open = forcedOpen || state.expandedWorkerBranches.has(unattachedWorkersExpansionId);
      const group = document.createElement("section");
      group.className = "sessionFolderGroup sessionUnattachedWorkerGroup";
      const header = document.createElement("div");
      header.className = "sessionFolderHeader";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "sessionFolderToggle";
      toggle.setAttribute("aria-expanded", String(open));
      toggle.disabled = forcedOpen;
      toggle.title = forcedOpen ? "Expanded by the current filter or active worker" : open ? "Collapse unattached workers" : "Expand unattached workers";
      const chevron = document.createElement("span");
      chevron.className = "sessionFolderChevron";
      chevron.textContent = open ? "▾" : "▸";
      const labels = document.createElement("span");
      labels.className = "sessionFolderLabels";
      const name = document.createElement("span");
      name.className = "sessionFolderName";
      name.textContent = "Unattached workers";
      const count = document.createElement("span");
      count.className = "sessionFolderMatchCount";
      count.textContent = String(workerView.unattachedWorkers.reduce((total, branch) => total + 1 + branch.node.descendantWorkerCount, 0));
      labels.append(name, count);
      toggle.append(chevron, labels);
      toggle.addEventListener("click", () => {
        if (state.expandedWorkerBranches.has(unattachedWorkersExpansionId)) state.expandedWorkerBranches.delete(unattachedWorkersExpansionId);
        else state.expandedWorkerBranches.add(unattachedWorkersExpansionId);
        persistExpandedWorkerBranches(state.expandedWorkerBranches);
        renderSessionList(cachedSessions);
      });
      header.append(toggle);
      group.append(header);
      if (open) {
        for (const branch of workerView.unattachedWorkers) appendWorkerBranch(group, branch, branch.node.item.cwd || state.currentCwd || "");
      }
      elements.sessionListEl.append(group);
    }

    if (filterActive && orderedEntries.length === 0 && workerView.unattachedWorkers.length === 0) {
      elements.sessionListEl.replaceChildren(laneFilters);
      const empty = document.createElement("p");
      empty.className = "sessionEmpty";
      empty.textContent = query
        ? "No matching sessions."
        : unreadFilterActive
          ? "No unread sessions."
          : laneFilter !== "all"
            ? "No sessions in the selected lane."
            : "No sessions in the selected colors.";
      elements.sessionListEl.append(empty);
    }
  }

  function buildSessionItem(
    item: SessionInfo,
    cwd: string,
    options: { branch?: WorkerBranchView<SessionInfo>; workerDepth?: number } = {},
  ): HTMLElement {
    // Use a div so we can have sibling buttons (navigate + actions) without nesting buttons.
    const marker = markerForSession(item.id);
    const markerColor = colorForMarker(marker?.color);
    const pinned = isPinned(item.id);
    const indicator = sessionIndicator(item.id, { running: item.runtime?.isRunning, unread: item.unread });
    const unread = indicator.kind === "unread";
    const workerCount = options.branch?.node.descendantWorkerCount || 0;
    const runningWorkerCount = options.branch?.node.runningDescendantWorkerCount || 0;
    const waiting = workerCount === 0 && indicator.kind === "waiting" ? indicator.waiting : undefined;
    const workerDepth = options.workerDepth || 0;
    const row = document.createElement("div");
    row.className = `sessionItem${item.isCurrent ? " current" : ""}${unread ? " unread" : ""}${pinned ? " pinned" : ""}${markerColor ? ` marked marker-${markerColor.id}` : ""}${workerDepth > 0 ? " sessionItemWorker" : ""}${options.branch?.contextOnly ? " sessionItemContext" : ""}`;
    row.dataset.sessionId = item.id;
    row.dataset.workerDepth = String(workerDepth);
    if (workerDepth > 0) row.style.setProperty("--session-worker-indent", `${workerDepth * 16}px`);
    if (item.isCurrent) row.setAttribute("aria-current", "page");

    const markerButton = document.createElement("button");
    markerButton.type = "button";
    const quickBucket = quickBucketColor ? colorForMarker(quickBucketColor) : undefined;
    const quickBucketSelected = Boolean(quickBucket && markerColor?.id === quickBucket.id);
    markerButton.className = quickBucket
      ? `sessionItemMarkerBtn toolMarker marker-${quickBucket.id}${quickBucketSelected ? " selected" : ""}`
      : `sessionItemMarkerBtn toolPin${pinned ? " pinned" : ""}`;
    markerButton.title = quickBucket
      ? quickBucketSelected
        ? `Remove ${quickBucket.label} bucket`
        : `Mark session ${quickBucket.label}`
      : pinned ? "Remove from pinned lane" : "Move to pinned lane";
    markerButton.setAttribute("aria-label", markerButton.title);
    markerButton.setAttribute("aria-pressed", String(quickBucket ? quickBucketSelected : pinned));
    markerButton.append(iconElement(quickBucket ? "flag" : "pin"));
    if (markerColor) {
      const markerDot = document.createElement("span");
      markerDot.className = "sessionItemMarkerDot";
      markerDot.title = `${markerColor.label} bucket`;
      markerDot.setAttribute("aria-hidden", "true");
      markerButton.append(markerDot);
    }
    markerButton.addEventListener("click", () => {
      if (!quickBucket) {
        togglePin(item);
        return;
      }
      if (quickBucketSelected) clearSessionMarker(item.id);
      else setSessionMarker(item.id, quickBucket.id);
    });

    let workerToggle: HTMLButtonElement | undefined;
    if (options.branch && options.branch.children.length > 0) {
      const toggle = document.createElement("button");
      workerToggle = toggle;
      toggle.type = "button";
      toggle.className = `sessionWorkerBranchToggle${options.branch.expanded ? " expanded" : ""}`;
      const workerChevron = iconElement("chevron-right");
      workerChevron.classList.add("sessionWorkerBranchChevron");
      toggle.append(workerChevron);
      toggle.setAttribute("aria-expanded", String(options.branch.expanded));
      toggle.setAttribute("aria-label", `${options.branch.expanded ? "Collapse" : "Expand"} ${workerCount} worker ${workerCount === 1 ? "session" : "sessions"}`);
      toggle.title = options.branch.forcedExpanded ? "Expanded by the current filter or active worker" : toggle.getAttribute("aria-label") || "Worker sessions";
      toggle.disabled = options.branch.forcedExpanded;
      toggle.addEventListener("click", () => {
        if (state.expandedWorkerBranches.has(item.id)) state.expandedWorkerBranches.delete(item.id);
        else state.expandedWorkerBranches.add(item.id);
        persistExpandedWorkerBranches(state.expandedWorkerBranches);
        renderSessionList(cachedSessions);
      });
    }

    // ── Navigate button ────────────────────────────────────────────────────
    const navBtn = document.createElement("button");
    navBtn.type = "button";
    navBtn.className = "sessionItemNavBtn";
    if (unread) navBtn.title = "Unread activity";

    const titleRow = document.createElement("span");
    titleRow.className = "sessionItemTitleRow";
    const title = document.createElement("span");
    title.className = "sessionItemTitle";
    title.textContent = sessionTitle(item);
    titleRow.append(title);

    if (unread) {
      const unreadDot = document.createElement("span");
      unreadDot.className = "sessionUnreadDot sessionItemUnreadDot";
      unreadDot.title = "Unread activity";
      unreadDot.setAttribute("aria-hidden", "true");
      titleRow.append(unreadDot);
    }

    if (item.runtime?.isRunning) {
      const spinner = document.createElement("span");
      spinner.className = "sessionSpinner";
      spinner.title = item.runtime.isCompacting ? "Compacting" : "Running";
      spinner.setAttribute("aria-label", spinner.title);
      spinner.style.animationDelay = `-${Date.now() % 800}ms`;
      titleRow.append(spinner);
    } else if (waiting) {
      const pill = document.createElement("span");
      pill.className = "sessionWaitingPill";
      pill.title = `Waiting on ${waiting.count} spawned session${waiting.count === 1 ? "" : "s"}: ${waiting.names.join(", ")}`;
      pill.setAttribute("aria-label", pill.title);
      pill.append(iconElement("hourglass"));
      const count = document.createElement("span");
      count.className = "sessionWaitingCount";
      count.textContent = String(waiting.count);
      pill.append(count);
      titleRow.append(pill);
    }

    const meta = document.createElement("span");
    meta.className = "sessionItemMeta";
    meta.textContent = item.messageCount === undefined
      ? formatRelativeTime(item.modified)
      : `${formatRelativeTime(item.modified)} · ${item.messageCount}`;

    navBtn.append(titleRow);
    if (workerCount > 0) {
      const summary = document.createElement("span");
      summary.className = `sessionWorkerSummary${runningWorkerCount > 0 ? " running" : ""}`;
      summary.textContent = runningWorkerCount > 0
        ? `${workerCount} worker${workerCount === 1 ? "" : "s"} · ${runningWorkerCount} running`
        : `${workerCount} worker${workerCount === 1 ? "" : "s"}`;
      summary.title = summary.textContent;
      navBtn.append(summary);
    } else {
      navBtn.append(meta);
    }
    navBtn.addEventListener("click", async () => {
      const drawerVisibilityRevision = sessionDrawerVisibilityRevision;
      const result = await openSessionTab(item.id, item.cwd || cwd);
      if (result === "opened" && drawerVisibilityRevision === sessionDrawerVisibilityRevision && shouldCloseDrawerAfterSessionSwitch()) setSessionDrawerOpen(false);
      else if (result === "failed" && !elements.sessionDrawer.hidden) void refreshSessions().catch(() => undefined);
    });

    const actionsBtn = document.createElement("button");
    actionsBtn.type = "button";
    actionsBtn.className = "sessionItemActionsBtn";
    actionsBtn.title = "Session actions";
    actionsBtn.setAttribute("aria-label", actionsBtn.title);
    actionsBtn.setAttribute("aria-haspopup", "menu");
    setIcon(actionsBtn, "more-vertical");
    actionsBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      openSessionActionsMenu(actionsBtn, item, cwd);
    });

    const laneEntry = state.lanes.find((entry) => entry.sessionId === item.id);
    const sessionNote = noteForSession(item.id);
    if (sessionNote) { const note = document.createElement("span"); note.className = "sessionLaneNote"; note.textContent = sessionNote; note.title = sessionNote; navBtn.append(note); }
    if (laneEntry && isStale(laneEntry)) { const stale = document.createElement("span"); stale.className = "sessionStaleBadge"; stale.textContent = "stale"; titleRow.append(stale); }
    row.append(markerButton);
    if (workerToggle) {
      row.append(workerToggle);
    } else if (workerDepth === 0) {
      const workerToggleSpacer = document.createElement("span");
      workerToggleSpacer.className = "sessionWorkerBranchSpacer";
      workerToggleSpacer.setAttribute("aria-hidden", "true");
      row.append(workerToggleSpacer);
    }
    row.append(navBtn, actionsBtn);
    sessionInspector.attach(row, item.id, "session");
    return row;
  }

  function init() {
    installOverviewGesture(elements.messagesEl, () => { if (closeLaneDrawer) return; openLaneDrawer(); });
    document.addEventListener("pi-web-bucket-labels-changed", () => {
      renderSessionList(cachedSessions);
      renderSessionBar();
      renderCurrentSessionBucketButton();
      renderSessionColorFilterButton();
    });
    new MutationObserver(updateEmptyCwdChooser).observe(elements.messagesEl, { childList: true });
    elements.emptyCwdButton.addEventListener("click", () => openFolderPicker(state.currentCwd));
    const drawerHeader = elements.sessionDrawer.querySelector(".sessionDrawerHeader");
    if (drawerHeader) {
      const filterWrap = document.createElement("div");
      filterWrap.className = "sessionDrawerFilters";
      sessionSearchInput = document.createElement("input");
      sessionSearchInput.type = "search";
      sessionSearchInput.className = "sessionDrawerSearch";
      sessionSearchInput.placeholder = "Search sessions…";
      sessionSearchInput.setAttribute("aria-label", "Search sessions");
      sessionSearchInput.addEventListener("input", () => renderSessionList(cachedSessions));
      sessionWorkerCollapseAllButton = document.createElement("button");
      sessionWorkerCollapseAllButton.type = "button";
      sessionWorkerCollapseAllButton.className = "sessionWorkerCollapseAllButton";
      sessionWorkerCollapseAllButton.textContent = "Collapse all";
      sessionWorkerCollapseAllButton.hidden = true;
      sessionWorkerCollapseAllButton.addEventListener("click", () => {
        state.expandedWorkerBranches.clear();
        persistExpandedWorkerBranches(state.expandedWorkerBranches);
        renderSessionList(cachedSessions);
      });
      sessionColorFilterButton = document.createElement("button");
      sessionColorFilterButton.type = "button";
      sessionColorFilterButton.className = "sessionColorFilterButton";
      sessionColorFilterButton.setAttribute("aria-haspopup", "menu");
      sessionColorFilterButton.addEventListener("click", () => openSessionColorFilterMenu(sessionColorFilterButton!));
      renderSessionColorFilterButton();
      filterWrap.append(sessionSearchInput, sessionWorkerCollapseAllButton);
      drawerHeader.prepend(filterWrap);
    }

    setIcon(elements.sessionNewButton, "square-pen");
    setIcon(elements.sessionCloseButton, "x");
    elements.sessionDrawerSettingsButton.addEventListener("click", () => {
      setSessionDrawerOpen(false);
      document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "preferences" } }));
    });
    elements.sessionDrawerInfoButton.addEventListener("click", () => {
      setSessionDrawerOpen(false);
      document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system" } }));
    });

    sessionPanelHandle = rightPanels?.register({
      id: "sessions",
      side: "left",
      panel: elements.sessionDrawer,
      trigger: elements.sessionButton,
      backdrop: elements.sessionBackdrop,
      closeButton: elements.sessionCloseButton,
      width: "360px",
      minWidth: 280,
      maxWidth: 560,
      onOpen: () => { applySessionDrawerOpen(true); },
      onClose: () => { applySessionDrawerOpen(false); },
      focusOnClose: elements.sessionButton,
    });
    if (!sessionPanelHandle) elements.sessionButton.addEventListener("click", () => setSessionDrawerOpen(true));
    elements.currentSessionBucketButton.addEventListener("click", () => {
      if (state.currentSessionId) openSessionTabMenu(state.currentSessionId, elements.currentSessionBucketButton);
    });
    renderCurrentSessionBucketButton();
    elements.newSessionHeaderButton.addEventListener("click", async () => {
      try {
        await startNewSession();
      } catch (error) {
        addMessage("system", error instanceof Error ? error.message : String(error), "error");
      }
    });
    if (!sessionPanelHandle) {
      elements.sessionCloseButton.addEventListener("click", () => setSessionDrawerOpen(false));
      elements.sessionBackdrop.addEventListener("click", () => setSessionDrawerOpen(false));
    }
    elements.sessionNewButton.addEventListener("click", async () => {
      elements.sessionNewButton.disabled = true;
      try {
        await startNewSession();
      } catch (error) {
        addMessage("system", error instanceof Error ? error.message : String(error), "error");
      } finally {
        elements.sessionNewButton.disabled = false;
      }
    });

    // Render immediately from any legacy local pins, then replace with server state.
    renderSessionBar();
    renderCurrentSessionBucketButton();
    // Restore the drawer state after wiring handlers and footer content.
    if (readPersistedSessionDrawerOpen()) {
      setSessionDrawerOpen(true);
    }

    // Background-fetch session list so tab click handlers are always wired up,
    // even if the drawer has never been opened.
    if (state.pinnedSessions.length > 0 && !readPersistedSessionDrawerOpen()) {
      refreshSessions().catch(() => undefined);
    }
  }

  return {
    init,
    // External reconciliation requests represent a known state transition and
    // must bypass the drawer-open TTL. Internal opportunistic reads still dedupe.
    refreshSessions: () => refreshSessions(true),
    updateResponsePreview: (id, preview) => responsePreviews.snapshot(id, preview),
    reconcileResponsePreviews: () => { void responsePreviews.hydrate(); },
    setSessionDrawerOpen,
    startNewSession,
    toggleCurrentSessionPin,
    beginTranscriptLoading,
    updateEmptyCwdChooser,
    finishTranscriptLoading,
    updateSessionRuntime,
    updateSessionName,
    removeSession,
    renderSessionBar,
    renderCurrentSessionBucketButton,
    applySessionUiState,
    startUiStateAfterAuth,
    markUiStateUnavailable: () => uiSync.markUnavailable(),
    canEditUiState: () => uiSync.ready,
    saveBucketPreference: (patch, order) => persistSessionUiState(patch, order),
    markSessionRead,
    waitingInfoFor,
    activeWorkersFor,
    openSessionTab,
    openSessionById,
    openAdjacentPinnedSession,
    moveCurrentSessionToLane,
    focusedLaneSessionCount,
  };
}
