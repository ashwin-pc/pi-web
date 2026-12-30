import type { ApiClient } from "../app/api.js";
import { responseErrorMessage } from "../app/apiErrors.js";
import type { AppElements } from "../app/elements.js";
import { sessionUiMutationWarning, writeActiveSessionIdToUrl } from "../app/types.js";
import type { AppState, ComposerContextAttachment, FileAttachment, SlashCommand } from "../app/types.js";
import { activeSessionState, sessionRuntime, type SessionStateController } from "../app/sessionState.js";
import { iconElement, setIcon } from "../app/icons.js";
import { focusIfKeyboardFriendly, shouldAvoidProgrammaticKeyboardFocus } from "../app/focus.js";
import { recordDebugEvent } from "../app/debugDiagnostics.js";
import { openImagePreview } from "../components/imageActions.js";
import { createAttachmentPreviews } from "./attachmentPreviews.js";
import { bindCompactInactiveAction } from "./compactInteractions.js";
import type { QuoteRepliesController, QuoteReplySubmission } from "../quotes/quoteReplies.js";
import type { EditTarget, SessionDraft, SessionDraftStore } from "../drafts/sessionDraftStore.js";
import { capturedTextInsertion, createComposerCapture, type ComposerCaptureDescriptor } from "./composerCapture.js";

const restoreFocusStorageKey = "pi-web-composer-restore-focus";

export type ComposerController = {
  init: () => void;
  addContextAttachment: (context: ComposerContextAttachment) => void;
  renderAttachments: () => void;
  switchSession: (sessionId: string) => void;
  hasSessionDraft: (sessionId: string) => boolean;
  setPromptText: (text: string) => void;
  stageEdit: (target: EditTarget, text: string) => void;
  /** Make sure the composer is on screen before it is filled or focused from outside it. */
  reveal: () => void;
  setCaptureContributions: (contributions: ComposerCaptureDescriptor[]) => void;
  /** Whether a dictation contribution is registered for the composer. */
  canDictate: () => boolean;
  /** Start recording into the composer with the capture registered under `key`. */
  startDictation: (key: string) => void;
  /** Whether the Send button would accept a submission right now. */
  canSubmit: () => boolean;
  /** Park the chat editor while a live request owns the reply surface. */
  setAnswering: (answering: boolean) => void;
  syncCompactState: () => void;
  stopStreaming: () => Promise<void>;
  updatePrimaryAction: () => void;
  updateQueueToggle: () => void;
  updatePendingQueue: (steering: unknown, followUp: unknown) => void;
  trackOptimisticUserMessage: (clientMessageId: string) => void;
  discardOptimisticUserMessage: (clientMessageId: string) => void;
  handleUserMessage: (text: string, clientMessageId?: string, sourceClientId?: string, images?: any[]) => boolean;
};

