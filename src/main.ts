import "./style.css";
import "./styles/resizeHandle.css";
import "./components/diff.css";
import "./git/git.css";
import "./files/files.css";
import "./files/artifacts.css";
import "./styles/appLayout.css";
import "./styles/debugDiagnostics.css";
import "highlight.js/styles/github-dark.css";
import { createApiClient } from "./app/api.js";
import { captureConversationNavigation, unappliedServerNavigation, type ConversationNavigationScope } from "./app/conversationNavigation.js";
import { getAppElements, initAppHeightSync } from "./app/elements.js";
import { initSwAutoReload } from "./app/sw-update.js";
import { initDebugDiagnostics } from "./app/debugDiagnostics.js";
import { focusIfKeyboardFriendly } from "./app/focus.js";
import { iconElement, setIcon } from "./app/icons.js";
import { createCommandPalette, type CommandPaletteController, type PaletteItem } from "./app/commandPalette.js";
import { attachShortcutHint, createShortcutHelp, createSingleKeyPreference, keycaps, type ShortcutHelpController } from "./app/shortcutHelp.js";
import {
  defaultShortcutGroup, initKeyboardShortcuts, isEditableTarget, runShortcut, shortcutAvailability, shortcutKeys, shortcutLabel,
  type Shortcut, type ShortcutEnvironment, type ShortcutReference,
} from "./app/shortcuts.js";
import { createRightPanelManager } from "./layout/rightPanel.js";
import { panelOverlayModeQuery, sessionDrawerAutoCloseQuery } from "./layout/responsive.js";
import {
  absoluteSessionCitationHref,
  createAppState,
  readActiveSessionIdFromHistoryState,
  readActiveSessionIdFromUrl,
  readMainViewFromHistoryState,
  type MainView,
  readSessionCitationFromUrl,
  sessionCitationHref,
  sessionUiUnavailableWarning,
  syncActiveSessionIdHistoryState,
  writeSessionCitationToUrl,
  type SessionCitation,
} from "./app/types.js";
import {
  activeSessionState,
  activeSessionStats,
  captureSessionSnapshotRequest,
  snapshotRequestOwner,
  mergeSessionInfo,
  patchSessionRuntime,
  reduceSessionSnapshot,
  removeSessionState,
  replaceSessionRuntime,
  selectSession,
  sessionRuntime,
  setSessionStats,
  type ApplySessionSnapshotOptions,
  type RuntimeActivityUpdate,
  type SessionRuntimeTransition,
  type SessionStateController,
} from "./app/sessionState.js";
import { createComposerSuggestions } from "./composer/suggestions.js";
import { createComposer, type ComposerController } from "./composer/composer.js";
import { activeCapturePhase, cancelActiveCapture, finishActiveCapture, type ComposerCaptureDescriptor } from "./composer/composerCapture.js";
import { contributionShortcutId, readContributionShortcuts, type ContributionShortcut } from "../server/shared/contributionShortcuts.js";
import { initActionLauncher, type ActionLauncherController } from "./app/actionLauncher.js";
import { createContextMeter, type ContextMeterController } from "./composer/contextMeter.js";
import { createActiveWorkerDock, type ActiveWorkerDockController } from "./composer/activeWorkerDock.js";
import { createWebHeaderActions } from "./extensions/webHeaderActions.js";
import { renderWebFooters } from "./extensions/webFooter.js";
import { createWebPanels, type WebPanelsController } from "./extensions/webPanels.js";
import { createWorkspaceTrust, type WorkspaceTrustController } from "./extensions/workspaceTrust.js";
import { configureArtifactPreviews, setArtifactPreviews } from "./extensions/artifactPreviews.js";
import { initGitPanel, type GitPanelController } from "./git/panel.js";
import { initFilesPanel, type FilesPanelController } from "./files/panel.js";
import { configureArtifactPanelOpener, configureArtifactPreviewActions, createMarkdownRenderer, setArtifactPreviewActions } from "./markdown/render.js";
import { configureImagePreviewOpener } from "./components/imageActions.js";
import { createMessageList, type MessageActionContext, type MessageList } from "./messages/messageList.js";
import { createQuoteReplies } from "./quotes/quoteReplies.js";
import { createSessionDraftStore } from "./drafts/sessionDraftStore.js";
import { createModelSettings, modelKey, modelLabel, type ModelSettings } from "./models/modelSettings.js";
import { createRealtime, type RealtimeController } from "./realtime/realtime.js";
import { createSessions, type SessionsController } from "./sessions/sessionDrawer.js";
import { createSettlementDependencyStore } from "./sessions/settlementDependencies.js";
import { createSettings, type SettingsController } from "./settings/settings.js";
import { createSystemInfo, type SystemInfoController } from "./systemInfo/systemInfo.js";
import { createStatusBar, type StatusBar } from "./status/statusBar.js";
import { createSessionInfo, type SessionInfoController } from "./sessionInfo/sessionInfo.js";
import { createToolCards } from "./tools/toolCards.js";
import { createConversationTree, type ConversationTreeController } from "./tree/conversationTree.js";

try {
  localStorage.removeItem("pi-web-token");
} catch {
  // Storage can be unavailable under privacy policies; legacy credentials still must never be read.
}

initAppHeightSync();
initSwAutoReload();

const elements = getAppElements();
const state = createAppState();
function panelSessionReference() {
  const view = readMainViewFromHistoryState();
  if (view.kind === "overview") return view.returnSessionId;
  return readActiveSessionIdFromUrl() || readActiveSessionIdFromHistoryState() || state.currentSessionId;
}
let preferencesWarningShown = false;
function showPreferencesWarning(warning: string) {
  if (preferencesWarningShown) return;
  preferencesWarningShown = true;
  const notice = document.createElement("div");
  notice.id = "sessionPreferencesWarning";
  notice.setAttribute("role", "status");
  notice.className = "sessionPreferencesWarning";
  notice.textContent = `Session preferences are read-only. Chat remains available. ${warning} Reload to retry.`;
  // Inside the existing composer grid row, not a new implicit .app row that
  // can fall outside its fixed-height viewport.
  elements.formEl.prepend(notice);
}
const settlementDependencies = createSettlementDependencyStore(state.settlementDependencies);
const sessionDrafts = createSessionDraftStore();
initDebugDiagnostics(state);
const rightPanels = createRightPanelManager();
const api = createApiClient(state);
configureArtifactPreviewActions({ headers: api.headers, getSessionId: panelSessionReference });
configureArtifactPreviews({ headers: api.headers, getSessionId: panelSessionReference });

/**
 * Shortcuts that extensions declared for their own contributions, for the
 * active session. Core's keys win: `coreShortcutIds` is filled once core's
 * shortcuts are defined, and a declared key that is already taken is dropped.
 */
const coreShortcutIds = new Set<string>();
let contributedCaptures: ComposerCaptureDescriptor[] = [];
let contributedPanels: Array<{ key: string; shortcuts?: unknown }> = [];
let captureDescriptors: ComposerCaptureDescriptor[] = [];
let panelShortcuts = new Map<string, ContributionShortcut[]>();
let extensionShortcutCache: Shortcut[] | undefined;
function claimContributionShortcuts(declared: unknown, taken: Set<string>, owner: string) {
  return readContributionShortcuts(declared).filter((shortcut) => {
    const id = contributionShortcutId(shortcut);
    if (taken.has(id)) {
      console.warn(`pi-web: shortcut ${id} declared by ${owner} is already in use and was ignored.`);
      return false;
    }
    taken.add(id);
    return true;
  });
}
/** One pass over captures, then panels, decides which declared keys are in effect. */
function resolveExtensionShortcuts() {
  const taken = new Set(coreShortcutIds);
  captureDescriptors = contributedCaptures.map((entry) => ({ ...entry, shortcuts: claimContributionShortcuts(entry.shortcuts, taken, entry.key) }));
  panelShortcuts = new Map(contributedPanels.map((entry) => [entry.key.trim(), claimContributionShortcuts(entry.shortcuts, taken, entry.key)]));
  extensionShortcutCache = undefined;
  composer?.setCaptureContributions(captureDescriptors);
  quoteReplies?.setCaptureContributions(captureDescriptors);
  actionLauncher?.setExtensionShortcutHints(Object.fromEntries([...panelShortcuts]
    .flatMap(([key, shortcuts]) => shortcuts[0] ? [[key, shortcutLabel(shortcuts[0])]] : [])));
}

