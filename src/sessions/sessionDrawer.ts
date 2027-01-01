import type { ApiClient } from "../app/api.js";
import { responseErrorMessage } from "../app/apiErrors.js";
import { createSessionOverview } from "./sessionOverview.js";
import { renderSessionActivity } from "./sessionActivity.js";
import { appTop, type AppElements } from "../app/elements.js";
import { iconElement, setIcon, type IconName } from "../app/icons.js";
import { blurActiveEditableOnMobile } from "../app/focus.js";
import type { RightPanelHandle, RightPanelManager } from "../layout/rightPanel.js";
import { panelOverlayModeQuery, sessionDrawerAutoCloseQuery } from "../layout/responsive.js";
import type { AppState, MainView, SessionInfo, SessionLaneEntry, SessionLaneId, SessionMarkerColorId, SessionUiState } from "../app/types.js";
import { sessionRuntime, type SessionSnapshotRequest, type SessionStateController } from "../app/sessionState.js";
import { defaultSessionUiState, normalizeSessionUiState, orderedSessionMarkerColors, persistCollapsedSessionFolders, persistExpandedWorkerBranches, sessionFolderPreviewLimit, sessionMarkerColors, sessionUiStateFromResponse, sessionUiMutationWarning, sessionUiUnavailableWarning, writeActiveSessionIdToUrl, writeOverviewToHistory, readSessionCitationFromUrl, writeSessionCitationToUrl } from "../app/types.js";
import { SessionUiCoordinator, type UiIntent } from "./sessionUiSync.js";
import { activeWorkersFrom, runningChildIdsOf, sessionIndicatorKind, waitingInfoFrom, type ActiveWorker, type WaitingInfo } from "./lineage.js";
import { buildSpawnWorkerForest, deriveWorkerBranchView, type WorkerBranchView } from "./workerBranches.js";
import { keepFocusAcrossRedraw } from "./redrawFocus.js";
import { buildSessionInspector } from "./sessionInspector.js";
import { sessionLaneIcon } from "./lanes.js";
import { openWindowEditor } from "./windowEditor.js";
import { openWindowPicker, type WindowChoice } from "./windowPicker.js";
import { createOverviewTransition } from "./overviewTransition.js";
import { installOverviewGesture } from "./overviewGesture.js";
import { laneIcon, laneListReadableBy, laneName, type SessionLaneDefinition } from "../../server/shared/sessionLanes.js";
import { emptySessionCandidates, queueNewSession, reusableEmptySession } from "./newSession.js";
import { animateReorderLayout, edgeScrollVelocity, insertionIndex, prefersReducedReorderMotion } from "../components/reorderMotion.js";
import { openFolderPicker as showFolderPicker, type FolderListing } from "../files/folderPicker.js";
import { createSessionCreation } from './sessionCreation.js';

export async function fetchSessionList(url: string, headers: HeadersInit, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { headers, signal: controller.signal }); }
  finally { window.clearTimeout(timeout); }
}

export type SessionsController = {
  previewConnection: () => void;
  previewReady: (seq: number) => void;
  previewWire: (wire: Parameters<import("./responsePreviews.js").ResponsePreviews["wire"]>[0], frame?: string) => void;
  init: () => void;
  initializeCreation: () => void;
  refreshSessions: () => Promise<void>;
  setSessionDrawerOpen: (open: boolean) => void;
  startNewSession: (cwd?: string) => Promise<void>;
  toggleCurrentSessionPin: () => void;
  openAdjacentPinnedSession: (direction: -1 | 1) => Promise<void>;
  focusedLaneSessionCount: () => number;
  /** Open the session at a 0-based position in the focused lane, as shown in the session bar. */
  openLaneSessionAt: (index: number) => Promise<void>;
  /** Create a window with a default name and bring it in front, without asking anything. */
  createWindow: () => void;
  /** Open the session overview for the focused lane; a no-op when it is already showing. */
  openOverview: () => void;
  /**
   * Open the folder picker for the new session on screen; does nothing elsewhere.
   * `typing` says a hardware keyboard asked, so the picker's search takes focus.
   */
  changeNewSessionFolder: (typing?: boolean) => void;
  /** Known sessions, most recently modified first, for the quick switcher. */
  sessionChoices: () => Array<{ id: string; title: string; firstMessage?: string; cwd: string; current: boolean; running: boolean }>;
  updateSessionRuntime: (sessionId: string, runtime: SessionInfo["runtime"]) => void;
  updateSessionName: (sessionId: string, name: string) => void;
  renderSessionTitles: () => void;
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
  markSessionRead: (sessionId: string) => Promise<void>;
  showOverview: (returnSessionId?: string, historyMode?: "push" | "replace" | "none") => void;
  navigationGeneration: () => number;
  waitingInfoFor: (sessionId: string) => WaitingInfo | undefined;
  activeWorkersFor: (sessionId: string) => ActiveWorker[];
  openSessionTab: (sessionId: string, cwd: string, historyMode?: "push" | "none") => Promise<"opened" | "missing" | "failed">;
  openSessionById: (sessionId: string, historyMode?: "push" | "none") => Promise<void>;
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
  // Twelve 30-day months is 360 days, so the last days of the first year still read "1y", never "0y".
  return `${Math.max(1, Math.floor(days / 365))}y ago`;
}

function folderPathParts(path: string) {
  return path.split(/[\\/]+/).filter(Boolean);
}

function folderName(path: string) {
  const parts = folderPathParts(path);
  return parts.at(-1) || path || "Folder";
}

// A folder header leads with a folder that is drawn open or closed, in the same column as session chevrons.
function folderGlyph(open: boolean) {
  const glyph = document.createElement("span");
  glyph.className = `sessionFolderChevron${open ? " expanded" : ""}`;
  glyph.append(iconElement(open ? "folder-open" : "folder"));
  return glyph;
}

// The folder's own name is bright; any parent path in front of it ("oss/") stays quiet.
function folderNameLabel(label: string) {
  const name = document.createElement("span");
  name.className = "sessionFolderName";
  const cut = label.lastIndexOf("/") + 1;
  if (cut > 0 && cut < label.length) {
    const parent = document.createElement("span");
    parent.className = "sessionFolderParent";
    parent.textContent = label.slice(0, cut);
    name.append(parent, label.slice(cut));
  } else {
    name.textContent = label;
  }
  return name;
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
    // The window in front belongs to the tab: another tab choosing a window must not change what this one resumes.
    const own = readTabLaneFocus();
    const lane = own ?? (typeof value?.lane === "string" && value.lane.length <= 128 ? value.lane : "pinned");
    const sessions: Partial<Record<SessionLaneId, string>> = {};
    for (const [id, session] of Object.entries(value?.sessions || {})) if (id.length <= 128 && typeof session === "string") sessions[id] = session;
    return { lane, sessions };
  } catch { return { lane: "pinned", sessions: {} }; }
}

function readTabLaneFocus(): SessionLaneId | undefined {
  try { const lane = sessionStorage.getItem(sessionLaneFocusStorageKey); return lane && lane.length <= 128 ? lane : undefined; } catch { return undefined; }
}