export function createComposer(options: {
  state: AppState;
  elements: AppElements;
  api: ApiClient;
  addMessage: (role: "user" | "system", text: string, extraClass?: string, images?: any[]) => void;
  addToolHistoryCard?: (toolName: string, isError: boolean, result: unknown, args?: Record<string, unknown>) => void;
  sessionState: SessionStateController;
  updateThinkingOptions: (levels?: string[]) => void;
  refreshModels: () => Promise<void>;
  refreshMessages: () => Promise<void>;
  refreshState: () => Promise<void>;
  startNewSession: () => Promise<void>;
  onSessionUiStateWarning: (warning: string) => void;
  beginTranscriptLoading?: () => void;
  beginStreamFollow?: () => void;
  endStreamFollow?: () => void;
  quoteReplies: QuoteRepliesController;
  drafts: SessionDraftStore;
  /** Called before the composer is filled or focused from outside it, so that a mode which hides it can end first. */
  onReveal?: () => void;
}): ComposerController {
  const { state, elements, api, addMessage, addToolHistoryCard, sessionState, updateThinkingOptions, refreshModels, refreshMessages, refreshState, beginTranscriptLoading, beginStreamFollow, endStreamFollow, quoteReplies, drafts } = options;

  const webSlashCommandNames = new Set(["help", "?", "commands", "reload", "model", "models", "thinking", "new", "clear", "compact", "abort", "stop", "logout"]);
  const slashCommandCacheMs = 5_000;
  const expandedStorageKey = "pi-web-composer-expanded";
  let slashCommands: SlashCommand[] = [];
  let slashCommandsLoadedAt = 0;
  let slashCommandSelectedIndex = 0;
  let contextAttachments: ComposerContextAttachment[] = [];
  const sessionContextAttachments = new Map<string, ComposerContextAttachment[]>();
  let pendingSteering: string[] = [];
  let pendingFollowUp: string[] = [];
  const optimisticUserMessages = new Set<string>();
  let ownedSessionId = "";
  const editInFlight = new Set<string>();
  let editNotice: HTMLDivElement | undefined;
  let cancelEditButton: HTMLButtonElement | undefined;
  let editExplanation: HTMLSpanElement | undefined;
  function renderEditNotice(editing: SessionDraft["editing"]) {
    if (editing && !editNotice) {
      editNotice = document.createElement("div");
      editNotice.className = "composerEditNotice";
      editExplanation = document.createElement("span");
      cancelEditButton = document.createElement("button");
      cancelEditButton.type = "button";
      cancelEditButton.textContent = "×";
      cancelEditButton.className = "composerCancelEdit iconButton";
      cancelEditButton.setAttribute("aria-label", "Cancel edit");
      cancelEditButton.title = "Cancel edit";
      cancelEditButton.addEventListener("click", () => {
        if (editInFlight.has(ownedSessionId)) return;
        composerCapture.cancel();
        drafts.cancelEdit(ownedSessionId);
        setPromptText(drafts.get(ownedSessionId).text);
        updateCompactInactive();
      });
      const label = document.createElement('span');
      label.className = 'composerEditLabel';
      label.textContent = 'Editing';
      editNotice.append(iconElement('pencil'), label, editExplanation);
      elements.primaryButton.before(cancelEditButton);
      elements.formEl.prepend(editNotice);
    }
    if (!editNotice || !editExplanation || !cancelEditButton) return;
    editNotice.hidden = cancelEditButton.hidden = !editing;
    if (!editing) {
      elements.promptEl.removeAttribute('aria-description');
      return;
    }
    cancelEditButton.disabled = editInFlight.has(ownedSessionId);
    const branch = editing.target.effect === 'branch';
    const explanation = branch ? 'Send starts a new branch' : 'Send removes later messages';
    const saved = state.attachedImages.length || contextAttachments.length || quoteReplies.hasDrafts();
    const details = (saved ? ' Only this text is sent; other draft content stays saved.' : '') + (editing.error ? ` ${editing.error}` : '');
    const hint = ` · ${explanation}${details}`;
    if (editExplanation.textContent !== hint) editExplanation.textContent = hint;
    editNotice.title = explanation + (branch ? '. Original branch is kept.' : '. File changes are not undone.');
    elements.promptEl.setAttribute('aria-description', editNotice.title + details);
  }

  function stageEdit(target: EditTarget, text: string) {
    if (target.sessionId !== ownedSessionId || target.sessionId !== state.currentSessionId || editInFlight.has(ownedSessionId)) return;
    persistDraft(true);
    drafts.stageEdit(ownedSessionId, target, text);
    setPromptText(text);
    applyCompactInactive(false);
  }
  let promptRevision = 0;
  const attachmentPreviews = createAttachmentPreviews({
    images: () => state.attachedImages,
    load: async (image) => {
      const response = await fetch(image.contentUrl, { headers: api.headers() });
      if (!response.ok) throw new Error("Attachment preview unavailable");
      return URL.createObjectURL(await response.blob());
    },
    open: (preview) => openImagePreview(preview, preview),
  });
  const composerCapture = createComposerCapture({
    container: elements.composerExtensionInputs,
    prompt: elements.promptEl,
    api,
    getSessionId: () => ownedSessionId,
    getRevision: () => promptRevision,
    insertText(text, placement, snapshot) {
      const insertion = capturedTextInsertion({ text, placement, snapshot, current: {
        sessionId: ownedSessionId, revision: promptRevision, value: elements.promptEl.value,
        selectionStart: elements.promptEl.selectionStart, selectionEnd: elements.promptEl.selectionEnd,
      } });
      if (!insertion) return false;
      elements.promptEl.value = insertion.value;
      elements.promptEl.setSelectionRange(insertion.cursor, insertion.cursor);
      promptRevision += 1;
      persistDraft();
      updatePrimaryAction();
      updateCompactInactive();
      return true;
    },
    onError: (message) => addMessage("system", message, "error"),
  });

  function renderPendingQueue() {
    const entries = [
      ...pendingSteering.map((text) => ({ text, mode: "steer" as const })),
      ...pendingFollowUp.map((text) => ({ text, mode: "followUp" as const })),
    ];
    elements.pendingMessagesEl.replaceChildren();
    elements.pendingMessagesEl.hidden = entries.length === 0;
    let previousMode: typeof entries[number]["mode"] | undefined;
    for (const entry of entries) {
      if (previousMode && previousMode !== entry.mode) {
        const separator = document.createElement("div");
        separator.className = "pendingMessageSeparator";
        separator.setAttribute("role", "separator");
        elements.pendingMessagesEl.append(separator);
      }
      const item = document.createElement("article");
      item.className = `pendingMessage ${entry.mode}`;
      item.dataset.mode = entry.mode;
      item.setAttribute("aria-label", `${entry.mode === "steer" ? "Steering" : "Follow up"}: ${entry.text}`);
      const icon = iconElement(entry.mode === "steer" ? "route" : "corner-down-right");
      const text = document.createElement("span");
      text.className = "pendingMessageText";
      text.textContent = entry.text;
      item.append(icon, text);
      elements.pendingMessagesEl.append(item);
      previousMode = entry.mode;
    }
  }

  function updatePendingQueue(steering: unknown, followUp: unknown) {
    pendingSteering = Array.isArray(steering) ? steering.filter((item): item is string => typeof item === "string") : [];
    pendingFollowUp = Array.isArray(followUp) ? followUp.filter((item): item is string => typeof item === "string") : [];
    renderPendingQueue();
  }

  function trackOptimisticUserMessage(clientMessageId: string) {
    optimisticUserMessages.add(clientMessageId);
  }

  function discardOptimisticUserMessage(clientMessageId: string) {
    optimisticUserMessages.delete(clientMessageId);
  }

  function handleUserMessage(text: string, clientMessageId?: string, sourceClientId?: string, images: any[] = []) {
    if (clientMessageId && sourceClientId === api.clientId && optimisticUserMessages.delete(clientMessageId)) return true;
    addMessage("user", text, "", images);
    return true;
  }

  function reconcilePendingSubmission() {
    if (!ownedSessionId) return;
    const draft = drafts.get(ownedSessionId), pending = draft.pendingSubmission;
    const receipt = state.sessionsById[ownedSessionId]?.creationSubmission;
    if (!pending || receipt?.id !== pending.id || receipt.status !== 'accepted') return;
    const clearRecovered = pending.restored && draft.text === pending.text && elements.promptEl.value === pending.text;
    drafts.update(ownedSessionId, { pendingSubmission: undefined, ...(clearRecovered ? { text: '' } : {}) }, true);
    if (clearRecovered) { elements.promptEl.value = ''; promptRevision += 1; }
  }

  let answering = false;
  function setAnswering(active: boolean) {
    if (answering === active) return;
    answering = active;
    // Keep the original editor, draft, staged edit and attachments intact.
    // Request fields belong to their live row, never to the chat draft store.
    if (active) {
      composerCapture.cancel();
      hideSlashCommands();
      setDragOver(false);
      drafts.flush();
    }
    elements.formEl.classList.toggle('answering', active);
    updatePrimaryAction();
    updateCompactInactive();
  }

  function updatePrimaryAction() {
    reconcilePendingSubmission();
    const editing = drafts.get(ownedSessionId).editing;
    renderEditNotice(editing);
    elements.promptEl.disabled = answering || editInFlight.has(ownedSessionId);
    elements.formEl.classList.toggle("editingEarlierMessage", !!editing);
    const capabilities = activeSessionState(state)?.capabilities;
    // The shortcut registry reads these same controls; CSS alone cannot block it.
    elements.attachButton.hidden = answering || !!editing || capabilities?.attachments === false;
    elements.queueToggle.hidden = answering || !!editing || capabilities?.queue === false;
    const hasInput = !!elements.promptEl.value.trim() || !editing && (state.attachedImages.length > 0 || contextAttachments.length > 0 || quoteReplies.hasDrafts());
    const initialRealtimeReady = state.initialSyncComplete && state.wsHasOpened;
    const runtime = sessionRuntime(state);
    const canSendWhileRunning = capabilities?.queue !== false;
    elements.primaryButton.disabled = elements.promptEl.disabled || !!editing && (runtime.isRunning || runtime.isStreaming || runtime.isRetrying || runtime.isCompacting) || !hasInput || !initialRealtimeReady || activeSessionState(state)?.creationLocked === true || activeSessionState(state)?.modelSelectionInvalid === true || elements.formEl.dataset?.modelSelectionPending === 'true' || runtime.isRunning && !canSendWhileRunning;
    elements.primaryButton.title = initialRealtimeReady ? "Send" : "Connecting live updates…";
    elements.stopButton.style.display = runtime.isStreaming || runtime.isRetrying ? "" : "none";
  }

  function updateQueueToggle() {
    const capabilities = activeSessionState(state)?.capabilities;
    elements.queueToggle.disabled = capabilities?.steering === false;
    const isSteer = !elements.queueToggle.disabled && state.queueMode === "steer";
    elements.queueToggle.setAttribute("aria-pressed", String(isSteer));
    elements.queueToggle.title = isSteer ? "Queue mode: steer while running" : "Queue mode: follow up after running";
    elements.queueToggle.setAttribute("aria-label", elements.queueToggle.title);
    setIcon(elements.queueToggle, isSteer ? "route" : "corner-down-right");
  }

  function applyCompactInactive(compact: boolean) {
    elements.formEl.classList.toggle("compactInactive", !answering && compact);
  }

  function updateCompactInactive() {
    const active = document.activeElement;
    // Model settings are a separate interaction, not an intent to edit a draft.
    const unfocused = !active || !elements.formEl.contains(active) || elements.modelControl.contains(active);
    applyCompactInactive(unfocused && !elements.promptEl.value.trim() && !drafts.get(ownedSessionId).editing);
  }

  async function stopStreaming() {
    if (!state.currentSessionId) return;
    const sessionId = state.currentSessionId, executionId = activeSessionState(state)?.activeExecution?.id;
    try {
      const res = await fetch('/api/abort', { method: 'POST', headers: api.headers(), body: JSON.stringify({ sessionId, ...(executionId ? { expectedExecutionId: executionId } : {}) }) });
      if (!res.ok) throw new Error(await res.text());
    } catch (error) {
      await refreshState().catch(() => {});
      addMessage('system', error instanceof Error ? error.message : String(error), 'error');
    }
  }

  function persistDraft(immediate = false) {
    const pending = drafts.get(ownedSessionId).pendingSubmission;
    drafts.update(ownedSessionId, { text: elements.promptEl.value, ...(pending?.restored ? { pendingSubmission: { ...pending, restored: false } } : {}) }, immediate);
  }

  async function persistComposerSettings(patch: { queueMode?: AppState["queueMode"] }) {
    try {
      await fetch("/api/settings", {
        method: "PATCH",
        headers: api.headers(),
        body: JSON.stringify({ composer: patch }),
      });
    } catch { /* best effort; server settings refresh will reconcile */ }
  }

  function clearDraft() {
    drafts.discard(ownedSessionId, ["text"]);
  }

  function settlePromptFocusAfterSubmit() {
    if (!focusIfKeyboardFriendly(elements.promptEl)) {
      // Let the pointer-generated click finish before compact mode hides and
      // reflows the submit control, especially on touch-sized viewports.
      window.setTimeout(() => {
        // A new queued prompt may have been entered while the request settled.
        if (!elements.promptEl.value) elements.promptEl.blur();
      }, 0);
    }
  }

  function setEditorExpanded(expanded: boolean) {
    state.editorExpanded = expanded;
    elements.formEl.classList.toggle("expanded", expanded);
    setIcon(elements.expandButton, expanded ? "minimize-2" : "maximize-2");
    elements.expandButton.title = expanded ? "Collapse editor" : "Expand editor";
    elements.expandButton.setAttribute("aria-label", elements.expandButton.title);
    try { sessionStorage.setItem(expandedStorageKey, JSON.stringify(expanded)); } catch { /* ignore */ }
  }

  const reveal = () => options.onReveal?.();

  function setPromptText(text: string) {
    reveal();
    composerCapture.cancel();
    elements.promptEl.value = text;
    promptRevision += 1;
    persistDraft();
    updatePrimaryAction();
    renderSlashCommands();
    elements.promptEl.focus();
  }

  function slashCommandName(text: string) {
    return text.trim().replace(/^\/+/, "").split(/\s+/, 1)[0]?.toLowerCase() || "";
  }

  function slashCommandQuery() {
    const value = elements.promptEl.value;
    if (answering || drafts.get(ownedSessionId).editing) return undefined;
    if (!value.startsWith("/") || state.attachedImages.length > 0 || contextAttachments.length > 0) return undefined;
    const withoutSlash = value.slice(1);
    if (/\s/.test(withoutSlash) || withoutSlash.includes("\n")) return undefined;
    return withoutSlash.toLowerCase();
  }

  function hideSlashCommands() {
    elements.slashCommandsEl.hidden = true;
    elements.promptEl.setAttribute("aria-expanded", "false");
  }

  async function refreshSlashCommands(force = false) {
    const now = Date.now();
    if (!force && slashCommands.length > 0 && now - slashCommandsLoadedAt < slashCommandCacheMs) return slashCommands;
    const res = await fetch(`/api/commands?sessionId=${encodeURIComponent(state.currentSessionId)}`, { headers: api.headers() });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    slashCommands = Array.isArray(data.commands) ? data.commands : [];
    slashCommandsLoadedAt = now;
    return slashCommands;
  }

  function filteredSlashCommands() {
    const query = slashCommandQuery();
    if (query === undefined) return [];
    const sourceOrder = new Map<string, number>([["web", 0], ["extension", 1], ["prompt", 2], ["skill", 3]]);
    return slashCommands
      .filter((command) => {
        const name = command.name.toLowerCase();
        const description = command.description?.toLowerCase() || "";
        if (name === "compact" && activeSessionState(state)?.capabilities?.compaction === false) return false;
        return !query || name.includes(query) || description.includes(query);
      })
      .sort((a, b) => {
        const aName = a.name.toLowerCase();
        const bName = b.name.toLowerCase();
        const aStarts = aName.startsWith(query) ? 0 : 1;
        const bStarts = bName.startsWith(query) ? 0 : 1;
        return aStarts - bStarts
          || (sourceOrder.get(a.source) ?? 99) - (sourceOrder.get(b.source) ?? 99)
          || a.name.localeCompare(b.name);
      })
      .slice(0, 12);
  }

  function applySlashCommand(command: SlashCommand) {
    const leadingWhitespace = elements.promptEl.value.match(/^\s*/)?.[0] || "";
    elements.promptEl.value = `${leadingWhitespace}/${command.name} `;
    promptRevision += 1;
    elements.promptEl.setSelectionRange(elements.promptEl.value.length, elements.promptEl.value.length);
    updatePrimaryAction();
    hideSlashCommands();
    elements.promptEl.focus();
  }

  function renderSlashCommands() {
    const query = slashCommandQuery();
    if (query === undefined) {
      hideSlashCommands();
      return;
    }

    const commands = filteredSlashCommands();
    slashCommandSelectedIndex = Math.min(slashCommandSelectedIndex, Math.max(commands.length - 1, 0));
    elements.slashCommandsEl.textContent = "";

    if (commands.length === 0) {
      const empty = document.createElement("div");
      empty.className = "slashCommandsEmpty";
      empty.textContent = slashCommands.length === 0 ? "Loading slash commands…" : "No matching slash commands";
      elements.slashCommandsEl.append(empty);
    } else {
      commands.forEach((command, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `slashCommandItem${index === slashCommandSelectedIndex ? " active" : ""}`;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(index === slashCommandSelectedIndex));
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("mouseenter", () => {
          if (slashCommandSelectedIndex === index) return;
          slashCommandSelectedIndex = index;
          renderSlashCommands();
        });
        button.addEventListener("click", () => applySlashCommand(command));

        const name = document.createElement("span");
        name.className = "slashCommandName";
        name.textContent = `/${command.name}`;

        button.append(name);
        if (command.source !== "web") {
          const source = document.createElement("span");
          source.className = "slashCommandSource";
          source.textContent = command.source;
          button.append(source);
        }
        if (command.description) {
          const description = document.createElement("span");
          description.className = "slashCommandDescription";
          description.textContent = command.description;
          button.append(description);
        }
        elements.slashCommandsEl.append(button);
      });
    }

    elements.slashCommandsEl.hidden = false;
    elements.promptEl.setAttribute("aria-expanded", "true");
  }

  async function maybeRefreshSlashCommands(force = false) {
    if (slashCommandQuery() === undefined) {
      hideSlashCommands();
      return;
    }
    try {
      await refreshSlashCommands(force);
      renderSlashCommands();
    } catch {
      hideSlashCommands();
    }
  }

  async function commandInfoForMessage(message: string) {
    await refreshSlashCommands();
    const name = slashCommandName(message);
    return slashCommands.find((command) => command.name.toLowerCase() === name);
  }

  async function attachFiles(files: File[]) {
    if (!files.length) return;
    if (activeSessionState(state)?.capabilities?.attachments === false) { addMessage('system', 'Attachments are not supported by this session.', 'error'); return; }
    const uploadSessionId = ownedSessionId;
    recordDebugEvent("attachment-upload-start", { files: files.map(({ name, size, type }) => ({ name, size, type })) });
    try {
      const attachments = await Promise.all(files.map(async (file): Promise<FileAttachment> => {
        const params = new URLSearchParams({
          sessionId: uploadSessionId,
          name: file.name,
          mediaType: file.type || "application/octet-stream",
        });
        const { "content-type": _contentType, ...uploadHeaders } = api.headers();
        const response = await fetch(`/api/attachments?${params}`, {
          method: "POST",
          headers: uploadHeaders,
          body: file,
        });
        if (!response.ok) throw new Error(await response.text());
        const result = await response.json() as { attachment?: FileAttachment };
        if (!result.attachment) throw new Error(`Could not attach ${file.name}`);
        return result.attachment;
      }));
      const sessionAttachments = [...drafts.get(uploadSessionId).attachments, ...attachments];
      drafts.update(uploadSessionId, { attachments: sessionAttachments }, true);
      recordDebugEvent("attachment-upload-complete", { sessionId: uploadSessionId, attachments: attachments.map(({ id, name, bytes, mediaType }) => ({ id, name, bytes, mediaType })) });
      if (ownedSessionId === uploadSessionId) {
        state.attachedImages = sessionAttachments;
        renderAttachments();
        updatePrimaryAction();
        hideSlashCommands();
      }
    } catch (error) {
      recordDebugEvent("attachment-upload-error", { message: error instanceof Error ? error.message : String(error) });
      addMessage("system", error instanceof Error ? error.message : String(error), "error");
    }
  }

  function hasDraggedFiles(event: DragEvent) {
    return Array.from(event.dataTransfer?.types || []).some((type) => type.toLowerCase() === "files");
  }

  function setDragOver(active: boolean) {
    elements.formEl.classList.toggle("dragOver", active);
  }

  function rememberContextAttachments(sessionId = ownedSessionId) {
    if (!sessionId) return;
    if (contextAttachments.length) sessionContextAttachments.set(sessionId, [...contextAttachments]);
    else sessionContextAttachments.delete(sessionId);
  }

  function addContextAttachment(context: ComposerContextAttachment) {
    reveal();
    const existingIndex = context.id
      ? contextAttachments.findIndex((attachment) => attachment.id === context.id)
      : -1;
    if (existingIndex >= 0) contextAttachments[existingIndex] = context;
    else contextAttachments.push(context);
    rememberContextAttachments();
    renderAttachments();
    updatePrimaryAction();
    hideSlashCommands();
    focusIfKeyboardFriendly(elements.promptEl);
  }

  function persistAttachmentDraft() {
    drafts.update(ownedSessionId, { attachments: state.attachedImages });
  }

  function switchSession(sessionId: string) {
    if (!sessionId || sessionId === ownedSessionId) return;
    attachmentPreviews.reset();
    composerCapture.cancel();
    promptRevision += 1;
    if (ownedSessionId) {
      drafts.update(ownedSessionId, { text: elements.promptEl.value, attachments: state.attachedImages }, true);
      rememberContextAttachments();
    }
    drafts.attachInitialSession(sessionId);
    if (!ownedSessionId && elements.promptEl.value) {
      drafts.update(sessionId, { text: elements.promptEl.value, attachments: state.attachedImages }, true);
    }
    ownedSessionId = sessionId;
    let draft = drafts.get(sessionId);
    if (draft.pendingSubmission && !draft.text && state.sessionsById[sessionId]?.creationSubmission?.status !== 'accepted') {
      drafts.update(sessionId, { text: draft.pendingSubmission.text, pendingSubmission: { ...draft.pendingSubmission, restored: true } }, true);
      draft = drafts.get(sessionId);
    }
    elements.promptEl.value = draft.text;
    state.attachedImages = draft.attachments;
    contextAttachments = [...(sessionContextAttachments.get(sessionId) || [])];
    recordDebugEvent("composer-draft-restored", { sessionId, attachmentCount: draft.attachments.length });
    if (draft.attachments.length) recordDebugEvent("attachment-draft-restored", { sessionId, count: draft.attachments.length });
    renderAttachments();
    updatePrimaryAction();
    updateCompactInactive();
  }

  function renderAttachments() {
    attachmentPreviews.reconcile();
    persistAttachmentDraft();
    elements.attachmentsEl.textContent = "";
    elements.attachmentsEl.hidden = state.attachedImages.length === 0 && contextAttachments.length === 0;
    contextAttachments.forEach((context, index) => {
      const chip = document.createElement("div");
      chip.className = "attachmentChip contextAttachmentChip";
      chip.title = context.title ? `${context.label}: ${context.title}` : context.label;

      const sourceIcon = document.createElement("span");
      sourceIcon.className = "contextAttachmentIcon";
      sourceIcon.append(iconElement("git-branch"));

      const text = document.createElement("span");
      text.className = "contextAttachmentText";
      const label = document.createElement("strong");
      label.textContent = context.label;
      text.append(label);
      if (context.title) {
        const title = document.createElement("small");
        title.textContent = context.title;
        text.append(title);
      }

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "removeAttachment";
      remove.title = `Remove ${context.label}`;
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () => {
        contextAttachments.splice(index, 1);
        rememberContextAttachments();
        renderAttachments();
        updatePrimaryAction();
      });
      setIcon(remove, "x");

      chip.append(sourceIcon, text, remove);
      elements.attachmentsEl.append(chip);
    });
    state.attachedImages.forEach((image, index) => {
      const chip = document.createElement("div");
      chip.className = "attachmentChip";

      const preview = image.mediaType.startsWith("image/")
        ? attachmentPreviews.image(image) : document.createElement("img");
      if (!image.mediaType.startsWith("image/")) preview.hidden = true;
      preview.alt = image.name;

      const name = document.createElement("span");
      name.textContent = image.name;

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "removeAttachment";
      remove.title = `Remove ${image.name}`;
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () => {
        state.attachedImages.splice(index, 1);
        renderAttachments();
        updatePrimaryAction();
      });
      setIcon(remove, "x");

      chip.append(preview, name, remove);
      elements.attachmentsEl.append(chip);
    });
  }

  function isShellError(data: { exitCode?: unknown; cancelled?: unknown }) {
    return Boolean(data.cancelled || (typeof data.exitCode === "number" && data.exitCode !== 0));
  }

  async function runShellEscape(input: string) {
    if (activeSessionState(state)?.capabilities?.bash === false) throw new Error("Shell commands are not supported by this harness.");
    const trimmed = input.trim();
    const excludeFromContext = trimmed.startsWith("!!");
    const command = trimmed.slice(excludeFromContext ? 2 : 1).trim();
    if (!command) throw new Error("Shell command is required");
    const res = await fetch("/api/shell", {
      method: "POST",
      headers: api.headers(),
      body: JSON.stringify({ sessionId: state.currentSessionId, command, excludeFromContext }),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok || data.ok === false) throw new Error(data.error || text);
    if (addToolHistoryCard) addToolHistoryCard("bash", isShellError(data), data, { command });
    else addMessage("system", typeof data.output === "string" && data.output ? data.output : "(no output)", isShellError(data) ? "error" : "");
  }

  async function runSlashCommand(command: string) {
    const name = slashCommandName(command);
    if (name === "new") {
      await options.startNewSession();
      return;
    }
    if (name === "compact" && activeSessionState(state)?.capabilities?.compaction === false) throw new Error("Compaction is not supported by this harness.");
    if (name === "logout") {
      try {
        const response = await fetch("/api/auth/logout", { method: "POST", headers: api.headers(), credentials: "same-origin" });
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
      } catch (error) {
        throw new Error(`Logout failed; your server session may still be active. Retry when connected. ${error instanceof Error ? error.message : ""}`);
      }
      const challenge = await fetch("/api/auth/challenge").then(r => r.json()).catch(() => ({})) as { mode?: string; url?: string };
      location.assign(challenge.url || "/api/auth/login");
      return;
    }
    const request = sessionState.captureSnapshotRequest(name === "clear" ? undefined : state.currentSessionId);
    const res = await fetch("/api/command", {
      method: "POST",
      headers: api.headers(),
      body: JSON.stringify({ sessionId: state.currentSessionId, command }),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok || data.ok === false) throw new Error(data.error || text);
    const resetsSession = name === "clear";
    if (data.state && !sessionState.applySnapshot(data.state, { activate: resetsSession, request })) return;
    if (resetsSession) beginTranscriptLoading?.();
    if (data.state) {
      if (resetsSession && data.state.sessionId) writeActiveSessionIdToUrl(data.state.sessionId);
      if (data.state.thinkingLevels) updateThinkingOptions(data.state.thinkingLevels);
    }
    const sessionUiStateWarning = sessionUiMutationWarning(data);
    if (sessionUiStateWarning) options.onSessionUiStateWarning(sessionUiStateWarning);
    await refreshModels();
    if (name === "reload" || name === "commands") await refreshSlashCommands(true).catch(() => undefined);
    if (resetsSession) await refreshMessages();
    // /compact returns admission, not history; SDK runtime and canonical history own its lifecycle.
    // A late admission row could invalidate or append after the completed transcript refresh.
    if (data.message && !resetsSession && name !== "compact") addMessage("system", data.message);
  }

  function init() {
    // Keep textarea focus through pointer submission so compact mode cannot
    // hide the Send button between pointerdown and click on touch browsers.
    elements.primaryButton.addEventListener("pointerdown", (event) => event.preventDefault());

    elements.formEl.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (answering) return;
      reconcilePendingSubmission();
      const activeRuntime = sessionRuntime(state);
      if (activeSessionState(state)?.creationLocked || activeSessionState(state)?.modelSelectionInvalid || elements.formEl.dataset?.modelSelectionPending === 'true') return;
      if ((activeRuntime.isStreaming || activeRuntime.isRetrying) && !elements.promptEl.value.trim() && state.attachedImages.length === 0 && contextAttachments.length === 0 && !quoteReplies.hasDrafts()) return;

      const editing = drafts.get(ownedSessionId).editing;
      if (editing && (editing.target.sessionId !== ownedSessionId || ownedSessionId !== state.currentSessionId || activeRuntime.isRunning || activeRuntime.isStreaming || activeRuntime.isRetrying || activeRuntime.isCompacting || editInFlight.has(ownedSessionId))) return;
      const rawMessage = elements.promptEl.value;
      if (editing && /^[!/]/.test(rawMessage.trim())) {
        drafts.update(ownedSessionId, { editing: { ...editing, error: "Earlier-message edits must be ordinary messages, not commands. Cancel edit to run a command." } }, true);
        updatePrimaryAction();
        return;
      }
      const sessionId = ownedSessionId;
      const creationRevision = activeSessionState(state)?.isCreationDraft ? activeSessionState(state)?.creationRevision : undefined;
      const promptMessage = rawMessage.trim();
      const contexts = [...contextAttachments];
      let quoteSubmission: QuoteReplySubmission | undefined;
      try {
        quoteSubmission = editing ? undefined : quoteReplies.prepareSubmission(promptMessage);
      } catch (error) {
        addMessage("system", error instanceof Error ? error.message : String(error), "error");
        return;
      }
      const message = quoteSubmission?.message ?? promptMessage;
      const submittedAttachments = [...state.attachedImages];
      const attachments = editing ? [] : [
        ...submittedAttachments.map(({ type, id, name, mediaType, bytes, path, contentUrl }) => ({ type, id, name, mediaType, bytes, path, contentUrl })),
        ...contexts,
        ...(quoteSubmission?.attachments || []),
      ];
      if (!message && attachments.length === 0) return;

      if (rawMessage.startsWith("!") && attachments.length === 0 && contexts.length === 0 && !quoteSubmission) {
        composerCapture.cancel();
        elements.promptEl.value = "";
        promptRevision += 1;
        clearDraft();
        hideSlashCommands();
        updatePrimaryAction();
        try {
          await runShellEscape(message);
        } catch (error) {
          addMessage("system", error instanceof Error ? error.message : String(error), "error");
        } finally {
          settlePromptFocusAfterSubmit();
        }
        return;
      }

      // An extension command is not a message to the model. The server records the command line and
      // what the extension answers as notices, so no user bubble is drawn for it.
      let extensionCommand = false;
      if (rawMessage.startsWith("/") && attachments.length === 0 && contexts.length === 0 && !quoteSubmission) {
        let commandInfo: SlashCommand | undefined;
        try {
          commandInfo = await commandInfoForMessage(promptMessage);
        } catch {
          commandInfo = webSlashCommandNames.has(slashCommandName(promptMessage))
            ? { name: slashCommandName(promptMessage), source: "web" }
            : undefined;
        }

        // A question can arrive while the command catalog is loading.
        if (answering || sessionId !== ownedSessionId) return;
        if (!commandInfo || commandInfo.source === "web") {
          composerCapture.cancel();
          elements.promptEl.value = "";
          promptRevision += 1;
          clearDraft();
          hideSlashCommands();
          updatePrimaryAction();
          // /new changes the active session synchronously. Unlike ordinary commands,
          // its local echo would be left in an empty tab when that tab is reused.
          if (slashCommandName(promptMessage) !== "new") addMessage("system", `› ${promptMessage}`);
          try {
            await runSlashCommand(promptMessage);
          } catch (error) {
            addMessage("system", error instanceof Error ? error.message : String(error), "error");
          } finally {
            settlePromptFocusAfterSubmit();
          }
          return;
        }
        extensionCommand = commandInfo.source === "extension";
      }

      const recovery = drafts.get(sessionId).pendingSubmission;
      const clientMessageId = creationRevision !== undefined && recovery?.restored && recovery.text === rawMessage ? recovery.id : crypto.randomUUID?.() || `message-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      if (creationRevision !== undefined) drafts.update(sessionId, { pendingSubmission: { id: clientMessageId, text: rawMessage, restored: false } }, true);
      composerCapture.cancel();
      if (editing) {
        editInFlight.add(sessionId);
        persistDraft(true);
      } else {
        elements.promptEl.value = "";
        promptRevision += 1;
        clearDraft();
        state.attachedImages = [];
        contextAttachments = [];
      }
      hideSlashCommands();
      rememberContextAttachments(sessionId);
      renderAttachments();
      const clearedPromptRevision = promptRevision;
      const submittedWhileRunning = activeRuntime.isStreaming || activeRuntime.isRetrying;
      const session = state.sessionsById[sessionId];
      const mode = session?.capabilities?.steering === false ? 'followUp' : state.queueMode;
      const expectedExecutionId = submittedWhileRunning ? session?.activeExecution?.id : undefined;
      const runtimeTransition = sessionState.patchRuntime(sessionId, {
        loaded: true,
        isStreaming: true,
        isRetrying: false,
      }, { kind: "start", label: "starting" });
      beginStreamFollow?.();
      updatePrimaryAction();
      if (!editing && !submittedWhileRunning && !extensionCommand) {
        optimisticUserMessages.add(clientMessageId);
        addMessage("user", message || "", "", attachments);
      }

      let notSubmitted = false;
      try {
        const res = await fetch(editing ? "/api/prompt/edit" : "/api/prompt", {
          method: "POST",
          headers: api.headers(),
          body: JSON.stringify({ sessionId, clientMessageId, message, ...(editing ? { editTarget: editing.target } : { mode, expectedExecutionId }), attachments, ...(creationRevision !== undefined ? { creationRevision } : {}), ...(extensionCommand ? { commandEcho: true } : {}) }),
        });
        if (!res.ok) {
          const publicError = editing ? await responseErrorMessage(res.clone()) : undefined;
          const text = await res.text();
          try { const failure: unknown = JSON.parse(text); notSubmitted = !!failure && typeof failure === 'object' && 'submitted' in failure && failure.submitted === false; } catch { /* Unknown responses remain uncertain; never replay. */ }
          if (notSubmitted && drafts.get(sessionId).pendingSubmission?.id === clientMessageId) drafts.update(sessionId, { pendingSubmission: undefined }, true);
          throw new Error(publicError ?? text);
        }
        if (drafts.get(sessionId).pendingSubmission?.id === clientMessageId) drafts.update(sessionId, { pendingSubmission: undefined }, true);
        if (editing) {
          editInFlight.delete(sessionId);
          const currentEdit = drafts.get(sessionId).editing;
          if (currentEdit?.target.reference === editing.target.reference && currentEdit.target.sessionId === sessionId) {
            drafts.cancelEdit(sessionId);
            if (ownedSessionId === sessionId) setPromptText(drafts.get(sessionId).text);
          }
        }
        if (quoteSubmission) quoteReplies.commitSubmission(quoteSubmission);
        updatePrimaryAction();
        // Only collapse the draft that was sent, never a new draft (or another
        // session) the user started while the request was in flight.
        if (ownedSessionId === sessionId && promptRevision === clearedPromptRevision
          && !elements.promptEl.value && state.attachedImages.length === 0 && contextAttachments.length === 0) {
          if (shouldAvoidProgrammaticKeyboardFocus()) {
            // Touch-first phones and foldables should dismiss their keyboard
            // and leave expanded editing. Keyboard desktops keep their mode.
            setEditorExpanded(false);
            const active = document.activeElement;
            if (active instanceof HTMLElement && elements.formEl.contains(active)) active.blur();
            applyCompactInactive(true);
            try { sessionStorage.removeItem(restoreFocusStorageKey); } catch { /* ignore */ }
          } else {
            settlePromptFocusAfterSubmit();
          }
        }
      } catch (error) {
        editInFlight.delete(sessionId);
        const currentEdit = drafts.get(sessionId).editing;
        if (editing && currentEdit?.target.reference === editing.target.reference && currentEdit.target.sessionId === sessionId) {
          drafts.update(sessionId, { editing: { ...currentEdit, error: error instanceof Error ? error.message : String(error) } }, true);
        }
        const receipt = state.sessionsById[sessionId]?.creationSubmission;
        if (creationRevision !== undefined && receipt?.id === clientMessageId && receipt.status === 'accepted') { drafts.update(sessionId, { pendingSubmission: undefined }, true); updatePrimaryAction(); return; }
        optimisticUserMessages.delete(clientMessageId);
        sessionState.replaceRuntime(sessionId, runtimeTransition.previous);
        const failedDraft = drafts.get(sessionId);
        if (failedDraft.pendingSubmission?.id === clientMessageId && !failedDraft.text) drafts.update(sessionId, { pendingSubmission: { ...failedDraft.pendingSubmission, restored: true } }, true);
        const restoredAttachments = [...submittedAttachments, ...failedDraft.attachments.filter((attachment) => !submittedAttachments.some(({ id }) => id === attachment.id))];
        drafts.update(sessionId, {
          text: failedDraft.text || rawMessage,
          attachments: restoredAttachments,
        }, true);
        if (ownedSessionId === sessionId) {
          state.attachedImages = restoredAttachments;
          if (!elements.promptEl.value) {
            // A capture may have started against the empty post-submit editor.
            // Invalidate its snapshot before restoring the failed submission so
            // a late transcript cannot splice itself into that restored text.
            composerCapture.cancel();
            elements.promptEl.value = rawMessage;
            promptRevision += 1;
          }
          if (contextAttachments.length === 0) contextAttachments = contexts;
          rememberContextAttachments(sessionId);
          renderAttachments();
          updatePrimaryAction();
        } else {
          sessionContextAttachments.set(sessionId, contexts);
        }
        if ((editing || notSubmitted) && sessionId !== state.currentSessionId) return;
        endStreamFollow?.();
        if (notSubmitted) {
          await refreshState().catch(() => {});
          if (sessionId !== state.currentSessionId) return;
          await refreshMessages().catch(() => {});
          if (sessionId !== state.currentSessionId) return;
        }
        // Edit failures already belong to the tab-local draft, not the transcript.
        if (!editing) addMessage("system", error instanceof Error ? error.message : String(error), "error");
      }
    });

    elements.promptEl.addEventListener("keydown", (event) => {
      if (!elements.slashCommandsEl.hidden) {
        const commands = filteredSlashCommands();
        if (event.key === "ArrowDown" && commands.length > 0) {
          event.preventDefault();
          slashCommandSelectedIndex = (slashCommandSelectedIndex + 1) % commands.length;
          renderSlashCommands();
          return;
        }
        if (event.key === "ArrowUp" && commands.length > 0) {
          event.preventDefault();
          slashCommandSelectedIndex = (slashCommandSelectedIndex - 1 + commands.length) % commands.length;
          renderSlashCommands();
          return;
        }
        if (((event.key === "Enter" && !event.metaKey && !event.ctrlKey) || event.key === "Tab") && commands[slashCommandSelectedIndex]) {
          event.preventDefault();
          applySlashCommand(commands[slashCommandSelectedIndex]);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          hideSlashCommands();
          return;
        }
      }

    });

    // focusin fires before every focused child is guaranteed to be reflected by
    // document.activeElement on mobile WebKit. The event itself is authoritative.
    let pageIsUnloading = false;
    window.addEventListener("beforeunload", () => { pageIsUnloading = true; });
    elements.formEl.addEventListener("focusin", (event) => {
      if (event.target instanceof Node && elements.modelControl.contains(event.target)) return;
      applyCompactInactive(false);
      try { sessionStorage.setItem(restoreFocusStorageKey, "true"); } catch { /* ignore */ }
    });
    elements.formEl.addEventListener("focusout", () => window.setTimeout(() => {
      updateCompactInactive();
      if (!pageIsUnloading && !elements.formEl.contains(document.activeElement)) {
        try { sessionStorage.removeItem(restoreFocusStorageKey); } catch { /* ignore */ }
      }
    }, 0));
    elements.promptEl.addEventListener("focus", () => { void maybeRefreshSlashCommands(); });
    elements.promptEl.addEventListener("blur", () => window.setTimeout(hideSlashCommands, 100));
    elements.promptEl.addEventListener("input", () => {
      promptRevision += 1;
      persistDraft();
      updatePrimaryAction();
      updateCompactInactive();
      slashCommandSelectedIndex = 0;
      renderSlashCommands();
      void maybeRefreshSlashCommands();
    });

    const consumeCompactAttachClick = bindCompactInactiveAction(elements.attachButton, elements.formEl, () => {
      elements.imageInput.click();
    });
    elements.attachButton.addEventListener("click", (event) => {
      recordDebugEvent("attachment-picker-open", { compact: elements.formEl.classList.contains("compactInactive") });
      if (consumeCompactAttachClick(event)) return;
      elements.imageInput.click();
    });

    elements.imageInput.addEventListener("change", () => {
      const files = Array.from(elements.imageInput.files || []);
      recordDebugEvent("attachment-picker-change", { files: files.map(({ name, size, type }) => ({ name, size, type })) });
      elements.imageInput.value = "";
      void attachFiles(files);
    });

    let dragDepth = 0;
    elements.formEl.addEventListener("dragenter", (event) => {
      if (!hasDraggedFiles(event)) return;
      event.preventDefault();
      if (answering) return;
      dragDepth += 1;
      setDragOver(true);
    });
    elements.formEl.addEventListener("dragover", (event) => {
      if (!hasDraggedFiles(event)) return;
      event.preventDefault();
      if (answering) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    });
    elements.formEl.addEventListener("dragleave", (event) => {
      if (!hasDraggedFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setDragOver(false);
    });
    elements.formEl.addEventListener("drop", (event) => {
      if (!hasDraggedFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      setDragOver(false);
      if (!answering) void attachFiles(Array.from(event.dataTransfer?.files || []));
    });

    const consumeCompactStopClick = bindCompactInactiveAction(elements.stopButton, elements.formEl, () => {
      void stopStreaming();
    });
    elements.stopButton.addEventListener("click", (event) => {
      if (consumeCompactStopClick(event)) return;
      void stopStreaming();
    });

    elements.queueToggle.addEventListener("click", () => {
      state.queueMode = state.queueMode === "steer" ? "followUp" : "steer";
      updateQueueToggle();
      void persistComposerSettings({ queueMode: state.queueMode });
    });

    elements.expandButton.addEventListener("click", () => {
      setEditorExpanded(!state.editorExpanded);
      focusIfKeyboardFriendly(elements.promptEl);
    });

    if (state.currentSessionId) switchSession(state.currentSessionId);

    let restoreFocus = false;
    try {
      restoreFocus = sessionStorage.getItem(restoreFocusStorageKey) === "true";
      sessionStorage.removeItem(restoreFocusStorageKey);
    } catch { /* ignore */ }

    if (restoreFocus) applyCompactInactive(false);
    else updateCompactInactive();
    // Defer until the browser has completed load-time focus and form-value
    // restoration before deriving compact state from the active draft.
    window.requestAnimationFrame(() => {
      if (restoreFocus) elements.promptEl.focus({ preventScroll: true });
      updateCompactInactive();
    });
  }

  return {
    init,
    addContextAttachment,
    setCaptureContributions: (contributions) => composerCapture.setContributions(contributions, ownedSessionId),
    canDictate: () => !answering && composerCapture.hasContributions(),
    startDictation: (key) => {
      if (answering) return;
      reveal();
      // The capture controls live in the footer, which a compact composer hides.
      applyCompactInactive(false);
      composerCapture.startKey(key);
    },
    canSubmit: () => { updatePrimaryAction(); return !elements.primaryButton.disabled; },
    setAnswering,
    syncCompactState: updateCompactInactive,
    renderAttachments,
    switchSession,
    hasSessionDraft: (sessionId) => {
      const draft = drafts.get(sessionId);
      return Boolean(draft.editing || draft.pendingSubmission || draft.text.trim() || draft.attachments.length || draft.quoteReplies.length
        || sessionContextAttachments.get(sessionId)?.length
        || (sessionId === ownedSessionId && (elements.promptEl.value.trim() || state.attachedImages.length || contextAttachments.length || quoteReplies.hasDrafts())));
    },
    setPromptText,
    stageEdit,
    reveal,
    stopStreaming,
    updatePrimaryAction,
    updateQueueToggle,
    updatePendingQueue,
    trackOptimisticUserMessage,
    discardOptimisticUserMessage,
    handleUserMessage,
  };
}