let messages: MessageList;
let composer: ComposerController;
let composerSuggestions: ReturnType<typeof createComposerSuggestions>;
let contextMeter: ContextMeterController;
let activeWorkerDock: ActiveWorkerDockController;
let modelSettings: ModelSettings;
let sessions: SessionsController;
function handleSessionUiStateWarning(warning: string) {
  sessions.markUiStateUnavailable();
  showPreferencesWarning(warning);
}
let settings: SettingsController;
let workspaceTrust: WorkspaceTrustController;
let systemInfo: SystemInfoController;
let sessionInfo: SessionInfoController;
let statusBar: StatusBar;
let conversationTree: ConversationTreeController;
let gitPanel: GitPanelController;
let filesPanel: FilesPanelController;
const webPanels: WebPanelsController = createWebPanels({ rightPanels, apiHeaders: api.headers, getSessionId: panelSessionReference });
let actionLauncher: ActionLauncherController;
let realtime: RealtimeController;
type PendingCitation = { reference: SessionCitation & { entryId: string }; serial: number };
let citationSerial = 0;
let pendingCitation: PendingCitation | undefined;

function queueCitation(reference: SessionCitation | undefined) {
  pendingCitation = reference?.entryId ? { reference: { sessionId: reference.sessionId, entryId: reference.entryId }, serial: citationSerial } : undefined;
}

let citationDialog: HTMLDialogElement | undefined;
let citationDialogBody: HTMLElement | undefined;
let citationDialogRestoreFocus: HTMLElement | null = null;

function closeCitationDialog() {
  if (citationDialog?.open) citationDialog.close();
}

function dismissCitationDialog() {
  citationSerial++;
  pendingCitation = undefined;
  closeCitationDialog();
}

function ensureCitationDialog() {
  if (citationDialog) return citationDialog;
  const dialog = document.createElement("dialog");
  dialog.className = "citationQuoteDialog";
  dialog.setAttribute("aria-labelledby", "citationQuoteTitle");
  const header = document.createElement("header");
  const title = document.createElement("h2");
  title.id = "citationQuoteTitle";
  title.textContent = "Referenced message";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "citationQuoteClose";
  close.title = "Close referenced message";
  close.setAttribute("aria-label", close.title);
  close.append(iconElement("x"));
  const body = document.createElement("div");
  body.className = "citationQuoteBody";
  header.append(title, close);
  dialog.append(header, body);
  document.body.append(dialog);
  close.addEventListener("click", dismissCitationDialog);
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dismissCitationDialog(); });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    dismissCitationDialog();
  });
  dialog.addEventListener("close", () => {
    const target = citationDialogRestoreFocus;
    citationDialogRestoreFocus = null;
    requestAnimationFrame(() => target?.focus());
  });
  citationDialog = dialog;
  citationDialogBody = body;
  return dialog;
}

function citationLink(label: string, reference: SessionCitation) {
  const link = document.createElement("a");
  link.href = sessionCitationHref(reference);
  link.dataset.sessionCitation = "true";
  link.className = "sessionCitation citationQuoteLink";
  link.title = reference.entryId ? "Open exact saved message" : "Open session";
  link.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    closeCitationDialog();
    void openCitation(reference);
  });
  const icon = iconElement("message-circle");
  icon.classList.add("sessionCitationChatIcon");
  link.append(icon, label);
  return link;
}

function citationStillCurrent(pending: PendingCitation) {
  const locationReference = readSessionCitationFromUrl();
  return pending.serial === citationSerial && state.currentSessionId === pending.reference.sessionId
    && locationReference?.sessionId === pending.reference.sessionId && locationReference.entryId === pending.reference.entryId;
}

function renderCitationDialog(pending: PendingCitation, headingText: string, text: string, truncated = false) {
  const dialog = ensureCitationDialog();
  const body = citationDialogBody!;
  body.replaceChildren();
  const heading = document.createElement("strong");
  heading.textContent = headingText;
  const quote = document.createElement("blockquote");
  quote.textContent = text;
  if (truncated) quote.append(document.createTextNode("\n… Saved text was truncated."));
  const actions = document.createElement("nav");
  actions.setAttribute("aria-label", "Citation links");
  actions.append(citationLink("Message", pending.reference), citationLink("Session", { sessionId: pending.reference.sessionId }));
  body.append(heading, quote, actions);
  if (!dialog.open) {
    citationDialogRestoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>(".citationQuoteClose")?.focus();
  }
}

async function showCitationFallback(pending: PendingCitation) {
  renderCitationDialog(pending, "Loading saved message…", "Reading saved history…");
  try {
    const query = new URLSearchParams(pending.reference);
    const response = await fetch(`/api/session/reference?${query}`, { headers: api.headers() });
    const data = await response.json().catch(() => ({})) as { entries?: Array<{ text?: string; truncated?: boolean }>; truncated?: boolean; error?: string };
    if (!citationStillCurrent(pending)) return closeCitationDialog();
    const entry = data.entries?.[0];
    renderCitationDialog(pending, response.ok && entry?.text ? "Quoted saved message" : "Referenced message unavailable",
      response.ok && entry?.text ? entry.text : (data.error || "Referenced message is not available in saved history."),
      Boolean(response.ok && (entry?.truncated || data.truncated)));
  } catch {
    if (!citationStillCurrent(pending)) return closeCitationDialog();
    renderCitationDialog(pending, "Referenced message unavailable", "Referenced message could not be loaded.");
  }
}

function revealPendingCitation() {
  const pending = pendingCitation;
  pendingCitation = undefined; // A URL target is navigation intent, not a persistent watcher.
  if (!pending || !citationStillCurrent(pending)) return;
  if (messages.scrollToEntry(pending.reference.entryId)) closeCitationDialog();
  else void showCitationFallback(pending);
}

async function openCitation(reference: SessionCitation) {
  const serial = ++citationSerial;
  pendingCitation = undefined;
  closeCitationDialog();
  const changesSession = reference.sessionId !== state.currentSessionId;
  writeSessionCitationToUrl(reference);
  if (changesSession) {
    const opened = sessions.openSessionById(reference.sessionId, "none");
    const navigation = sessions.navigationGeneration();
    await opened;
    if (navigation !== sessions.navigationGeneration() || serial !== citationSerial || state.currentSessionId !== reference.sessionId) return;
  }
  queueCitation(reference);
  revealPendingCitation();
}