/** Shared storage seeds a new tab with the last window used anywhere; the tab's own storage survives its reload. */
function persistLaneFocus(value: PersistedLaneFocus) {
  try { localStorage.setItem(sessionLaneFocusStorageKey, JSON.stringify(value)); } catch { /* Storage is optional. */ }
  try { sessionStorage.setItem(sessionLaneFocusStorageKey, value.lane); } catch { /* Storage is optional. */ }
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
  hydrateConversation: (ownsNavigation: () => boolean) => Promise<boolean>;
  checkpointTranscript: () => { restore: () => void };
  presentOverview: (returnSessionId: string) => void;
  clearMessages: () => void;
  addMessage: (role: "system", text: string, extraClass?: string) => void;
  hasSessionDraft: (sessionId: string) => boolean;
  copySessionDraft?: (sourceId: string, targetId: string) => void;
  /** Called whenever derived per-session state (e.g. waiting-on-spawned/active workers) may have changed. */
  onDerivedSessionStateChanged?: () => void;
  onUiStateUnavailable?: (warning: string) => void;
  /** Lets a mode of the conversation use the pinch that opens the overview; return true when it did. */
  interceptOverviewPinch?: () => boolean;
  /** How far an inward pinch on the transcript is toward taking effect, from 0 to 1. */
  onOverviewPinchProgress?: (fraction: number) => void;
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

  let sessionPanelHandle: RightPanelHandle | undefined;
  const recentsOverlayMode = window.matchMedia(panelOverlayModeQuery);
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
  const startupNavigation = sessionOpenGeneration;
  // One stable rollback source per navigation transaction, never the blank
  // optimistic transcript of an earlier pending click.
  let pendingOpen: {
    sessionId: string;
    lane: SessionLaneId;
    checkpoint: ReturnType<typeof options.checkpointTranscript> | undefined;
    mainView: MainView;
    citation: ReturnType<typeof readSessionCitationFromUrl>;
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
  const focusedSessionByLane = persistedLaneFocus.sessions;
  const laneOrder = () => state.laneDefinitions.map(value => value.id);
  const laneLabel = (id: SessionLaneId) => state.laneDefinitions.find(value => value.id === id)?.name || "Window";
  function saveLaneFocus() { persistLaneFocus({ lane: focusedLane, sessions: focusedSessionByLane }); }
  function laneEntry(sessionId: string) { return state.lanes.find((entry) => entry.sessionId === sessionId); }
  function laneOf(sessionId: string) { return laneEntry(sessionId)?.lane; }
  function noteForSession(sessionId: string) { return state.sessionNotes.find((entry) => entry.sessionId === sessionId)?.note; }
  function sessionsInLane(lane: SessionLaneId) { return state.lanes.filter((entry) => entry.lane === lane); }
  const laneDefinition = (id: SessionLaneId) => state.laneDefinitions.find(value => value.id === id);
  /** Every window as a choice in a window list, with how many sessions it keeps. */
  function windowChoices(): WindowChoice[] {
    const counts = new Map<SessionLaneId, number>();
    for (const entry of state.lanes) counts.set(entry.lane, (counts.get(entry.lane) || 0) + 1);
    return state.laneDefinitions.map(value => ({ id: value.id, name: value.name, icon: laneIcon(value), count: counts.get(value.id) }));
  }
  // The sessions shown as tabs are those kept in the window in front. When another window
  // comes forward, derived state (the tabs' waiting indicators) is refreshed for its sessions.
  let projectedLane: SessionLaneId | undefined;
  function syncFrontWindowSessions() {
    state.frontWindowSessions = sessionsInLane(focusedLane).map((entry) => ({ id: entry.sessionId, ...(entry.cwd ? { cwd: entry.cwd } : {}) }));
    if (projectedLane === focusedLane) return;
    const first = projectedLane === undefined; projectedLane = focusedLane;
    if (!first) options.onDerivedSessionStateChanged?.();
  }
  function commitLanes(order?: UiIntent) { syncFrontWindowSessions(); persistSessionUiState({ lanes: state.lanes }, order); renderSessionList(cachedSessions); renderSessionBar(); }
  function commitSessionNotes() { persistSessionUiState({ sessionNotes: state.sessionNotes }); renderSessionList(cachedSessions); renderSessionBar(); }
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
  function openSessionNoteEditor(title: string, initial: string, onCommit: (note: string) => void) {
    closeSessionNoteEditor?.();
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
    const backdrop = document.createElement("div"); backdrop.className = "sessionNoteEditorBackdrop";
    const prompt = document.createElement("form"); prompt.className = "sessionNoteEditor"; prompt.setAttribute("role", "dialog"); prompt.setAttribute("aria-modal", "true"); prompt.setAttribute("aria-label", title);
    const label = document.createElement("label"); label.textContent = title;
    const input = document.createElement("textarea"); input.className = "sessionNoteEditorInput"; input.value = initial; input.placeholder = "Add a note…"; input.rows = 5;
    label.append(input);
    const actions = document.createElement("div"); actions.className = "sessionNoteEditorActions"; const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel"; const save = document.createElement("button"); save.type = "submit"; save.textContent = "Save"; actions.append(cancel, save); prompt.append(label, actions); backdrop.append(prompt); document.body.append(backdrop);
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== "Tab") return;
      if (!prompt.contains(document.activeElement) || event.shiftKey && document.activeElement === input) { event.preventDefault(); (event.shiftKey ? save : input).focus(); }
      else if (!event.shiftKey && document.activeElement === save) { event.preventDefault(); input.focus(); }
    };
    const close = () => {
      document.removeEventListener("keydown", onEscape, true);
      backdrop.remove();
      if (closeSessionNoteEditor === close) closeSessionNoteEditor = undefined;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('.sessionLaneDrawer [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    };
    closeSessionNoteEditor = close;
    document.addEventListener("keydown", onEscape, true);
    cancel.addEventListener("click", close); backdrop.addEventListener("click", (event) => { if (event.target === backdrop) close(); });
    prompt.addEventListener("submit", (event) => { event.preventDefault(); close(); onCommit(input.value.trim()); });
    input.addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); prompt.requestSubmit(); } });
    requestAnimationFrame(() => { if (backdrop.isConnected) { input.focus(); input.scrollIntoView({ block: "nearest" }); } });
  }
  function editSessionNote(sessionId: string) { openSessionNoteEditor("Session note", noteForSession(sessionId) || "", (note) => setSessionNote(sessionId, note)); }
  /** Moving or adding a session never changes which window is in front; only navigation does. */
  function moveToLane(sessionId: string, lane: SessionLaneId, opts: { cwd?: string } = {}) {
    // A successful new chat can report a failed metadata write. Do not update
    // local pins or focus when the authoritative preferences writer is read-only.
    if (!uiSync.ready) return;
    const previous = laneEntry(sessionId);
    const entry: SessionLaneEntry = { sessionId, lane, ...(opts.cwd || previous?.cwd ? { cwd: opts.cwd || previous?.cwd } : {}), since: previous?.lane === lane ? previous.since : new Date().toISOString() };
    if (sessionId === state.currentSessionId) focusedSessionByLane[lane] = sessionId;
    // The gesture appends within its destination lane. Capture that placement
    // separately from the entry update so a CAS rebase cannot leave an existing
    // source entry at its old global index (ahead of the destination's pins).
    const after = sessionsInLane(lane).filter((item) => item.sessionId !== sessionId).at(-1)?.sessionId;
    state.lanes = [...state.lanes.filter((item) => item.sessionId !== sessionId), entry];
    if (previous && previous.lane !== lane && focusedSessionByLane[previous.lane] === sessionId) delete focusedSessionByLane[previous.lane];
    saveLaneFocus(); commitLanes({ kind: "order", field: "lanes", id: sessionId, ...(after ? { after } : {}) });
  }
  /** A new session joins the window in front, exactly as a new tab joins the current browser window. */
  function windowForNewSession(): SessionLaneId { return laneOrder().includes(focusedLane) ? focusedLane : laneOrder()[0]; }
  function removeFromLanes(sessionId: string) { if (!uiSync.ready) return; const next = state.lanes.filter((entry) => entry.sessionId !== sessionId); if (next.length === state.lanes.length) return; const lane = laneOf(sessionId); state.lanes = next; if (lane && focusedSessionByLane[lane] === sessionId) delete focusedSessionByLane[lane]; saveLaneFocus(); commitLanes(); }
  const sessionInspector = buildSessionInspector({
    windows: () => windowChoices(),
    item: (sessionId) => ({ sessionId, name: titleForSessionId(sessionId), lane: laneOf(sessionId), bucket: markerForSession(sessionId)?.color, note: noteForSession(sessionId), unread: Boolean(unreadStateForSession(sessionId)) }),
    moveToLane: (sessionId, lane) => moveToLane(sessionId, lane, { cwd: cachedSessions.find((entry) => entry.id === sessionId)?.cwd || laneEntry(sessionId)?.cwd || state.currentCwd }),
    setBucket: (sessionId, color) => setSessionMarker(sessionId, color),
    bucketColors: () => bucketColors().map((color) => ({ id: color.id, label: markerColorLabel(color.id) })),
    editNote: editSessionNote,
    removeFromLanes,
    openSession: (sessionId) => { void openSessionById(sessionId); },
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
    overview.hide();
    markTranscriptLoading();
  }

  function markTranscriptLoading() {
    transcriptLoading = true;
    transcriptLoadGeneration += 1;
    updateEmptyCwdChooser();
  }

  function updateEmptyCwdChooser() {
    elements.emptyCwdPathEl.textContent = state.currentCwd;
    const capabilities = state.sessionsById[state.currentSessionId]?.capabilities;
    const canChange = !capabilities || !('cwdChange' in capabilities) || capabilities.cwdChange !== false;
    elements.emptyCwdButton.disabled = !canChange;
    elements.emptyCwdButton.title = canChange ? 'Change working directory' : 'Choose a directory when creating a new session';
    elements.emptyCwdChooserEl.hidden = state.mainView.kind === "overview" || transcriptLoading || elements.messagesEl.children.length > 0 || sessionRuntime(state).isStreaming;
    creation.refresh();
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
    const active = state.sessionsById[state.currentSessionId];
    if (active?.isCreationDraft) {
      const harnessId = active.harnessId || active.capabilities?.harness;
      if (!harnessId) {
        addMessage('system', 'The session agent is unknown. Refresh before changing its folder.', 'error');
        return;
      }
      return configureEmptySession(harnessId, cwd);
    }
    const originView = state.mainView;
    let sessionId = state.currentSessionId;
    if (originView.kind !== "conversation" || !sessionId) return;
    const generation = ++sessionOpenGeneration;
    pendingOpen = undefined;
    const ownsNavigation = () => generation === sessionOpenGeneration && state.mainView === originView && state.currentSessionId === sessionId;
    const request = sessionState.captureSnapshotRequest();
    try {
      const res = await fetch("/api/session/cwd", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ cwd, sessionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!ownsNavigation()) return;
      if (!res.ok || data.ok === false) throw new Error(data.error || "Working directory could not be changed.");
      const nextState = data.state && typeof data.state === "object" ? data.state : data;
      if (typeof nextState.sessionId !== "string" || !nextState.sessionId.trim()) throw new Error("Unable to open the selected working directory.");
      if (nextState.sessionId !== sessionId) options.copySessionDraft?.(sessionId, nextState.sessionId);
      const view = sessionState.applySnapshot(nextState, { activate: true, request });
      if (!view) return;
      sessionId = nextState.sessionId;
      rememberSessionCwd(cwd);
      writeActiveSessionIdToUrl(nextState.sessionId);
      if (nextState.thinkingLevels) updateThinkingOptions(nextState.thinkingLevels);
      const warning = sessionUiMutationWarning(data);
      if (warning) options.onUiStateUnavailable?.(warning);
      await refreshModels();
      if (!ownsNavigation()) return;
      await refreshMessages();
      // The canonical CWD response already supplies the new session title.
    } catch (error) {
      if (ownsNavigation()) throw error;
    }
  }

  function openFolderPicker(startPath: string, typing = false) {
    blurActiveEditableOnMobile();
    showFolderPicker({
      startPath,
      typing,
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

  async function configureEmptySession(harnessId: string, cwd: string) {
    const sourceId = state.currentSessionId, source = state.sessionsById[sourceId];
    const generation = ++sessionOpenGeneration; pendingOpen = undefined;
    const owns = () => generation === sessionOpenGeneration && state.currentSessionId === sourceId;
    const request = sessionState.captureSnapshotRequest();
    const res = await fetch('/api/session/selection', { method: 'POST', headers: api.headers(), body: JSON.stringify({ sessionId: sourceId, harnessId, cwd, ...(source?.creationRevision !== undefined ? { creationRevision: source.creationRevision } : {}) }) });
    const data = await res.json(); if (!owns()) return;
    if (!res.ok || data.ok === false) throw new Error(data.error || 'Could not configure the empty session');
    if (typeof data.sessionId !== 'string' || !data.sessionId) throw new Error('Invalid empty-session identity');
    if (data.sessionId !== sourceId) options.copySessionDraft?.(sourceId, data.sessionId);
    const view = sessionState.applySnapshot(data, { activate: true, request }); if (!view) return;
    writeActiveSessionIdToUrl(data.sessionId); rememberSessionCwd(data.cwd || cwd);
    if (data.sessionUiState) applySessionUiState(data.sessionUiState);
    // This selection can supersede the initial load before Send becomes ready.
    // Hydrate the new owner just like an opened tab, even if it reused the draft ID.
    const ownsSelection = () => generation === sessionOpenGeneration && state.currentSessionId === data.sessionId;
    if (await options.hydrateConversation(ownsSelection) && ownsSelection()) updateEmptyCwdChooser();
  }

  const creation = createSessionCreation({ api,
    view: () => state.sessionsById[state.currentSessionId],
    configure: configureEmptySession,
    onError: error => addMessage('system', error, 'error'),
  });
  const startNewSession = queueNewSession(
    () => state.currentCwd,
    (cwd) => {
      // Claim navigation synchronously, before catalog I/O. Both the queue and
      // overview rollback capture this same intent, including a slow first catalog.
      const generation = ++sessionOpenGeneration;
      const targetCwd = cwd || state.currentCwd, previousId = state.currentSessionId;
      const start = (harnessId: string) => {
        if (generation !== sessionOpenGeneration) return Promise.resolve();
        return startOrReuseSession(cwd, targetCwd, previousId, harnessId, generation);
      };
      try {
        const selected = creation.selectedHarness();
        return typeof selected === 'string' ? start(selected) : selected.then(start);
      } catch (error) { return Promise.reject(error); }
    },
    () => sessionOpenGeneration,
  );

  async function startOrReuseSession(cwd: string | undefined, targetCwd: string, previousSessionId: string, harnessId: string, generation: number) {
    const ownsNavigation = () => generation === sessionOpenGeneration;
    try {
    const findReusable = () => reusableEmptySession(state, targetCwd, options.hasSessionDraft, windowForNewSession(), harnessId);
    const pinNewSessions = state.settings.defaults.pinNewSessions === true;
    let reusable: ReturnType<typeof reusableEmptySession>;
    if (pinNewSessions) {
      // Discover candidates from the local projection, not a full corpus fetch.
      // Cached emptiness is only a hint: openSessionTab below rechecks the
      // authoritative snapshot before accepting even an already-active tab.
      // Finish an existing bootstrap scan so cold pinned tabs are discoverable,
      // but never start or force another corpus request on this path.
      if (sessionRefreshPromise) await sessionRefreshPromise;
      if (!ownsNavigation()) return;
      // Reuse only a blank tab of the window in front and the selected harness.
      reusable = findReusable();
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
          ...emptySessionCandidates(state, targetCwd, options.hasSessionDraft, windowForNewSession(), harnessId),
        ];
        for (const candidate of Array.from(new Map(candidates.map((item) => [item.id, item])).values())) {
          const request = sessionState.captureSnapshotRequest(candidate.id);
          const res = await fetch(`/api/state?sessionId=${encodeURIComponent(candidate.id)}&includeSessionUiState=false`, { headers });
          if (!ownsNavigation()) { await res.arrayBuffer(); return; }
          if (res.status === 404) {
            discardMissingSession(candidate.id);
            continue; // A stale pin may point at a deleted session.
          }
          if (!res.ok) throw new Error(await res.text());
          const data = await res.json();
          if (!ownsNavigation()) return;
          sessionState.applySnapshot(data, { request });
          reusable = findReusable();
          if (reusable) break;
        }
      }
    }
    while (reusable) {
      // Opening is the authoritative existence check and also refreshes an
      // already-active candidate, which removes transient local-only output.
      // A cached pin can disappear or gain a message between discovery and open.
      const openedId = reusable.id;
      const result = await openSessionTab(openedId, targetCwd, "push", { navigation: generation });
      if (!ownsNavigation()) return;
      if (result === "failed") return; // Never create a duplicate after a network/server failure.
      reusable = findReusable();
      if (result === "opened" && reusable?.id === openedId) break;
    }
    if (!reusable) {
      if (!ownsNavigation()) return;
      pendingOpen = undefined;
      const request = sessionState.captureSnapshotRequest();
      const res = await fetch("/api/sessions/new", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ ...(cwd ? { cwd } : {}), sessionId: previousSessionId, ...creation.creationRequest(harnessId) }),
      });
      if (!res.ok) {
        const error = await res.text();
        if (generation !== sessionOpenGeneration) return;
        throw new Error(error);
      }
      const data = await res.json();
      if (generation !== sessionOpenGeneration) return;
      if (typeof data.sessionId !== "string" || !data.sessionId.trim()) throw new Error("Unable to open new session");
      const view = sessionState.applySnapshot(data, { activate: true, request });
      if (!view) return;
      const closeRecentsOverlay = !elements.sessionDrawer.hidden && shouldCloseDrawerAfterSessionSwitch();
      writeActiveSessionIdToUrl(data.sessionId, "push", closeRecentsOverlay);
      rememberSessionCwd(cwd || data.cwd || state.currentCwd);
      overview.hide();
      sessionState.activate(data.sessionId);
      if (closeRecentsOverlay) setSessionDrawerOpen(false);
      clearMessages();
      markTranscriptLoading();
      const warning = sessionUiMutationWarning(data);
      if (warning) options.onUiStateUnavailable?.(warning);
      if (pinNewSessions && data.sessionId) {
        if (uiSync.ready) moveToLane(data.sessionId, windowForNewSession(), { cwd: data.cwd || targetCwd });
        else if (!uiSync.unavailable) pendingAutoPins.set(data.sessionId, data.cwd || targetCwd);
      }
      await refreshState();
      if (!ownsNavigation()) return;
      finishTranscriptLoading();
    }
    if (ownsNavigation() && !elements.sessionDrawer.hidden) {
      await refreshSessions(true);
      if (ownsNavigation() && !elements.sessionDrawer.hidden) scrollCurrentSessionIntoView();
    }
    } catch (error) {
      if (!ownsNavigation()) return;
      if (state.mainView.kind === "overview") overview.showError(error instanceof Error ? error.message : String(error));
      else throw error;
    }
  }

  function applySessionDrawerOpen(open: boolean) {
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
    elements.sessionDrawer.hidden = !open;
    elements.sessionBackdrop.hidden = !open;
    return applySessionDrawerOpen(open);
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
      const request = sessionState.captureSnapshotRequest();
      const res = await fetchSessionList(url, api.headers());
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      const warning = sessionUiUnavailableWarning(data);
      if (warning) { uiSync.markUnavailable(); options.onUiStateUnavailable?.(warning); }
      cachedSessions = (data.sessions || []).flatMap((item: SessionInfo) => {
        const view = sessionState.mergeSessionInfo(item, request);
        // No stale raw-runtime fallback in drawer/pin/delete/unread consumers.
        // Obsolete known lifetimes must not be reinserted into either cache.
        return view ? [{ ...item, runtime: view.runtime, isCurrent: item.id === state.currentSessionId }] : [];
      });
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
        syncFrontWindowSessions();
        if (uiSync.ready) persistSessionUiState({ lanes: state.lanes });
      }
      lastListFetchedAt = Date.now();
      scheduleSessionListRender();
      renderSessionBar();
      updateSessionButtonUnread();
      options.onDerivedSessionStateChanged?.();
    })().finally(() => { sessionRefreshPromise = undefined; });
    return sessionRefreshPromise;
  }

  async function applyOpenedSession(openRes: Response, ownsOpen: () => boolean, request: SessionSnapshotRequest): Promise<"applied" | "failed" | "obsolete"> {
    if (!ownsOpen()) return "failed";
    const data = await openRes.json();
    if (!ownsOpen()) return "failed";
    const responseSessionId = typeof data.sessionId === "string" ? data.sessionId : "";
    const view = sessionState.applySnapshot(data, { activate: Boolean(responseSessionId && responseSessionId === state.currentSessionId), request });
    if (!view) return "obsolete";
    if (responseSessionId && responseSessionId !== state.currentSessionId) return "failed";
    if (data.thinkingLevels) updateThinkingOptions(data.thinkingLevels);
    const hydrated = await options.hydrateConversation(ownsOpen);
    return hydrated && ownsOpen() && (!responseSessionId || responseSessionId === state.currentSessionId) ? "applied" : "failed";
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
    // The new title is not worked out here. The server sends the session's
    // state after every rename, and that state carries the name and the title.
    if (!cachedSessions.some((session) => session.id === sessionId)) void refreshSessionsSoon(); // bring the new session into the list
    renderSessionTitles();
  }

  /** Redraw every place that shows a session title. */
  function renderSessionTitles() {
    scheduleSessionListRender();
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
    state.lanes = next.lanes;
    state.sessionNotes = next.sessionNotes;
    syncFrontWindowSessions();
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
    document.body.classList.toggle("hasPinnedSessions", state.frontWindowSessions.length > 0 || Boolean(state.currentSessionId));
    scheduleSessionListRender();
    renderSessionBar();
    updateSessionButtonUnread();
    updateCurrentSessionPinButton();
    renderCurrentSessionBucketButton();
    options.onDerivedSessionStateChanged?.();
    // Durable worker origins need an initial runtime snapshot too, even when
    // no sessions are pinned and the drawer has never been opened.
    if ((state.frontWindowSessions.length > 0 || spawnOrigins().length > 0) && cachedSessions.length === 0) refreshSessions().catch(() => undefined);
    if (!restoredPersistedLaneFocus) {
      restoredPersistedLaneFocus = true;
      // An explicit startup link takes priority over remembered lane focus.
      if (!initialSessionDeepLink && state.mainView.kind === "conversation" && sessionOpenGeneration === startupNavigation) {
        const sourceSessionId = state.currentSessionId;
        window.setTimeout(() => {
          if (sessionOpenGeneration === startupNavigation && state.mainView.kind === "conversation" && state.currentSessionId === sourceSessionId) void switchFocusedLane(focusedLane);
        }, 0);
      } else if (initialSessionDeepLink && sessionOpenGeneration === startupNavigation) {
        const initialLane = laneOf(initialSessionDeepLink);
        // A fresh link brings the session's own window in front. A reload resumes the
        // window that was in front, even when the open session lives in another one.
        const reloaded = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
        if (initialLane && !(reloaded && laneOrder().includes(focusedLane))) {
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
    // Any successful authenticated bootstrap starts the existing coordinator.
    uiStateInitialization ??= uiSync.start(legacyBootSeed).then(() => {
      const ready = uiSync.ready;
      for (const [sessionId, cwd] of pendingAutoPins) {
        pendingAutoPins.delete(sessionId);
        if (ready && uiSync.ready && state.sessionsById[sessionId] && !laneEntry(sessionId)) moveToLane(sessionId, windowForNewSession(), { cwd });
      }
      return uiSync.ready;
    }).finally(() => overview.patch());
    return uiStateInitialization.then(() => uiSync.ready);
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

  function runtimeForSession(sessionId: string, metadata?: ReadonlyMap<string, SessionInfo>) {
    return state.sessionsById[sessionId]?.runtime ?? (metadata ? metadata.get(sessionId) : cachedSessions.find((session) => session.id === sessionId))?.runtime;
  }

  function isSessionRunning(sessionId: string, fallbackRunning = false, metadata?: ReadonlyMap<string, SessionInfo>) {
    return Boolean(fallbackRunning || runtimeForSession(sessionId, metadata)?.isRunning);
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
  function describeWorker(childId: string, metadata?: ReadonlyMap<string, SessionInfo>) {
    const cached = metadata ? metadata.get(childId) : cachedSessions.find((item) => item.id === childId);
    const cachedName = (cached ? titleForSessionId(childId) : "").replace(/^[⑂⤑]\s*/, "");
    return {
      name: cachedName || knownSessionNames.get(childId) || "",
      cwd: cached?.cwd,
    };
  }

  function waitingInfoFor(sessionId: string, metadata?: ReadonlyMap<string, SessionInfo>): WaitingInfo | undefined {
    const self = metadata ? metadata.get(sessionId) : cachedSessions.find((item) => item.id === sessionId);
    return waitingInfoFrom(sessionId, state.settlementDependencies[sessionId] || [], {
      selfRunning: isSessionRunning(sessionId, Boolean(self?.runtime?.isRunning), metadata),
      isRunning: (childId) => {
        const runtime = runtimeForSession(childId, metadata);
        return Boolean(runtime?.isRunning || Number(runtime?.pendingMessageCount || 0) > 0);
      },
      describe: childId => describeWorker(childId, metadata),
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
  function sessionIndicator(sessionId: string, fallbacks: { running?: boolean; unread?: boolean; includeCurrentUnread?: boolean }, metadata?: ReadonlyMap<string, SessionInfo>):
    | { kind: "running" }
    | { kind: "waiting"; waiting: { count: number; names: string[] } }
    | { kind: "unread" }
    | { kind: "none" } {
    const waiting = waitingInfoFor(sessionId, metadata);
    const kind = sessionIndicatorKind({
      running: isSessionRunning(sessionId, Boolean(fallbacks.running), metadata),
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

  async function markSessionRead(sessionId: string) {
    const id = sessionId.trim();
    if (!id) return;
    await uiSync.setUnread(id, false);
  }

  async function markSessionUnread(sessionId = state.currentSessionId) {
    const id = sessionId.trim();
    if (!id) return;
    await uiSync.setUnread(id, true);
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
      laneFilter === "all" ? "all windows" : `window: ${laneLabel(laneFilter)}`,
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
      : Math.max(appTop() + margin, rect.top - menuRect.height - 4);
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
    laneTitle.textContent = "Window";
    menu.append(laneTitle);

    // One entry for any number of windows: it names the window shown and opens the list of windows.
    const laneButton = document.createElement("button");
    laneButton.type = "button";
    laneButton.className = "sessionColorFilterMenuItem lane";
    laneButton.setAttribute("role", "menuitem");
    laneButton.setAttribute("aria-haspopup", "listbox");
    const laneButtonLabel = document.createElement("span");
    laneButtonLabel.textContent = laneFilter === "all" ? "All windows" : laneLabel(laneFilter);
    laneButton.setAttribute("aria-label", `Window: ${laneButtonLabel.textContent}`);
    laneButton.append(iconElement(laneFilter === "all" ? "layers" : laneIcon(laneDefinition(laneFilter))), laneButtonLabel, iconElement("chevron-right"));
    laneButton.addEventListener("click", () => {
      closeOpenSessionColorFilterMenu();
      openWindowPicker({
        anchor, label: "Show sessions in", choices: [{ id: "all", name: "All windows", icon: "layers" }, ...windowChoices()], selected: laneFilter,
        onPick: lane => { laneFilter = lane; renderSessionList(cachedSessions); },
      });
    });
    menu.append(laneButton);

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

  /** The server decides every title. It arrives with the list and with each session's state, and both land here. */
  function titleForSessionId(sessionId: string) {
    const session = state.sessionsById[sessionId];
    return session ? session.title || "New session" : "Session";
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
    syncFrontWindowSessions();
    renderSessionList(cachedSessions);
    renderSessionBar();
  }

  async function openSessionTab(sessionId: string, cwd: string, historyMode: "push" | "none" = "push", openOptions: { navigation?: number; onMissing?: () => void; keepWindow?: boolean } = {}): Promise<"opened" | "missing" | "failed"> {
    const openGeneration = openOptions.navigation ?? ++sessionOpenGeneration;
    if (openGeneration !== sessionOpenGeneration) return "failed";
    if (pendingOpen && pendingOpen.targetId !== state.currentSessionId) pendingOpen = undefined;
    const fromOverview = state.mainView.kind === "overview";
    const transaction = pendingOpen ?? {
      sessionId: state.currentSessionId,
      lane: focusedLane,
      checkpoint: !fromOverview && state.initialSyncComplete && !transcriptLoading ? options.checkpointTranscript() : undefined,
      mainView: state.mainView,
      citation: readSessionCitationFromUrl(),
      targetId: sessionId,
    };
    pendingOpen = transaction;
    transaction.targetId = sessionId;
    const targetLane = laneOf(sessionId);
    let missing = false;
    const ownsOpen = () => openGeneration === sessionOpenGeneration && pendingOpen === transaction && state.currentSessionId === sessionId;
    // Opening a session brings its window in front, except when returning from the
    // overview: the window chosen there stays, and the session shows as a loose tab.
    if (targetLane && !openOptions.keepWindow) focusedLane = targetLane;
    // A genuine open leaves overview synchronously, before optimistic activation.
    // Record loading intent once. Success never rewrites a later panel/artifact entry.
    overview.hide();
    const closeRecentsOverlay = historyMode !== "none" && !elements.sessionDrawer.hidden && shouldCloseDrawerAfterSessionSwitch();
    if (historyMode !== "none") writeActiveSessionIdToUrl(sessionId, "push", closeRecentsOverlay);
    sessionState.activate(sessionId);
    if (closeRecentsOverlay) setSessionDrawerOpen(false);
    clearMessages();
    markTranscriptLoading();
    renderSessionList(cachedSessions);
    renderSessionBar();
    try {
      const request = sessionState.captureSnapshotRequest(sessionId);
      const openRes = await fetch("/api/sessions/open", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ sessionId, cwd, clientId: api.clientId }),
      });
      if (!openRes.ok) {
        missing = openRes.status === 404;
        throw new Error(await responseErrorMessage(openRes, "Unable to open session"));
      }
      if (!ownsOpen()) { await openRes.arrayBuffer(); return "failed"; }
      const applied = await applyOpenedSession(openRes, ownsOpen, request);
      if (!ownsOpen()) return "failed";
      // An owned rejection is a failed open, not a silently successful blank tab.
      // Keep pendingOpen until catch can recover this transaction's origin.
      if (applied !== "applied") throw new Error("Unable to load session");
      // Keep the main branch's auth bootstrap and navigation/history owner.
      await startUiStateAfterAuth();
      if (!ownsOpen()) return "failed";
      rememberSessionCwd(cwd);
      markCachedCurrentSession(sessionId, cwd);
      if (targetLane) { focusedSessionByLane[targetLane] = sessionId; saveLaneFocus(); }
      pendingOpen = undefined;
      void markSessionRead(sessionId).catch(error => addMessage("system", String(error), "error"));
      options.onDerivedSessionStateChanged?.();
      return "opened";
    } catch (error) {
      if (!ownsOpen()) return "failed";
      const failedMainView = state.mainView;
      const ownsRecovery = (foregroundId: string, mainView: MainView) => openGeneration === sessionOpenGeneration
        && state.currentSessionId === foregroundId && state.mainView === mainView;
      focusedLane = transaction.lane;
      // Preserve the ready origin while rollback awaits: a newer open can
      // inherit it instead of treating this failed/loading target as ready.
      if (transaction.mainView.kind === "overview") {
        showOverview(transaction.mainView.returnSessionId, "replace");
        overview.showError(missing ? "Session is no longer available. Choose another session or retry." : error instanceof Error ? error.message : String(error));
      } else {
        // A ready origin keeps its existing local rollback/lease behavior.
        if (transaction.sessionId && transaction.checkpoint) {
          try {
            const response = await fetch(`/api/state?sessionId=${encodeURIComponent(transaction.sessionId)}`, { headers: api.headers() });
            await response.arrayBuffer();
          } catch { /* Offline rollback stays local. */ }
          if (!ownsOpen() || !ownsRecovery(sessionId, failedMainView)) return "failed";
        }
        pendingOpen = undefined;
        // Repair only this current merged entry. Adjacent origin duplicates may
        // remain; avoiding async success rewrites preserves newer panel history.
        if (transaction.citation?.entryId && transaction.citation.sessionId === transaction.sessionId) writeSessionCitationToUrl(transaction.citation, "replace");
        else writeActiveSessionIdToUrl(transaction.sessionId, "replace");
        sessionState.activate(transaction.sessionId);
        if (transaction.checkpoint) transaction.checkpoint.restore();
        else if (transaction.sessionId) {
          // Never call a loading placeholder a ready checkpoint. Hydrate this
          // explicit origin under the current generation, not a default SDK.
          clearMessages();
          markTranscriptLoading();
          const recoveryMainView = state.mainView;
          try { await refreshState(); } catch (recoveryError) {
            if (ownsRecovery(transaction.sessionId, recoveryMainView)) addMessage("system", String(recoveryError), "error");
          }
          if (!ownsRecovery(transaction.sessionId, recoveryMainView)) return "failed";
        }
        finishTranscriptLoading();
        if (!missing) addMessage("system", error instanceof Error ? error.message : String(error), "error");
      }
      renderSessionBar();
      if (missing) {
        discardMissingSession(sessionId);
        openOptions.onMissing?.();
      }
      options.onDerivedSessionStateChanged?.();
      return missing ? "missing" : "failed";
    } finally {
      if (openGeneration === sessionOpenGeneration && pendingOpen === transaction && state.currentSessionId !== sessionId) pendingOpen = undefined;
    }
  }

  /**
   * Open a session knowing only its id: resolve its cwd from the cached list
   * (falling back to the current one) and switch in place. This is what session
   * links elsewhere in the UI use, so they never need a full page reload.
   */
  async function openSessionById(sessionId: string, historyMode: "push" | "none" = "push") {
    if (!sessionId) return;
    const cached = cachedSessions.find((item) => item.id === sessionId);
    await openSessionTab(sessionId, cached?.cwd || laneEntry(sessionId)?.cwd || state.currentCwd || "", historyMode);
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

  function focusedLaneSessionCount() { return sessionsInLane(focusedLane).length; }

  /**
   * Store an edited window list. While the server is still on the previous version it would
   * refuse a list it cannot read (a starter window reordered, renamed or deleted), and that refusal would
   * leave this tab read-only. Say so instead of sending it.
   */
  function changeWindows(next: SessionLaneDefinition[], order?: UiIntent) {
    if (!uiSync.ready) return false;
    if (uiSync.formatVersion < 5 && !laneListReadableBy(next, uiSync.formatVersion)) {
      overview.showError("This window can be changed once the pi-web server is restarted; it is still on the previous version.");
      return false;
    }
    void persistSessionUiState({ laneDefinitions: next }, order);
    return true;
  }

  /** One step, like a new browser tab: the window exists and is in front at once; naming it is optional. */
  function createWindow() {
    if (!uiSync.ready || state.laneDefinitions.length >= 32) return;
    const names = new Set(state.laneDefinitions.map((value) => value.name));
    let number = 1;
    while (names.has(`Window ${number}`)) number += 1;
    const definition = { id: `lane-${crypto.randomUUID()}`, name: `Window ${number}` };
    changeWindows([...state.laneDefinitions, definition]);
    if (!laneOrder().includes(definition.id)) return;
    focusedLane = definition.id;
    saveLaneFocus();
    renderSessionBar();
  }

  async function openLaneSessionAt(index: number) {
    const target = sessionsInLane(focusedLane)[index];
    if (!target || target.sessionId === state.currentSessionId) return;
    const cached = cachedSessions.find((item) => item.id === target.sessionId);
    await openSessionTab(target.sessionId, cached?.cwd || target.cwd || state.currentCwd || "");
  }

  function changeNewSessionFolder(typing = false) {
    if (elements.emptyCwdChooserEl.hidden) return;
    openFolderPicker(state.currentCwd, typing);
  }

  function sessionChoices() {
    return [...cachedSessions]
      .sort((a, b) => (b.modified || "").localeCompare(a.modified || ""))
      .map((session) => ({
        id: session.id,
        title: titleForSessionId(session.id),
        firstMessage: session.firstMessage,
        cwd: session.cwd || "",
        current: session.id === state.currentSessionId,
        running: Boolean(session.runtime?.isRunning),
      }));
  }

  function updateCurrentSessionPinButton() {
    if (!currentSessionPinButton) return;
    const currentId = state.currentSessionId;
    const pinned = Boolean(currentId && laneOf(currentId) === focusedLane);
    currentSessionPinButton.hidden = !currentId;
    currentSessionPinButton.disabled = false;
    currentSessionPinButton.classList.toggle("pinned", pinned);
    currentSessionPinButton.title = `${pinned ? "Remove current session from" : "Keep current session in"} ${laneLabel(focusedLane)}`;
    currentSessionPinButton.setAttribute("aria-label", currentSessionPinButton.title);
    currentSessionPinButton.setAttribute("aria-pressed", String(pinned));
  }

  function toggleCurrentSessionPin() {
    const currentId = state.currentSessionId;
    if (!currentId) return;
    // The tab bar shows the window in front, so that is the window this adds to or removes from.
    if (laneOf(currentId) === focusedLane) removeFromLanes(currentId);
    else moveToLane(currentId, windowForNewSession(), { cwd: cachedSessions.find((session) => session.id === currentId)?.cwd || laneEntry(currentId)?.cwd || state.currentCwd });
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
            syncFrontWindowSessions();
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
          sessionInspector.openAt(tab, tab.dataset.sessionId!, "tab", event);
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

  function returnTargetSessionId() {
    if (state.mainView.kind !== "overview") return "";
    const id = state.mainView.returnSessionId;
    return cachedSessions.some(session => session.id === id) ? id : "";
  }

  const overviewTransition = createOverviewTransition(elements.messagesEl, () => sessionOpenGeneration);
  function overviewAnchor(id = returnTargetSessionId()) {
    const card = [...document.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].find(node => node.dataset.sessionId === id && !node.hidden && !node.closest<HTMLElement>("section")?.hidden);
    const bounds = card?.getBoundingClientRect(); const viewport = document.querySelector(".sessionLaneDrawerBody")?.getBoundingClientRect();
    if (!bounds || !viewport || bounds.width <= 0 || bounds.height <= 0) return;
    const left = Math.max(bounds.left, viewport.left), right = Math.min(bounds.right, viewport.right);
    const top = Math.max(bounds.top, viewport.top), bottom = Math.min(bounds.bottom, viewport.bottom);
    return right > left && bottom > top ? { x: (left + right) / 2, y: (top + bottom) / 2 } : undefined;
  }
  const overview = createSessionOverview({
    loadMetadata: () => refreshSessions(),
    loadPreviews: async (ids, signal) => {
      const query = new URLSearchParams(ids.map(id => ["id", id]));
      const response = await fetch(`/api/sessions/response-previews?${query}`, { headers: api.headers(), signal });
      if (!response.ok) throw Object.assign(new Error("Could not load previews"), { status: response.status });
      return await response.json();
    },
    close: () => { void leaveOverview(); },
    snapshot: () => {
      const sessionsById = new Map(cachedSessions.map(item => [item.id, item]));
      const unreadIds = new Set(state.sessionUnreadStates.map(item => item.sessionId));
      const notesById = new Map(state.sessionNotes.map(item => [item.sessionId, item.note]));
      const markersById = new Map(state.sessionMarkers.map(item => [item.sessionId, item.color]));
      return {
      laneDefinitions: state.laneDefinitions, focusedLane,
      entries: state.lanes, returnSessionId: returnTargetSessionId(), writable: uiSync.ready, layoutReady: (uiSync.ready || uiSync.unavailable) && (lastListFetchedAt > 0 || !sessionRefreshPromise),
      buckets: bucketColors().map(color => ({ id: color.id, label: markerColorLabel(color.id) })),
      items: state.lanes.map(entry => {
        const live = sessionsById.get(entry.sessionId);
        const unread = Boolean(unreadIds.has(entry.sessionId) || live?.unread);
        const running = isSessionRunning(entry.sessionId, Boolean(live?.runtime?.isRunning), sessionsById);
        return { id: entry.sessionId, title: titleForSessionId(entry.sessionId),
          firstMessage: live?.firstMessage, note: notesById.get(entry.sessionId), cwd: live?.cwd || entry.cwd,
          age: live?.modified ? formatRelativeTime(live.modified) : undefined,
          marker: markersById.get(entry.sessionId), unread,
          indicator: sessionIndicator(entry.sessionId, { running, unread, includeCurrentUnread: true }, sessionsById) };
      }),
      };
    },
    openSession: (id, cwd) => { overviewTransition.run("session", () => { void openSessionTab(id, cwd || state.currentCwd); }, () => overviewAnchor(id)); },
    openRecents: () => setSessionDrawerOpen(true),
    switchLane: lane => { focusedLane = lane; saveLaneFocus(); renderSessionBar(); },
    createLane: createWindow,
    renameLane: id => {
      // A server that has not been restarted yet stores no icons, so none is offered.
      openWindowEditor({
        name: laneLabel(id), icon: uiSync.formatVersion >= 5 ? laneIcon(laneDefinition(id)) : undefined,
        validate: value => laneName(value) ? undefined : "Use 1–40 characters without control characters.",
        onSave: (name, icon) => changeWindows(state.laneDefinitions.map(value => value.id === id ? { ...value, name: laneName(name)!, ...(icon ? { icon } : {}) } : value)),
      });
    },
    deleteLane: id => {
      // One window always remains: the session bar always has a window to show.
      if (state.laneDefinitions.length <= 1 || !window.confirm(`Delete window “${laneLabel(id)}”? Sessions will remain in Recents. No sessions will be deleted or stopped.`)) return;
      changeWindows(state.laneDefinitions.filter(value => value.id !== id));
    },
    reorderWindows: (id, target) => {
      if (!uiSync.ready || id === target) return false;
      const definitions = [...state.laneDefinitions];
      const from = definitions.findIndex(value => value.id === id);
      const to = definitions.findIndex(value => value.id === target);
      if (from < 0 || to < 0) return false;
      const [moved] = definitions.splice(from, 1);
      definitions.splice(to, 0, moved);
      return changeWindows(definitions, {
        kind: "order", field: "laneDefinitions", id,
        before: definitions[to + 1]?.id, after: definitions[to - 1]?.id,
      });
    },
    attachInspector: (element, id) => sessionInspector.attach(element, id, "lane"),
    inspect: (element, id) => sessionInspector.openAt(element, id, "lane"),
    reorder: (nextLanes, movedId) => {
      if (!uiSync.ready) return;
      const previous = laneEntry(movedId);
      const moved = nextLanes.find(entry => entry.sessionId === movedId);
      if (previous && moved && previous.lane !== moved.lane) {
        if (focusedSessionByLane[previous.lane] === movedId) delete focusedSessionByLane[previous.lane];
        if (state.currentSessionId === movedId) focusedSessionByLane[moved.lane] = movedId;
        saveLaneFocus();
      }
      state.lanes = nextLanes;
      const index = nextLanes.findIndex(entry => entry.sessionId === movedId);
      commitLanes(index >= 0 ? { kind: "order", field: "lanes", id: movedId,
        before: nextLanes[index + 1]?.sessionId, after: nextLanes[index - 1]?.sessionId } : undefined);
      // No parking-note prompt here: it would interrupt arranging. A note is added from the row's actions menu.
    },
  });
  function showOverview(returnSessionId = state.currentSessionId, historyMode: "push" | "replace" | "none" = "push") {
    ++sessionOpenGeneration;
    pendingOpen = undefined;
    if (historyMode !== "none") writeOverviewToHistory(returnSessionId, historyMode);
    options.presentOverview(returnSessionId);
    clearMessages();
    transcriptLoading = false;
    updateEmptyCwdChooser();
    overview.open(historyMode === "none");
    renderSessionList(cachedSessions);
    renderSessionBar();
  }
  async function leaveOverview(missingIds: ReadonlySet<string> = new Set()) {
    if (state.mainView.kind !== "overview") return;
    const returnId = state.mainView.returnSessionId;
    const generation = sessionOpenGeneration;
    try {
      // A known return target can animate immediately. Opening is already an
      // authoritative existence check; only an unknown target needs discovery.
      const cachedReturn = cachedSessions.find(item => item.id === returnId && !missingIds.has(item.id));
      if (!cachedReturn) await refreshSessions(true);
      const available = cachedSessions.filter(item => !missingIds.has(item.id));
      const existing = new Set(available.map(item => item.id));
      const lane = sessionsInLane(focusedLane).filter(entry => existing.has(entry.sessionId));
      const targetId = existing.has(returnId) ? returnId
        : lane.find(entry => entry.sessionId === focusedSessionByLane[focusedLane])?.sessionId
          || lane[0]?.sessionId
          || [...available].sort((a, b) => String(b.modified || "").localeCompare(String(a.modified || "")) || a.id.localeCompare(b.id))[0]?.id;
      if (generation !== sessionOpenGeneration || state.mainView.kind !== "overview" || state.mainView.returnSessionId !== returnId) return;
      overviewTransition.run("session", () => {
        const opening = targetId
          ? openSessionTab(targetId, cachedSessions.find(item => item.id === targetId)?.cwd || state.currentCwd || "", "push", { keepWindow: targetId === returnId, onMissing: () => { void leaveOverview(new Set([...missingIds, targetId])); } })
          : startNewSession();
        const owner = sessionOpenGeneration;
        void opening.then(() => {
          if (owner === sessionOpenGeneration && document.activeElement === document.body) document.querySelector<HTMLElement>(".sessionOverviewButton")?.focus({ preventScroll: true });
        }, error => {
          if (owner !== sessionOpenGeneration) return;
          if (state.mainView.kind !== "overview") showOverview(returnId, "replace");
          overview.showError(error instanceof Error ? error.message : String(error));
        });
      }, () => overviewAnchor(targetId));
    } catch (error) {
      if (generation === sessionOpenGeneration && state.mainView.kind === "overview") overview.showError(error instanceof Error ? error.message : String(error));
    }
  }
  function openLaneDrawer() {
    overviewTransition.flush();
    if (state.mainView.kind !== "overview") overviewTransition.run("overview", () => showOverview(), () => overviewAnchor());
  }

  /** The open session's draft is already visible in the composer, so only the other tabs show one. */
  function showsDraft(sessionId: string) {
    return sessionId !== state.currentSessionId && options.hasSessionDraft(sessionId);
  }

  function renderSessionBar() {
    creation.refresh();
    // The window in front was deleted, here or in another tab: the first window comes forward.
    if (uiSync.ready && !laneOrder().includes(focusedLane)) { focusedLane = laneOrder()[0]; saveLaneFocus(); }
    syncFrontWindowSessions();
    overview.patch();
    if (sessionBarGestureInFlight) {
      sessionBarRenderQueued = true;
      return;
    }
    const bar = elements.sessionBarEl;
    const laneEntries = sessionsInLane(focusedLane).map((entry) => ({ id: entry.sessionId, cwd: entry.cwd }));
    updateSessionButtonUnread();

    const currentId = state.currentSessionId;
    const returnSessionId = returnTargetSessionId();
    const displayId = currentId || returnSessionId;
    const displayIsInFocusedLane = Boolean(displayId && laneEntries.some((entry) => entry.id === displayId));
    const renderedIds = [...laneEntries.map((entry) => entry.id), ...(displayId && !displayIsInFocusedLane ? [displayId] : [])];
    const barRenderKey = JSON.stringify({
      mainView: state.mainView.kind,
      focusedLane,
      window: laneLabel(focusedLane),
      // The overview button draws the window's icon, which can change without its name.
      windowIcon: laneIcon(laneDefinition(focusedLane)),
      currentId,
      returnSessionId,
      laneEntries,
      tabs: renderedIds.map((sessionId) => {
        const live = cachedSessions.find((session) => session.id === sessionId);
        const running = (state.sessionsById[sessionId]?.runtime ?? live?.runtime)?.isRunning
          ?? (sessionId === currentId ? sessionRuntime(state).isRunning : false);
        const indicator = sessionIndicator(sessionId, { running, unread: live?.unread });
        return {
          sessionId,
          title: titleForSessionId(sessionId),
          cwd: live?.cwd || laneEntries.find((entry) => entry.id === sessionId)?.cwd || state.currentCwd,
          running,
          indicator: indicator.kind,
          waiting: indicator.kind === "waiting" ? indicator.waiting.names : undefined,
          marker: markerForSession(sessionId)?.color,
          note: noteForSession(sessionId),
          origin: originParentOf(sessionId),
          draft: showsDraft(sessionId),
        };
      }),
    });
    if (barRenderKey === lastSessionBarRenderKey) {
      updateCurrentSessionPinButton();
      return;
    }
    lastSessionBarRenderKey = barRenderKey;

    if (laneEntries.length === 0 && !displayId && state.mainView.kind !== "overview") {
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
      const ids = laneOrder(); const next = ids[(ids.indexOf(focusedLane) + 1) % ids.length];
      void switchFocusedLaneFromSwipe(next);
    };
    bar.onpointermove = continueLaneSwipe;
    bar.onpointerup = (event) => { continueLaneSwipe(event); laneSwipe = undefined; };
    bar.onpointercancel = () => { laneSwipe = undefined; };
    const launcher = document.createElement("button"); launcher.type = "button"; launcher.className = "sessionOverviewButton"; launcher.title = `Session overview — ${laneLabel(focusedLane)}`; launcher.setAttribute("aria-label", launcher.title); launcher.append(sessionLaneIcon(laneDefinition(focusedLane))); launcher.addEventListener("click", () => openLaneDrawer()); bar.append(launcher);

    updateCurrentSessionPinButton();

    let activeTab: HTMLElement | undefined;
    const appendTab = (sessionId: string, label: string, cwd: string, options: { laned: boolean; running?: boolean; unread?: boolean }) => {
      const isActive = currentId === sessionId;
      const isReturnTarget = returnSessionId === sessionId;
      const indicator = sessionIndicator(sessionId, { running: options.running, unread: options.unread });
      const unread = indicator.kind === "unread";
      const markerColor = colorForMarker(markerForSession(sessionId)?.color);
      const tab = document.createElement("div");
      tab.className = `sessionBarTab${isActive ? " active" : ""}${isReturnTarget ? " return-target" : ""}${unread ? " unread" : ""}${options.running ? " running" : ""}${options.laned ? " laned" : " temporary"}${markerColor ? ` marked marker-${markerColor.id}` : ""}`;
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
      if (isReturnTarget) open.setAttribute("aria-description", "The session you will return to");
      const sessionNote = noteForSession(sessionId);
      const draft = showsDraft(sessionId);
      open.title = [label, isReturnTarget ? "The session you will return to" : "", sessionNote ? `Note: ${sessionNote}` : "", markerColor ? `${markerColor.label} marker` : "", draft ? "Unsent draft" : "", unread ? "Unread activity" : ""].filter(Boolean).join(" · ");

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
      if (draft) {
        const draftIcon = iconElement("pencil");
        draftIcon.classList.add("sessionBarDraftIcon");
        open.prepend(draftIcon);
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
        close.title = `Remove from ${laneLabel(focusedLane)}`;
        close.setAttribute("aria-label", `${close.title}: ${label}`);
        setIcon(close, "x");
        close.addEventListener("click", () => removeFromLanes(sessionId));
        tab.append(close);
      } else {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "sessionBarTabAction";
        pin.title = `Keep in ${laneLabel(focusedLane)}`;
        pin.setAttribute("aria-label", `${pin.title}: ${label}`);
        setIcon(pin, "pin");
        pin.disabled = !isActive;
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

    if (displayId && !displayIsInFocusedLane) {
      const live = cachedSessions.find((s) => s.id === displayId);
      if (laneEntries.length > 0) {
        const separator = document.createElement("div");
        separator.className = "sessionBarSeparator";
        separator.setAttribute("aria-hidden", "true");
        bar.append(separator);
      }
      appendTab(displayId, titleForSessionId(displayId), live?.cwd || state.currentCwd, {
        laned: false,
        running: (state.sessionsById[displayId]?.runtime ?? live?.runtime)?.isRunning ?? sessionRuntime(state, displayId).isRunning,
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
    if (item.id === state.currentSessionId) throw new Error("Switch to another session before deleting the current session.");
    if (item.runtime?.isRunning) throw new Error("Wait for the session to finish before deleting it.");

    const title = titleForSessionId(item.id);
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
    syncFrontWindowSessions();
    state.sessionMarkers = state.sessionMarkers.filter((marker) => marker.sessionId !== item.id);
    if (data.id === item.id) uiSync.hideDeletedSession(item.id);
    renderSessionList(cachedSessions);
    renderSessionBar();
    const warning = sessionUiMutationWarning(data);
    if (warning) options.onUiStateUnavailable?.(warning);
    addMessage("system", data.disposition === "trashed" ? "Session moved to trash." : "Session deleted.");
  }

  function getSessionActions(item: SessionInfo, cwd: string, anchor: HTMLElement): SessionAction[] {
    const deleteDisabledReason = item.id === state.currentSessionId
      ? "Switch to another session before deleting the current session"
      : item.runtime?.isRunning
        ? "Wait for the session to finish before deleting it"
        : undefined;
    const lane = laneOf(item.id);
    return [
      {
        id: unreadStateForSession(item.id) ? "mark-read" : "mark-unread",
        label: unreadStateForSession(item.id) ? "Mark as read" : "Mark as unread",
        run: () => unreadStateForSession(item.id) ? markSessionRead(item.id) : markSessionUnread(item.id),
      },
      // One entry for any number of windows: it opens the list of windows where the menu was.
      { id: "move-to-window", label: "Move to window…", icon: "app-window" as IconName, run: () => openWindowPicker({
        anchor, label: "Move to window", choices: windowChoices(), selected: lane, align: "end",
        onPick: target => {
          if (target === lane) return;
          moveToLane(item.id, target, { cwd: item.cwd || cwd });
          // The list keeps focus through its own redraw, but only if this row's button still had it. If the list was
          // drawn again while the window list was open, that button is gone, so name the row's new one.
          elements.sessionListEl.querySelector<HTMLElement>(`.sessionItem[data-session-id="${CSS.escape(item.id)}"] .sessionItemActionsBtn`)?.focus({ preventScroll: true });
        },
      }) },
      { id: "edit-session-note", label: noteForSession(item.id) ? "Edit note" : "Add note", run: () => editSessionNote(item.id) },
      ...(lane ? [
        { id: "drop-lane", label: `Remove from ${laneLabel(lane)}`, run: () => removeFromLanes(item.id) },
      ] : []),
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

    for (const action of getSessionActions(item, cwd, anchor)) {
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

    const giveFocusBack = keepFocusAcrossRedraw(elements.sessionListEl);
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
    giveFocusBack();
    return true;
  }

  /** Draw the list again. Whatever in it has keyboard focus keeps it, although every element is replaced. */
  function renderSessionList(sessions: SessionInfo[]) {
    const giveFocusBack = keepFocusAcrossRedraw(elements.sessionListEl);
    drawSessionList(sessions);
    giveFocusBack();
  }

  function drawSessionList(sessions: SessionInfo[]) {
    // A window can be deleted, here or in another tab, while the filter points at it.
    if (laneFilter !== "all" && uiSync.ready && !laneOrder().includes(laneFilter)) laneFilter = "all";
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
      return [titleForSessionId(item.id), item.cwd || "", item.firstMessage || ""]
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

    // A worker whose parent is not in this list has no row to nest under, so it is an ordinary
    // row in its own folder, like any session without a parent. Keep the list's recency order.
    const listOrder = new Map(sessions.map((session, index) => [session.id, index]));
    const topLevelBranches = [...workerView.roots, ...workerView.unattachedWorkers]
      .sort((a, b) => (listOrder.get(a.node.id) ?? 0) - (listOrder.get(b.node.id) ?? 0));
    const groups = new Map<string, WorkerBranchView<SessionInfo>[]>();
    for (const branch of topLevelBranches) {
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
      group.className = `sessionFolderGroup${folderPinned ? " pinned" : ""}${folderOpen ? " open" : ""}`;
      group.dataset.focusScope = `folder:${cwd}`;

      const header = document.createElement("div");
      header.className = "sessionFolderHeader";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "sessionFolderToggle";
      toggle.setAttribute("aria-expanded", String(folderOpen));
      toggle.title = folderOpen ? "Collapse folder" : "Expand folder";
      const chevron = folderGlyph(folderOpen);
      const labels = document.createElement("span");
      labels.className = "sessionFolderLabels";
      const name = folderNameLabel(folderLabels.get(cwd) || folderName(cwd));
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

    if (filterActive && orderedEntries.length === 0) {
      elements.sessionListEl.replaceChildren(laneFilters);
      const empty = document.createElement("p");
      empty.className = "sessionEmpty";
      empty.textContent = query
        ? "No matching sessions."
        : unreadFilterActive
          ? "No unread sessions."
          : laneFilter !== "all"
            ? "No sessions in the selected window."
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
    const inWindow = laneDefinition(laneOf(item.id) || "");
    const indicator = sessionIndicator(item.id, { running: item.runtime?.isRunning, unread: item.unread });
    const unread = indicator.kind === "unread";
    const workerCount = options.branch?.node.descendantWorkerCount || 0;
    const runningWorkerCount = options.branch?.node.runningDescendantWorkerCount || 0;
    const waiting = workerCount === 0 && indicator.kind === "waiting" ? indicator.waiting : undefined;
    const workerDepth = options.workerDepth || 0;
    const row = document.createElement("div");
    row.className = `sessionItem${item.id === state.currentSessionId ? " current" : ""}${unread ? " unread" : ""}${inWindow ? " inWindow" : ""}${markerColor ? ` marked marker-${markerColor.id}` : ""}${workerDepth > 0 ? " sessionItemWorker" : ""}${options.branch?.contextOnly ? " sessionItemContext" : ""}`;
    row.dataset.sessionId = item.id;
    row.dataset.workerDepth = String(workerDepth);
    if (workerDepth > 0) row.style.setProperty("--session-worker-depth", String(workerDepth));
    if (item.id === state.currentSessionId) row.setAttribute("aria-current", "page");

    // There is no leading slot by default: the window icon and bucket colour ride on the time.
    // While a quick bucket is chosen, a leading flag button marks or unmarks the session.
    const quickBucket = quickBucketColor ? colorForMarker(quickBucketColor) : undefined;
    const quickBucketSelected = Boolean(quickBucket && markerColor?.id === quickBucket.id);
    let markerButton: HTMLButtonElement | undefined;
    if (quickBucket) {
      const button = document.createElement("button");
      markerButton = button;
      button.type = "button";
      button.className = `sessionItemMarkerBtn toolMarker marker-${quickBucket.id}${quickBucketSelected ? " selected" : ""}`;
      button.title = quickBucketSelected ? `Remove ${quickBucket.label} bucket` : `Mark session ${quickBucket.label}`;
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(quickBucketSelected));
      button.append(iconElement("flag"));
      button.addEventListener("click", () => {
        if (quickBucketSelected) clearSessionMarker(item.id);
        else setSessionMarker(item.id, quickBucket.id);
      });
    }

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
    title.textContent = titleForSessionId(item.id);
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

    // The meta shows the window icon in front of the time, and the bucket colours the time.
    // A parent row shows its worker summary where the time would be.
    const meta = document.createElement("span");
    meta.className = "sessionItemMeta";
    if (inWindow) {
      const windowIcon = document.createElement("span");
      windowIcon.className = "sessionItemWindowIcon";
      windowIcon.title = `In ${inWindow.name}`;
      windowIcon.setAttribute("role", "img"); windowIcon.setAttribute("aria-label", windowIcon.title);
      windowIcon.append(sessionLaneIcon(inWindow));
      meta.append(windowIcon);
    }
    if (workerCount > 0) {
      const summary = document.createElement("span");
      summary.className = `sessionWorkerSummary${runningWorkerCount > 0 ? " running" : ""}`;
      summary.textContent = runningWorkerCount > 0
        ? `${workerCount} worker${workerCount === 1 ? "" : "s"} · ${runningWorkerCount} running`
        : `${workerCount} worker${workerCount === 1 ? "" : "s"}`;
      summary.title = markerColor ? `${summary.textContent} · ${markerColor.label} bucket` : summary.textContent;
      meta.append(summary);
    } else {
      const time = document.createElement("span");
      time.className = "sessionItemTime";
      time.textContent = formatRelativeTime(item.modified);
      if (markerColor) time.title = `${markerColor.label} bucket`;
      meta.append(time);
      if (item.messageCount !== undefined) meta.append(` · ${item.messageCount}`);
    }

    navBtn.append(titleRow, meta);
    navBtn.addEventListener("click", async () => {
      const result = await openSessionTab(item.id, item.cwd || cwd);
      if (result === "failed" && !elements.sessionDrawer.hidden) void refreshSessions().catch(() => undefined);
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
    if (markerButton) row.append(markerButton);
    if (workerToggle) {
      row.append(workerToggle);
    } else {
      // Every row keeps the chevron column, so a worker's title sits right of its parent's.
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
    document.addEventListener("pi-web-bucket-labels-changed", () => {
      renderSessionList(cachedSessions);
      renderSessionBar();
      renderCurrentSessionBucketButton();
      renderSessionColorFilterButton();
    });
    installOverviewGesture(elements.messagesEl, () => { if (!options.interceptOverviewPinch?.()) openLaneDrawer(); }, "in", options.onOverviewPinchProgress);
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
      // Keep the chip mounted and visible beneath its modal status card. Focus
      // returns here on close, including on narrow layouts.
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
    if (state.frontWindowSessions.length > 0 && !readPersistedSessionDrawerOpen()) {
      refreshSessions().catch(() => undefined);
    }
  }

  return {
    init,
    // External reconciliation requests represent a known state transition and
    // must bypass the drawer-open TTL. Internal opportunistic reads still dedupe.
    refreshSessions: () => refreshSessions(true),
    setSessionDrawerOpen,
    initializeCreation: creation.initialize,
    startNewSession,
    toggleCurrentSessionPin,
    beginTranscriptLoading,
    updateEmptyCwdChooser,
    finishTranscriptLoading,
    updateSessionRuntime,
    updateSessionName,
    renderSessionTitles,
    removeSession,
    renderSessionBar,
    renderCurrentSessionBucketButton,
    applySessionUiState,
    startUiStateAfterAuth,
    markUiStateUnavailable: () => uiSync.markUnavailable(),
    canEditUiState: () => uiSync.ready,
    saveBucketPreference: (patch, order) => persistSessionUiState(patch, order),
    markSessionRead,
    showOverview,
    previewConnection: overview.previewConnection,
    previewReady: overview.previewReady,
    previewWire: overview.previewWire,
    navigationGeneration: () => sessionOpenGeneration,
    waitingInfoFor,
    activeWorkersFor,
    openSessionTab,
    openSessionById,
    openAdjacentPinnedSession,
    focusedLaneSessionCount,
    openLaneSessionAt,
    openOverview: openLaneDrawer,
    createWindow,
    changeNewSessionFolder,
    sessionChoices,
  };
}