async function submitPromptFromMessageAction(message: string) {
  const promptText = message.trim();
  if (!promptText) throw new Error("Message is empty.");

  const sessionId = state.currentSessionId;
  const runtimeTransition = sessionState.patchRuntime(sessionId, {
    loaded: true,
    isStreaming: true,
    isRetrying: false,
  }, { kind: "start", label: "starting" });
  messages.beginStreamFollow();
  const clientMessageId = crypto.randomUUID?.() || `message-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  composer.trackOptimisticUserMessage(clientMessageId);
  messages.addMessage("user", promptText);

  try {
    const res = await fetch("/api/prompt", {
      method: "POST",
      headers: api.headers(),
      body: JSON.stringify({ sessionId, clientMessageId, message: promptText, mode: state.queueMode, images: [] }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || await res.text());
  } catch (error) {
    composer.discardOptimisticUserMessage(clientMessageId);
    sessionState.replaceRuntime(sessionId, runtimeTransition.previous);
    messages.endStreamFollow();
    throw error;
  }
}

async function navigateMessageActionTarget(context: MessageActionContext, scope: ConversationNavigationScope) {
  if (!scope.owns()) return undefined;
  const runtime = sessionRuntime(state);
  if (runtime.isStreaming || runtime.isRetrying) throw new Error("Wait for the current response to finish first.");
  if (runtime.isCompacting) throw new Error("Wait for compaction to finish first.");

  const request = sessionState.captureSnapshotRequest(scope.sessionId);
  const res = await fetch("/api/session/tree/navigate", {
    method: "POST",
    headers: api.headers(),
    body: JSON.stringify({
      sessionId: scope.sessionId,
      targetId: context.role === "user" && context.parentEntryId ? context.parentEntryId : context.entryId,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || await res.text());
  if (!scope.owns()) return undefined;
  if (data.cancelled) return data;

  if (data.state && !sessionState.applySnapshot(data.state, { request })) {
    if (scope.owns()) messages.addMessage("system", unappliedServerNavigation, "error");
    return undefined;
  }
  if (!scope.owns()) return undefined;
  await refreshMessages();
  if (!scope.owns()) return undefined;
  if (conversationTree?.isOpen()) await conversationTree.refreshTree().catch(() => undefined);
  return scope.owns() ? data : undefined;
}

async function handleMessageAction(context: MessageActionContext) {
  const scope = captureConversationNavigation(state, () => sessions.navigationGeneration());
  try {
    const data = await navigateMessageActionTarget(context, scope);
    if (!scope.owns() || !data || data.cancelled) return;

    if (context.action === "edit") {
      composer.setPromptText(typeof data.editorText === "string" ? data.editorText : context.text);
      messages.addMessage("system", "Loaded an earlier prompt — edit and send to create a new branch.");
      return;
    }

    if (context.action === "rerun") {
      await submitPromptFromMessageAction(typeof data.editorText === "string" ? data.editorText : context.text);
    }
  } catch (error) {
    if (scope.owns()) showSystemError(error);
  }
}

const quoteReplies = createQuoteReplies({
  messagesEl: elements.messagesEl,
  composerEl: elements.formEl,
  getSessionId: () => state.currentSessionId,
  drafts: sessionDrafts,
  api,
  onError: showSystemError,
  onChange: () => composer?.updatePrimaryAction(),
});
const markdownTestOptions = (globalThis as typeof globalThis & {
  __PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__?: { streamingMarkdown?: boolean; streamingBatchMs?: number };
}).__PI_WEB_STREAMING_MARKDOWN_TEST_OPTIONS__;
const markdown = createMarkdownRenderer(
  elements.messagesEl,
  quoteReplies.restoreSubmittedReferences,
  markdownTestOptions,
);
messages = createMessageList({
  terminalFailurePresentationOwner: () => {
    const runtime = sessionRuntime(state);
    return realtime && !runtime.isStreaming && !runtime.isRetrying ? "external" : "transcript";
  },
  messagesEl: elements.messagesEl,
  markdown,
  apiHeaders: api.headers,
  quoteReplies,
  onMessageAction: handleMessageAction,
  getSessionName: (sessionId) => state.sessionsById[sessionId]?.name,
  getSessionId: () => state.currentSessionId,
  citationHref: absoluteSessionCitationHref,
  openCitation,
  openSession: (sessionId) => void sessions.openSessionById(sessionId),
  openPanel: (key, initialEvent) => webPanels.open(key, initialEvent),
});
const tools = createToolCards(elements.messagesEl, messages.scrollToBottom, api.headers, (sessionId) => void sessions.openSessionById(sessionId), messages.reconcileActivity, () => state.currentSessionId);

const webHeaderActions = createWebHeaderActions({
  container: elements.headerActionsEl,
  headers: api.headers,
  getSessionId: () => state.currentSessionId,
  markdown,
  openPanel: (key) => webPanels?.open(key),
});

function showSystemError(error: unknown) {
  messages.addMessage("system", error instanceof Error ? error.message : String(error), "error");
}

function runtimeLabel(runtime = sessionRuntime(state)) {
  return runtime.isCompacting ? "compacting" : runtime.isRetrying ? "retrying" : "active";
}

function renderRuntimeActivity(
  runtime = sessionRuntime(state),
  previous: SessionRuntimeTransition["previous"] | undefined,
  activity: RuntimeActivityUpdate = { kind: "sync" },
) {
  if (!statusBar || activity.kind === "preserve") return;
  if (activity.kind === "start") {
    statusBar.markActivityStart(activity.label || runtimeLabel(runtime), activity.startedAt || runtime.startedAt, activity.lastActivityAt || runtime.lastActivityAt);
    return;
  }
  if (activity.kind === "progress") {
    statusBar.markActivityProgress(activity.label, activity.lastActivityAt || runtime.lastActivityAt);
    return;
  }
  if (activity.kind === "end") {
    statusBar.markActivityEnd();
    return;
  }
  if (!runtime.isRunning) {
    statusBar.markActivityEnd();
    return;
  }
  if (previous?.isRunning) statusBar.markActivityProgress(undefined, runtime.lastActivityAt);
  else statusBar.markActivityStart(runtimeLabel(runtime), runtime.startedAt, runtime.lastActivityAt);
}

function renderActiveSessionRuntime(
  activity: RuntimeActivityUpdate = { kind: "sync" },
  previous?: SessionRuntimeTransition["previous"],
) {
  const view = activeSessionState(state);
  const runtime = sessionRuntime(state);
  composer?.updatePendingQueue(view?.capabilities?.queue === false ? [] : view?.queue?.steering, view?.capabilities?.queue === false ? [] : view?.queue?.followUp);
  composer?.updateQueueToggle();
  composer?.updatePrimaryAction();
  contextMeter?.update({ stats: view?.stats, isCompacting: runtime.isCompacting });
  sessionInfo?.update();
  renderRuntimeActivity(runtime, previous, activity);
  activeWorkerDock?.refresh();
  composerSuggestions?.running(runtime.isRunning || runtime.isRetrying || runtime.isCompacting);
}

function renderActiveSessionMetadata() {
  const view = activeSessionState(state);
  state.currentModelKey = modelKey(view?.model);
  state.currentModelDisplay = view?.model ? modelLabel(view.model) : "";
  state.currentThinkingLevel = view?.thinkingLevel || "off";
  state.currentCwd = view?.cwd || "";
  filesPanel?.sessionChanged();

  const contributions = view?.capabilities?.extensions === false
    ? []
    : Array.isArray(view?.webContributions) ? view.webContributions as Array<Record<string, any>> : [];
  composerSuggestions?.show(state.currentSessionId, state.mainView.kind === "conversation");
  const inSlot = (slot: string) => contributions.filter((entry) => entry?.version === 1 && entry.slot === slot);
  composerSuggestions?.contributions(inSlot("composer-suggestion").filter(entry => entry.kind === "rendered" && typeof entry.key === "string") as { key: string }[]);
  renderWebFooters(elements.extensionFooterEl, inSlot("footer").map(({ key, view: footer }) => ({ key, footer })));
  webHeaderActions.render(inSlot("header-action"));
  setArtifactPreviewActions(inSlot("artifact-action").map((entry) => ({ ...entry, ...entry.match })));
  setArtifactPreviews(inSlot("artifact-preview"));
  gitPanel?.setExtensionTabs(inSlot("git-tab"));
  webPanels?.setPanels(inSlot("panel"), state.currentSessionId);
  contributedCaptures = inSlot("composer-input").filter((entry): entry is ComposerCaptureDescriptor =>
    entry.kind === "capture" && entry.capture?.media === "audio" && typeof entry.capture.registrationId === "string" && typeof entry.key === "string",
  );
  contributedPanels = inSlot("panel").filter((entry) => typeof entry.key === "string") as Array<{ key: string; shortcuts?: unknown }>;
  actionLauncher?.setExtensionActions(inSlot("fab"));
  systemInfo?.setExtensionContributions(inSlot("system-info"), state.currentSessionId);
  resolveExtensionShortcuts();
  statusBar?.setStatusTitle(view?.name?.trim() || view?.title?.trim() || "New session");
  elements.statusPathEl.textContent = state.currentCwd;
  elements.conversationTreeButton.hidden = view?.capabilities?.tree === false;
  sessionInfo?.update();
  modelSettings?.updateSummary();
  sessions?.renderSessionBar();
  sessions?.renderCurrentSessionBucketButton();
}

function renderActiveSession(
  activity: RuntimeActivityUpdate = { kind: "sync" },
  previous?: SessionRuntimeTransition["previous"],
) {
  renderActiveSessionMetadata();
  renderActiveSessionRuntime(activity, previous);
}

function restoreComposerSession(sessionId: string) {
  if (!composer) return;
  if (sessionId === state.currentSessionId) {
    composer.switchSession(sessionId);
    return;
  }
  // Restoring another session's draft is not an interactive expand/collapse.
  // Commit its geometry without animating the surrounding transcript for 480ms.
  elements.formEl.classList.add("restoringSessionDraft");
  try {
    composer.switchSession(sessionId);
  } finally {
    // Resolve the restored layout while transitions are disabled, before lifting
    // the override. Normal focus/input changes keep their existing animation.
    void elements.formEl.offsetHeight;
    elements.formEl.classList.remove("restoringSessionDraft");
  }
}

function presentMainView(view: MainView, sessionId = "") {
  workspaceTrust?.activate(sessionId);
  restoreComposerSession(sessionId);
  sessionDrafts.flush();
  selectSession(state, sessionId);
  state.mainView = view;
  document.body.dataset.mainView = view.kind;
  for (const id of ["messages", "emptyCwdChooser", "pendingMessages", "waitingSessions", "composerSuggestions", "promptForm", "statusTitle", "statusPath", "copySessionLinkButton", "headerActions"]) {
    const node = document.getElementById(id);
    if (node) node.inert = view.kind === "overview";
  }
  renderActiveSession();
}

function activateSession(sessionId: string) {
  presentMainView({ kind: "conversation" }, sessionId);
}

function runtimePresentationChanged(
  previous: SessionRuntimeTransition["previous"],
  next: SessionRuntimeTransition["next"],
) {
  return previous.loaded !== next.loaded
    || previous.isRunning !== next.isRunning
    || previous.isStreaming !== next.isStreaming
    || previous.isRetrying !== next.isRetrying
    || previous.isCompacting !== next.isCompacting
    || previous.pendingMessageCount !== next.pendingMessageCount;
}

function applySessionSnapshot(value: unknown, options: ApplySessionSnapshotOptions = {}) {
  const data = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const requestedId = typeof data?.sessionId === "string" && data.sessionId.trim() ? data.sessionId : snapshotRequestOwner(options.request) || state.currentSessionId;
  const previous = requestedId ? sessionRuntime(state, requestedId) : undefined;
  const view = reduceSessionSnapshot(state, value, state.currentSessionId, options.request);
  if (!view) return undefined;

  const activatesSession = state.mainView.kind === "conversation" && Boolean(options.activate || !state.currentSessionId);
  if (activatesSession) {
    workspaceTrust?.activate(view.id);
    restoreComposerSession(view.id);
    selectSession(state, view.id);
  }
  if (data && "sessionUiState" in data) sessions?.applySessionUiState(data.sessionUiState);

  const includesRuntime = Boolean(data && ["runtime", "isStreaming", "isRetrying", "isCompacting"].some((key) => key in data));
  if (includesRuntime && previous && view.runtime && runtimePresentationChanged(previous, view.runtime)) {
    sessions?.updateSessionRuntime(view.id, view.runtime);
  }
  if (view.id !== state.currentSessionId) return view;

  const includesRuntimeView = Boolean(data && ["runtime", "isStreaming", "isRetrying", "isCompacting", "stats", "queue"].some((key) => key in data));
  const includesMetadataView = Boolean(data && [
    "cwd", "model", "thinkingLevel", "sessionName", "sessionTitle",
    "webContributions",
  ].some((key) => key in data));
  if (activatesSession || includesMetadataView) renderActiveSessionMetadata();
  if (activatesSession || includesRuntimeView) {
    renderActiveSessionRuntime(options.activity || (includesRuntime ? { kind: "sync" } : { kind: "preserve" }), previous);
  }
  return view;
}

function emptyRuntimeTransition(sessionId: string): SessionRuntimeTransition {
  const previous = sessionRuntime(state, sessionId);
  return { sessionId, previous, next: previous, isActive: false };
}

function applyRuntimeTransition(transition: SessionRuntimeTransition, activity: RuntimeActivityUpdate = { kind: "sync" }) {
  if (!transition.sessionId) return transition;
  if (runtimePresentationChanged(transition.previous, transition.next)) {
    sessions?.updateSessionRuntime(transition.sessionId, transition.next);
  }
  if (transition.isActive) renderActiveSessionRuntime(activity, transition.previous);
  return transition;
}

const sessionState: SessionStateController = {
  activate: activateSession,
  captureSnapshotRequest: (sessionId) => captureSessionSnapshotRequest(state, sessionId),
  applySnapshot: applySessionSnapshot,
  mergeSessionInfo: (session, request) => mergeSessionInfo(state, session, request),
  patchRuntime: (sessionId, patch, activity = { kind: "sync" }) => {
    const id = sessionId || state.currentSessionId;
    return id ? applyRuntimeTransition(patchSessionRuntime(state, id, patch), activity) : emptyRuntimeTransition("");
  },
  replaceRuntime: (sessionId, runtime, activity = { kind: "sync" }) => {
    const id = sessionId || state.currentSessionId;
    return id ? applyRuntimeTransition(replaceSessionRuntime(state, id, runtime), activity) : emptyRuntimeTransition("");
  },
  updateStats: (sessionId, stats) => {
    const id = sessionId || state.currentSessionId;
    if (!id) return;
    setSessionStats(state, id, stats);
    if (id === state.currentSessionId) contextMeter?.update({ stats: activeSessionStats(state), isCompacting: sessionRuntime(state).isCompacting });
  },
  remove: (sessionId) => removeSessionState(state, sessionId),
};

async function refreshMessages({ afterObservedRun = false }: { afterObservedRun?: boolean } = {}) {
  if (state.mainView.kind === "overview") return;
  const runtime = sessionRuntime(state);
  // Capture a REAL consumer. Before realtime exists, keep the raw fallback;
  // an optional-chain/no-op observer must not claim presentation ownership.
  const recovery = realtime;
  await messages.refreshMessages({
    sessionId: state.currentSessionId,
    headers: api.headers,
    addToolHistoryCard: tools.addToolHistoryCard,
    addPendingToolCard: tools.startTool,
    addRuntimeErrorCard: tools.addRuntimeErrorCard,
    clearActiveToolCards: tools.clearActiveToolCards,
    isStreaming: runtime.isStreaming || runtime.isRetrying,
    updateEmptyCwdChooser: () => sessions.finishTranscriptLoading(),
    onTranscriptLoaded: (id, transcript) => composerSuggestions?.transcript(id, transcript, afterObservedRun),
    onTranscriptRuntimeState: recovery ? (transcriptState) => recovery.applyTranscriptRuntimeState(transcriptState) : undefined,
  });
  revealPendingCitation();
}

function refreshSettlementDependencies(sessionId: string) {
  if (!sessionId) return;
  void settlementDependencies.hydrate(sessionId, async () => {
    const statusResponse = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/status`, { headers: api.headers() });
    if (!statusResponse.ok) return [];
    const status = await statusResponse.json();
    return Array.isArray(status.trackedWorkers)
      ? status.trackedWorkers.map((worker: { id?: unknown }) => worker?.id)
      : [];
  }).then((applied) => {
    if (applied) activeWorkerDock?.refresh();
  }).catch(() => { /* live dependency reports will reconcile this best-effort snapshot */ });
}

async function hydrateConversation(ownsNavigation: () => boolean) {
  const sessionId = state.currentSessionId;
  const ownsConversation = () => Boolean(sessionId) && ownsNavigation()
    && state.mainView.kind === "conversation" && state.currentSessionId === sessionId;
  if (!ownsConversation()) return;
  const [settingsResult, modelsResult, messagesResult, workspaceTrustResult] = await Promise.allSettled([
    settings.refreshSettings(), modelSettings.refreshModels(), refreshMessages(), workspaceTrust.refresh(sessionId),
  ]);
  if (!ownsConversation()) return;
  return { ownsConversation, settingsResult, modelsResult, messagesResult, workspaceTrustResult };
}

function completeConversationHydration(hydration: NonNullable<Awaited<ReturnType<typeof hydrateConversation>>>) {
  if (!hydration.ownsConversation()) return false;
  for (const result of [hydration.settingsResult, hydration.modelsResult, hydration.messagesResult, hydration.workspaceTrustResult]) {
    if (result.status === "rejected") messages.addMessage("system", result.reason instanceof Error ? result.reason.message : String(result.reason), "error");
  }
  state.initialSyncComplete = hydration.messagesResult.status === "fulfilled";
  composer.updatePrimaryAction();
  return true;
}

async function refreshState() {
  const navigation = sessions.navigationGeneration();
  const ownsNavigation = () => navigation === sessions.navigationGeneration();
  if (state.mainView.kind === "overview") {
    // Neutral overview bootstrap: no default session, transcript, models or trust activation.
    const response = await fetch("/api/settings", { headers: api.headers() });
    if (await redirectUnauthorized(response)) return;
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    if (!ownsNavigation()) return;
    settings.applySettings(data.settings);
    if (Array.isArray(data.webSettingsSchemas)) settings.applyWebSettingsSchemas(data.webSettingsSchemas);
    await sessions.startUiStateAfterAuth();
    if (!ownsNavigation()) return;
    await sessions.refreshSessions();
    return;
  }
  const requestedSessionId = state.currentSessionId;
  try {
    const query = requestedSessionId ? `?sessionId=${encodeURIComponent(requestedSessionId)}` : "";
    const request = sessionState.captureSnapshotRequest(requestedSessionId);
    const res = await fetch(`/api/state${query}`, { headers: api.headers() });
    if (await redirectUnauthorized(res)) return;
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    const preferencesWarning = sessionUiUnavailableWarning(data);
    if (preferencesWarning) handleSessionUiStateWarning(preferencesWarning);
    if (!ownsNavigation() || state.mainView.kind !== "conversation" || (requestedSessionId && requestedSessionId !== state.currentSessionId)) return;
    const view = sessionState.applySnapshot(data, { activate: true, request });
    if (!view) return;
    // The first authorized /api/state is the auth gate for UI-state bootstrap.
    // Do not turn a pre-login 401 into a permanent preferences-store failure.
    const uiStateReady = sessions.startUiStateAfterAuth();
    syncActiveSessionIdHistoryState(state.currentSessionId);
    const dependencySessionId = requestedSessionId || (typeof data.sessionId === "string" ? data.sessionId : "");
    refreshSettlementDependencies(dependencySessionId);
    const hydration = await hydrateConversation(ownsNavigation);
    if (!hydration || !completeConversationHydration(hydration)) return;
    const { messagesResult } = hydration;
    // A slow or unavailable preferences store must not delay chat setup.
    void uiStateReady.then((ready) => {
      if (!ready) showPreferencesWarning("Preference storage could not be loaded.");
      const responseId = typeof data.sessionId === "string" ? data.sessionId : "";
      if (ownsNavigation() && ready && messagesResult.status === "fulfilled" && responseId && state.mainView.kind === "conversation" && state.currentSessionId === responseId) return sessions.markSessionRead(responseId);
    }).catch((error) => {
      messages.addMessage("system", error instanceof Error ? error.message : String(error), "error");
    });
  } catch (error) {
    if (ownsNavigation()) throw error;
  }
}

async function redirectUnauthorized(response: Response) {
  if (response.status !== 401) return false;
  try {
    const challenge = await fetch("/api/auth/challenge");
    if (challenge.ok) {
      const value = await challenge.json() as { mode?: string; url?: string };
      if (value.mode === "redirect" && value.url) { location.assign(value.url); return true; }
    }
  } catch { /* fall through to the canonical login route */ }
  location.assign("/api/auth/login");
  return true;
}

function initStaticIcons() {
  setIcon(elements.sessionButton, "menu");
  setIcon(elements.copySessionLinkButton, "copy");
  setIcon(elements.newSessionHeaderButton, "square-pen");
  setIcon(elements.conversationTreeButton, "git-fork");
  setIcon(elements.filesButton, "folder-tree");
  setIcon(elements.attachButton, "paperclip");
  setIcon(elements.primaryButton, "send-horizontal");
  setIcon(elements.expandButton, "maximize-2");
  setIcon(elements.gitButton, "git-branch");
  setIcon(elements.currentSessionBucketButton, "flag");
  setIcon(elements.settingsButton, "settings");
  setIcon(elements.stopButton, "square");
}

modelSettings = createModelSettings({
  state,
  elements,
  api,
  sessionState,
  addMessage: messages.addMessage,
});

statusBar = createStatusBar({
  state,
  elements,
  api,
  sessionState,
  addMessage: messages.addMessage,
  refreshSessions: () => sessions.refreshSessions(),
  refreshState,
  copySessionLink: () => messages.copyCitation({ sessionId: state.currentSessionId }).then(() => true, () => false),
});

settings = createSettings({
  state,
  elements,
  api,
  rightPanels,
  addMessage: messages.addMessage,
  saveBucketPreference: (patch, order) => sessions.saveBucketPreference(patch, order),
  canEditBucketPreference: () => sessions.canEditUiState(),
  onSystemInfoVisibilityChange: active => systemInfo?.setActive(active),
  onAppearanceChange: () => {
    activeWorkerDock?.refresh();
    messages.reconcileActivity();
    if (state.initialSyncComplete) void refreshMessages().catch(showSystemError);
  },
});
workspaceTrust = createWorkspaceTrust({
  api,
});

const systemInfoInline = document.querySelector<HTMLElement>("#systemInfoInline");
if (!systemInfoInline) throw new Error("Missing inline system information container");
systemInfo = createSystemInfo({
  api,
  trigger: elements.sessionDrawerInfoButton,
  focusOnClose: elements.sessionDrawerInfoButton,
  apiHeaders: api.headers,
  getSessionId: () => state.currentSessionId,
  onError: (message) => messages.addMessage("system", message, "error"),
  inlineContainer: systemInfoInline,
});

contextMeter = createContextMeter({ elements });

sessions = createSessions({
  state,
  elements,
  api,
  rightPanels,
  sessionState,
  updateThinkingOptions: (levels) => modelSettings.updateThinkingOptions(levels),
  refreshModels: () => modelSettings.refreshModels(),
  refreshMessages,
  refreshState,
  hydrateConversation: async (ownsNavigation) => {
    const hydration = await hydrateConversation(ownsNavigation);
    if (!hydration) return false;
    // Ordinary opens retain their required models/messages failure semantics:
    // reject before touching readiness, so a valid rollback stays usable.
    for (const result of [hydration.modelsResult, hydration.messagesResult]) {
      if (result.status === "rejected") throw result.reason;
    }
    return completeConversationHydration(hydration);
  },
  onUiStateUnavailable: handleSessionUiStateWarning,
  onDerivedSessionStateChanged: () => {
    workspaceTrust.settle(state.currentSessionId);
    // Rehydrate inactive pinned parents too. Realtime dependency declarations
    // are not replayed after a browser reconnect, while pinned indicators must
    // remain correct without opening each parent first.
    for (const sessionId of new Set([state.currentSessionId, ...state.pinnedSessions.map((item) => item.id)])) {
      refreshSettlementDependencies(sessionId);
    }
    activeWorkerDock?.refresh();
  },
  presentOverview: (returnSessionId) => {
    citationSerial++;
    queueCitation(undefined);
    presentMainView({ kind: "overview", returnSessionId });
  },
  checkpointTranscript: () => {
    const transcript = messages.checkpoint();
    const toolState = tools.checkpoint();
    return { restore() { transcript.restore(); toolState.restore(); } };
  },
  clearMessages: () => {
    for (const media of elements.messagesEl.querySelectorAll<HTMLMediaElement>("audio,video")) media.pause();
    tools.clearActiveToolCards();
    messages.clear(); // Removing frames releases their browsing contexts; drafts live in the composer store.
  },
  addMessage: messages.addMessage,
  hasSessionDraft: (sessionId) => composer?.hasSessionDraft(sessionId) ?? false,
});

activeWorkerDock = createActiveWorkerDock({
  container: elements.waitingSessionsEl,
  getWorkers: () => sessions.activeWorkersFor(state.currentSessionId),
  openSession: (sessionId) => void sessions.openSessionById(sessionId),
});
activeWorkerDock.refresh();

sessionInfo = createSessionInfo({
  state,
  rightPanels,
  apiHeaders: api.headers,
  refreshSessions: () => sessions.refreshSessions(),
  openGit: () => elements.gitButton.click(),
});

composer = createComposer({
  state,
  elements,
  api,
  addMessage: messages.addMessage,
  addToolHistoryCard: tools.addToolHistoryCard,
  sessionState,
  updateThinkingOptions: (levels) => modelSettings.updateThinkingOptions(levels),
  refreshModels: () => modelSettings.refreshModels(),
  refreshMessages,
  refreshState,
  startNewSession: () => sessions.startNewSession(),
  onSessionUiStateWarning: handleSessionUiStateWarning,
  beginTranscriptLoading: () => sessions.beginTranscriptLoading(),
  beginStreamFollow: messages.beginStreamFollow,
  endStreamFollow: messages.endStreamFollow,
  quoteReplies,
  drafts: sessionDrafts,
});

composerSuggestions = createComposerSuggestions({
  form: elements.formEl, prompt: elements.promptEl, transcript: elements.messagesEl,
  headers: api.headers,
});

conversationTree = createConversationTree({
  state,
  elements,
  api,
  rightPanels,
  composer,
  sessionState,
  navigationGeneration: () => sessions.navigationGeneration(),
  refreshMessages,
  addMessage: messages.addMessage,
});

realtime = createRealtime({
  state,
  elements,
  api,
  composer,
  messages,
  models: modelSettings,
  sessions,
  status: statusBar,
  tools,
  settings,
  conversationTree,
  sessionState,
  refreshMessages,
  refreshState,
  applySettlementDependencies: settlementDependencies.applyReport,
  onSettlementDependenciesChanged: () => activeWorkerDock?.refresh(),
  updateWebContribution: (key) => {
    composerSuggestions?.update(key);
    webPanels?.update(key);
    gitPanel?.updateExtensionTab(key);
  },
  addMessage: messages.addMessage,
});

initStaticIcons();
actionLauncher = initActionLauncher(elements, {
  onSessionDetails: () => sessionInfo.open(),
  onExtensionAction: (opensPanelKey) => webPanels.open(opensPanelKey),
  onComposerBlurred: () => composer.syncCompactState(),
  onSearchActions: () => commandPalette.open(),
});
statusBar.init();
sessions.init();
sessionInfo.init();
contextMeter.init();
composer.init();
conversationTree.init();
modelSettings.init();
settings.init();
systemInfo.init();
const hasBlockingShortcutOverlay = () => Boolean(document.fullscreenElement
  || document.querySelector('dialog[open], [aria-modal="true"]:not([hidden]), .folderPickerBackdrop'));
const canCyclePinnedSessions = () => sessions.focusedLaneSessionCount() > 1
  && !elements.formEl.classList.contains("expanded");
const inConversation = () => state.mainView.kind === "conversation";
const isResponding = () => {
  const runtime = sessionRuntime(state);
  return runtime.isStreaming || runtime.isRetrying;
};
/** Where the user is, for actions that must not be taken from an unrelated field. */
const focusTarget = (event?: KeyboardEvent) => event?.target ?? document.activeElement;
const inCommentEditor = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest(".quoteFootnote"));
/** True unless the user is typing somewhere other than the composer or a comment. */
const focusAllowsComposerAction = (event?: KeyboardEvent) => {
  const target = focusTarget(event);
  return !isEditableTarget(target) || target === elements.promptEl || inCommentEditor(target);
};
const captureIdle = () => !activeCapturePhase();
const canDictateSelection = () => captureIdle() && quoteReplies.canDictate() && quoteReplies.hasReplyableSelection();
const canDictateFocusedComment = () => captureIdle() && quoteReplies.canDictateFocusedComment();
const canDictateIntoComposer = (event?: KeyboardEvent) => captureIdle() && inConversation() && composer.canDictate()
  && !canDictateSelection() && !canDictateFocusedComment()
  && (!isEditableTarget(focusTarget(event)) || focusTarget(event) === elements.promptEl);
const thinkingLevels = () => Array.from(elements.thinkingSelectEl.options).filter((option) => !option.disabled);
function cycleThinkingLevel() {
  const levels = thinkingLevels();
  const index = levels.findIndex((option) => option.value === elements.thinkingSelectEl.value);
  elements.thinkingSelectEl.value = levels[(index + 1) % levels.length].value;
  elements.thinkingSelectEl.dispatchEvent(new Event("change", { bubbles: true }));
}
function startSlashCommand() {
  revealComposer();
  // Never overwrite a draft; with one, this only moves focus to it.
  if (elements.promptEl.value) elements.promptEl.focus();
  else composer.setPromptText("/");
}
/** Where the drawer or a panel covers the conversation, clear it so the composer is in view. */
function revealComposer() {
  if (!elements.sessionDrawer.hidden && window.matchMedia(sessionDrawerAutoCloseQuery).matches) sessions.setSessionDrawerOpen(false);
  const panelsCoverConversation = () => window.matchMedia(panelOverlayModeQuery).matches;
  for (let remaining = 2; remaining > 0 && panelsCoverConversation() && rightPanels.activeId(); remaining -= 1) rightPanels.closeActive();
}
const singleKeys = createSingleKeyPreference();
let shortcutHelp: ShortcutHelpController;
let commandPalette: CommandPaletteController;
const groups = { composer: "Composer", comments: "Comments", sessions: "Sessions", panels: "Panels", app: "App" };
const paletteKey = { key: "k", mod: true } as const;
const keyboardShortcuts: Shortcut[] = [
  // Composer
  {
    id: "composer.focus",
    key: ".",
    description: "Focus composer",
    group: groups.composer,
    when: () => inConversation() && document.activeElement !== elements.promptEl && !quoteReplies.hasReplyableSelection(),
    run: () => { revealComposer(); elements.promptEl.focus(); },
  },
  {
    id: "composer.slashCommand",
    key: "/",
    description: "Start a slash command",
    group: groups.composer,
    when: () => inConversation(),
    run: startSlashCommand,
  },
  {
    id: "composer.submit",
    key: "Enter",
    description: "Send prompt",
    group: groups.composer,
    mod: true,
    allowInEditable: true,
    when: ({ event }) => inConversation() && focusAllowsComposerAction(event) && composer.canSubmit(),
    run: () => elements.formEl.requestSubmit(),
  },
  {
    id: "capture.cancel",
    key: "Escape",
    description: "Cancel recording",
    group: groups.composer,
    scopes: ["composer", "global"],
    allowInEditable: true,
    palette: false,
    // Recording is an extension's feature; without one there is nothing to cancel.
    listed: () => captureDescriptors.length > 0,
    when: () => Boolean(activeCapturePhase()),
    run: () => cancelActiveCapture(),
  },
  {
    id: "session.stopFromPrompt",
    key: "Escape",
    description: "Stop response",
    group: groups.composer,
    note: "in composer",
    scope: "composer",
    allowInEditable: true,
    palette: false,
    when: () => elements.slashCommandsEl.hidden && isResponding(),
    run: () => composer.stopStreaming(),
  },
  {
    id: "session.stop",
    key: ".",
    description: "Stop response",
    group: groups.composer,
    mod: true,
    allowInEditable: true,
    when: () => Boolean(state.currentSessionId) && isResponding(),
    run: () => composer.stopStreaming(),
  },
  {
    id: "composer.attach",
    key: "u",
    description: "Attach files",
    group: groups.composer,
    mod: true,
    allowInEditable: true,
    when: ({ event }) => inConversation() && focusAllowsComposerAction(event),
    run: () => elements.imageInput.click(),
  },
  {
    id: "composer.toggleExpanded",
    key: "e",
    description: "Expand or collapse editor",
    group: groups.composer,
    mod: true,
    shift: true,
    allowInEditable: true,
    when: ({ event }) => inConversation() && focusAllowsComposerAction(event),
    run: () => elements.expandButton.click(),
  },
  {
    id: "model.choose",
    key: "m",
    description: "Choose model",
    group: groups.composer,
    mod: true,
    shift: true,
    allowInEditable: true,
    when: () => inConversation() && !elements.modelSettingsButton.disabled,
    run: (event) => {
      elements.modelSettingsButton.click();
      // The popover may open inside a view transition; put the caret in its search once it shows.
      let attempts = 0;
      const focusSearch = () => {
        const search = elements.modelSettingsPopover.hidden ? undefined : elements.modelSettingsPopover.querySelector<HTMLInputElement>('input[type="search"]');
        // A key press proves a hardware keyboard, even on a touch screen.
        if (search && event) search.focus();
        else if (search) focusIfKeyboardFriendly(search);
        else if (++attempts < 20) requestAnimationFrame(focusSearch);
      };
      requestAnimationFrame(focusSearch);
    },
  },
  {
    id: "model.cycleThinking",
    key: "l",
    description: "Cycle reasoning level",
    group: groups.composer,
    mod: true,
    shift: true,
    allowInEditable: true,
    when: () => inConversation() && !elements.thinkingSelectEl.disabled && thinkingLevels().length > 1,
    run: cycleThinkingLevel,
  },
  {
    id: "composer.toggleQueueMode",
    description: "Switch queue mode (steer or follow up)",
    group: groups.composer,
    when: () => inConversation() && !elements.queueToggle.hidden,
    run: () => elements.queueToggle.click(),
  },

  // Comments on selected assistant text
  {
    id: "quote.reply",
    key: ".",
    description: "Comment on selection",
    group: groups.comments,
    when: () => quoteReplies.hasReplyableSelection(),
    run: () => quoteReplies.replyToSelection(),
  },

  // Sessions
  {
    id: "sessions.new",
    key: "o",
    description: "New session",
    group: groups.sessions,
    mod: true,
    shift: true,
    allowInEditable: true,
    run: () => sessions.startNewSession(),
  },
  {
    id: "sessions.changeFolder",
    key: "d",
    description: "Change folder of a new session",
    group: groups.sessions,
    mod: true,
    allowInEditable: true,
    when: () => !elements.emptyCwdChooserEl.hidden,
    run: (event) => sessions.changeNewSessionFolder(Boolean(event)),
  },
  {
    id: "sessions.toggleDrawer",
    key: "b",
    description: "Toggle sessions drawer",
    group: groups.sessions,
    mod: true,
    allowInEditable: true,
    run: () => sessions.setSessionDrawerOpen(elements.sessionDrawer.hidden),
  },
  {
    id: "sessions.overview",
    key: "o",
    description: "Session overview",
    group: groups.sessions,
    when: () => inConversation(),
    run: () => sessions.openOverview(),
  },
  {
    id: "sessions.previousPinned",
    key: "ArrowLeft",
    description: "Previous session in lane",
    group: groups.sessions,
    mod: true,
    shift: true,
    when: canCyclePinnedSessions,
    run: () => sessions.openAdjacentPinnedSession(-1),
  },
  {
    id: "sessions.previousPinned.bracket",
    key: "[",
    description: "Previous session in lane",
    group: groups.sessions,
    when: canCyclePinnedSessions,
    run: () => sessions.openAdjacentPinnedSession(-1),
  },
  {
    id: "sessions.nextPinned",
    key: "ArrowRight",
    description: "Next session in lane",
    group: groups.sessions,
    mod: true,
    shift: true,
    when: canCyclePinnedSessions,
    run: () => sessions.openAdjacentPinnedSession(1),
  },
  {
    id: "sessions.nextPinned.bracket",
    key: "]",
    description: "Next session in lane",
    group: groups.sessions,
    when: canCyclePinnedSessions,
    run: () => sessions.openAdjacentPinnedSession(1),
  },
  ...Array.from({ length: 9 }, (_, index): Shortcut => ({
    id: `sessions.openLaneSession.${index + 1}`,
    key: String(index + 1),
    when: () => sessions.focusedLaneSessionCount() > index,
    run: () => sessions.openLaneSessionAt(index),
  })),
  {
    id: "sessions.toggleCurrentPin",
    key: "p",
    description: "Pin or unpin session",
    group: groups.sessions,
    mod: true,
    shift: true,
    allowInEditable: true,
    when: () => Boolean(state.currentSessionId),
    run: () => sessions.toggleCurrentSessionPin(),
  },
  {
    id: "sessions.parkCurrent",
    key: "k",
    description: "Park session",
    group: groups.sessions,
    mod: true,
    shift: true,
    allowInEditable: true,
    when: () => Boolean(state.currentSessionId),
    run: () => sessions.moveCurrentSessionToLane("parked"),
  },
  {
    id: "sessions.bookmarkCurrent",
    key: "b",
    description: "Bookmark session",
    group: groups.sessions,
    mod: true,
    shift: true,
    allowInEditable: true,
    when: () => Boolean(state.currentSessionId),
    run: () => sessions.moveCurrentSessionToLane("bookmarks"),
  },
  {
    id: "session.rename",
    key: "F2",
    description: "Rename session",
    group: groups.sessions,
    allowInEditable: true,
    when: ({ event }) => inConversation() && Boolean(state.currentSessionId) && focusAllowsComposerAction(event),
    run: () => elements.statusTitleEl.click(),
  },
  {
    id: "session.copyLink",
    description: "Copy session link",
    group: groups.sessions,
    when: () => inConversation() && !elements.copySessionLinkButton.hidden && !elements.copySessionLinkButton.disabled,
    run: () => elements.copySessionLinkButton.click(),
  },

  // Panels
  {
    id: "panels.git",
    key: "g",
    description: "Git",
    group: groups.panels,
    when: () => inConversation(),
    run: () => elements.gitButton.click(),
  },
  {
    id: "panels.files",
    key: "f",
    description: "Files",
    group: groups.panels,
    when: () => inConversation(),
    run: () => elements.filesButton.click(),
  },
  {
    id: "panels.conversationTree",
    key: "t",
    description: "Conversation tree",
    group: groups.panels,
    when: () => inConversation(),
    run: () => elements.conversationTreeButton.click(),
  },
  {
    id: "panels.sessionDetails",
    key: "i",
    description: "Session details",
    group: groups.panels,
    when: () => inConversation(),
    run: () => sessionInfo.isOpen() ? rightPanels.closeActive() : sessionInfo.open(),
  },

  // App
  {
    id: "app.commandPalette",
    ...paletteKey,
    description: "Search actions and sessions",
    group: groups.app,
    allowInEditable: true,
    allowInOverlay: true,
    palette: false,
    when: () => commandPalette.isOpen() || shortcutHelp.isOpen() || !hasBlockingShortcutOverlay(),
    run: (event) => { shortcutHelp.close(); commandPalette.toggle(Boolean(event)); },
  },
  {
    id: "app.showKeyboardShortcuts",
    key: "/",
    description: "Keyboard shortcuts",
    group: groups.app,
    mod: true,
    allowInEditable: true,
    allowInOverlay: true,
    run: (event) => { commandPalette.close(); shortcutHelp.toggle(Boolean(event)); },
  },
  {
    id: "app.showKeyboardShortcuts.question",
    key: "?",
    shift: "any",
    description: "Keyboard shortcuts",
    group: groups.app,
    run: (event) => shortcutHelp.toggle(Boolean(event)),
  },
  {
    id: "app.preferences",
    description: "Preferences",
    group: groups.app,
    run: () => { document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "preferences" } })); },
  },
  {
    id: "app.system",
    description: "System status",
    group: groups.app,
    run: () => { document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system" } })); },
  },
];
const shortcutReferences: ShortcutReference[] = [
  { description: "Save open comment", group: groups.comments, keys: ["Enter"] },
  { description: "Go to session 1–9 in lane", group: groups.sessions, keys: ["1", "…", "9"] },
  { description: "Close panel or dialog", group: groups.app, keys: ["Esc"] },
];
const shortcutEnvironment: ShortcutEnvironment = {
  getScopes: () => {
    const scopes: string[] = [];
    if (!elements.settingsPanel.hidden) scopes.push("settings");
    if (!elements.modelSettingsPopover.hidden) scopes.push("modelSettings");
    if (conversationTree.isOpen()) scopes.push("conversationTree");
    if (document.activeElement === elements.promptEl) scopes.push("composer");
    if (!elements.sessionDrawer.hidden) scopes.push("sessions");
    if (!elements.gitPanel.hidden) scopes.push("git");
    if (!elements.filesPanel.hidden) scopes.push("files");
    return scopes;
  },
  isOverlayOpen: hasBlockingShortcutOverlay,
  // Letters typed at an open menu or settings page belong to that surface.
  singleKeysEnabled: () => singleKeys.enabled() && elements.settingsPanel.hidden
    && elements.modelSettingsPopover.hidden && elements.contextMeterPopoverEl.hidden,
  onError: showSystemError,
};
for (const shortcut of keyboardShortcuts) if (shortcut.key) coreShortcutIds.add(contributionShortcutId(shortcut));
const shortcutById = (id: string) => keyboardShortcuts.find((shortcut) => shortcut.id === id);

/**
 * Shortcuts for the active session's extension contributions. The extension
 * chooses the keys; what a key does is fixed by the kind of contribution.
 * A contribution with no declared key is still listed in the action search.
 */
function extensionShortcuts(): Shortcut[] {
  if (extensionShortcutCache) return extensionShortcutCache;
  // A single key cannot act while a field has focus; a chord can.
  const binding = (shortcut?: ContributionShortcut) => shortcut ? { ...shortcut, allowInEditable: Boolean(shortcut.mod) } : {};
  const orKeyless = (shortcuts: ContributionShortcut[]) => shortcuts.length ? shortcuts : [undefined];
  const finish: Shortcut[] = [];
  const actions: Shortcut[] = [];
  for (const capture of captureDescriptors) {
    const shortcuts = capture.shortcuts || [];
    // The words after the name tell the three actions apart, so a long name gives way to them.
    const fullName = (capture.label || capture.title).trim();
    const name = fullName.length > 24 ? `${fullName.slice(0, 23).trimEnd()}…` : fullName;
    // A recording in progress owns these keys before they can start another.
    shortcuts.forEach((shortcut, index) => finish.push({
      id: `capture.finish:${capture.key}:${index}`,
      ...binding(shortcut),
      when: () => activeCapturePhase() === "recording",
      run: () => finishActiveCapture(),
    }));
    orKeyless(shortcuts).forEach((shortcut, index) => actions.push({
      id: `capture.composer:${capture.key}:${index}`,
      ...binding(shortcut),
      description: `${name} (again to finish)`,
      group: groups.composer,
      when: ({ event }) => canDictateIntoComposer(event),
      run: () => { revealComposer(); composer.startDictation(capture.key); },
    }, {
      id: `capture.selection:${capture.key}:${index}`,
      ...binding(shortcut),
      description: `${name} on selection`,
      group: groups.comments,
      when: canDictateSelection,
      run: () => quoteReplies.dictateSelection(capture.key),
    }));
    // Only a chord can be pressed from inside the comment editor.
    orKeyless(shortcuts.filter((shortcut) => shortcut.mod)).forEach((shortcut, index) => actions.push({
      id: `capture.comment:${capture.key}:${index}`,
      ...binding(shortcut),
      description: `${name} into open comment`,
      group: groups.comments,
      when: () => !canDictateSelection() && canDictateFocusedComment(),
      run: () => quoteReplies.dictateFocusedComment(capture.key),
    }));
  }
  for (const panel of webPanels.entries()) {
    orKeyless(panelShortcuts.get(panel.key) || []).forEach((shortcut, index) => actions.push({
      id: `panel:${panel.key}:${index}`,
      ...binding(shortcut),
      description: panel.label,
      group: groups.panels,
      when: () => inConversation(),
      run: () => webPanels.toggle(panel.key),
    }));
  }
  extensionShortcutCache = [...finish, ...actions];
  return extensionShortcutCache;
}
/** Core's shortcuts first, so a core key can never be taken over. */
const allShortcuts = () => [...keyboardShortcuts, ...extensionShortcuts()];

/** One palette entry per described action, listing every key that runs it. */
function paletteActions(): PaletteItem[] {
  const items = new Map<string, PaletteItem & { candidates: Shortcut[] }>();
  for (const shortcut of allShortcuts()) {
    if (!shortcut.description || shortcut.palette === false || shortcut.listed?.() === false) continue;
    const group = shortcut.group || defaultShortcutGroup;
    const id = `${group}\n${shortcut.description}`;
    const available = Boolean(shortcutAvailability(shortcut, shortcutEnvironment));
    let item = items.get(id);
    if (!item) {
      const candidates: Shortcut[] = [];
      item = {
        id: shortcut.id, title: shortcut.description, group, bindings: [], disabled: true, candidates,
        run: () => { for (const candidate of candidates) if (runShortcut(candidate, shortcutEnvironment)) return; },
      };
      items.set(id, item);
    }
    if (shortcut.key) item.bindings!.push(shortcutKeys(shortcut));
    // Try shortcuts that are available now first; state may still change before the run.
    if (available) { item.candidates.unshift(shortcut); item.disabled = false; } else item.candidates.push(shortcut);
  }
  return [...items.values()];
}
function paletteSessions(): PaletteItem[] {
  return sessions.sessionChoices().filter((session) => !session.current).map((session) => ({
    id: `session:${session.id}`,
    title: session.title,
    group: "Go to session",
    detail: [session.cwd.split(/[\\/]+/).filter(Boolean).at(-1), session.running ? "running" : ""].filter(Boolean).join(" · "),
    run: () => void sessions.openSessionById(session.id),
  }));
}
commandPalette = createCommandPalette({
  getActions: paletteActions,
  getSearchItems: paletteSessions,
  // The session list is only fetched when something needs it; the palette does.
  refreshSearchItems: () => sessions.refreshSessions(),
  touchHint: "Tip: press and hold the launcher to open this search.",
});
shortcutHelp = createShortcutHelp(allShortcuts, {
  references: shortcutReferences,
  singleKeys,
  openPalette: () => commandPalette.open(),
  paletteShortcut: paletteKey,
});
initKeyboardShortcuts(allShortcuts, shortcutEnvironment);
// Contributions restored before core's keys were known are resolved again.
resolveExtensionShortcuts();

// Discovery: the keys appear where the action already lives.
attachShortcutHint(elements.sessionButton, shortcutById("sessions.toggleDrawer"));
attachShortcutHint(elements.newSessionHeaderButton, shortcutById("sessions.new"));
attachShortcutHint(elements.sessionNewButton, shortcutById("sessions.new"));
attachShortcutHint(elements.emptyCwdButton, shortcutById("sessions.changeFolder"));
attachShortcutHint(elements.primaryButton, shortcutById("composer.submit"), (title) => title === "Send");
attachShortcutHint(elements.stopButton, shortcutById("session.stop"));
attachShortcutHint(elements.attachButton, shortcutById("composer.attach"));
attachShortcutHint(elements.expandButton, shortcutById("composer.toggleExpanded"));
attachShortcutHint(elements.modelSettingsButton, shortcutById("model.choose"));
attachShortcutHint(elements.gitButton, shortcutById("panels.git"));
attachShortcutHint(elements.filesButton, shortcutById("panels.files"));
attachShortcutHint(elements.conversationTreeButton, shortcutById("panels.conversationTree"));
actionLauncher.setShortcutHints({
  "Session details": shortcutLabel(shortcutById("panels.sessionDetails")!),
  Git: shortcutLabel(shortcutById("panels.git")!),
  "File explorer": shortcutLabel(shortcutById("panels.files")!),
  "Conversation tree": shortcutLabel(shortcutById("panels.conversationTree")!),
  "New session": shortcutLabel(shortcutById("sessions.new")!),
  "Search actions": shortcutLabel(paletteKey),
});
quoteReplies.setShortcutHints({ reply: shortcutLabel(shortcutById("quote.reply")!) });
{
  const shortcutsButton = document.createElement("button");
  shortcutsButton.type = "button";
  shortcutsButton.id = "sessionDrawerShortcutsButton";
  shortcutsButton.className = "sessionDrawerFooterButton sessionDrawerShortcutsButton";
  shortcutsButton.title = "Keyboard shortcuts";
  shortcutsButton.setAttribute("aria-label", "Keyboard shortcuts");
  shortcutsButton.append(iconElement("keyboard"));
  shortcutsButton.addEventListener("click", () => shortcutHelp.toggle());
  elements.sessionDrawer.querySelector(".sessionDrawerFooter")?.append(shortcutsButton);
  attachShortcutHint(shortcutsButton, shortcutById("app.showKeyboardShortcuts"));

  // The landing view has room to teach the keys that matter before the first prompt.
  const hints = document.createElement("p");
  hints.className = "emptyShortcutHints";
  for (const [id, text] of [["sessions.changeFolder", "folder"], ["app.commandPalette", "actions"], ["app.showKeyboardShortcuts", "shortcuts"]] as const) {
    const hint = document.createElement("span");
    hint.append(keycaps(shortcutKeys(shortcutById(id)!)), document.createTextNode(text));
    hints.append(hint);
  }
  elements.emptyCwdChooserEl.append(hints);
}
composer.updateQueueToggle();
filesPanel = initFilesPanel({
  button: elements.filesButton,
  panel: elements.filesPanel,
  rightPanels,
  apiHeaders: api.headers,
  getSessionId: panelSessionReference,
  onError: showSystemError,
});
configureArtifactPanelOpener((url, opener) => filesPanel.openArtifact(url, opener));
configureImagePreviewOpener((source, name, opener) => {
  const pathname = new URL(source, location.href).pathname;
  if (new URL(source, location.href).origin === location.origin && /^\/api\/(?:session-)?artifacts\//.test(pathname)) filesPanel.openArtifact(source, opener);
  else filesPanel.openImage(source, name, opener);
});
gitPanel = initGitPanel({
  button: elements.gitButton,
  panel: elements.gitPanel,
  rightPanels,
  apiHeaders: api.headers,
  getSessionId: panelSessionReference,
  onComposerContext: (context) => composer.addContextAttachment(context),
});
window.addEventListener("popstate", (event) => {
  citationSerial++;
  const reference = readSessionCitationFromUrl();
  queueCitation(reference);
  const nextView = readMainViewFromHistoryState(event.state);
  if (nextView.kind === "overview") {
    if (state.mainView.kind !== "overview" || state.mainView.returnSessionId !== nextView.returnSessionId) sessions.showOverview(nextView.returnSessionId, "none");
    return;
  }
  const nextSessionId = readActiveSessionIdFromHistoryState(event.state) ?? reference?.sessionId ?? readActiveSessionIdFromUrl();
  if (state.mainView.kind === "conversation" && nextSessionId === state.currentSessionId) {
    syncActiveSessionIdHistoryState(nextSessionId);
    revealPendingCitation();
    return;
  }
  if (nextSessionId) void sessions.openSessionById(nextSessionId, "none");
  else {
    sessions.beginTranscriptLoading();
    sessionState.activate("");
    tools.clearActiveToolCards();
    messages.clear();
    refreshState().catch(showSystemError);
  }
});
composer.updatePrimaryAction();
if (state.mainView.kind === "overview") sessions.showOverview(state.mainView.returnSessionId, "none");
else queueCitation(readSessionCitationFromUrl());
refreshState().catch(showSystemError);
realtime.connect();
