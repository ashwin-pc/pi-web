import { assistantParts, messagePresentation, retryGroupPresentation, terminalFailureOwnsFinalAssistantError, transcriptRuntimeState } from "../../server/shared/transcriptPresentation.js";
import { createMessagePresentation, createThinkingPresentation, renderThinkingBody, thinkingBodyCollapses } from "./presentation.js";
import type { ApiHeaders } from "../app/api.js";
import { iconElement, type IconName } from "../app/icons.js";
import { sessionCitationFromHref, type AttachedImage, type Role, type SessionCitation } from "../app/types.js";
import type { MessageDto } from "../../server/session/dto.js";
import type { PromptPresentation } from "../../server/session/promptPresentation.js";
import { promptMessageReportData } from "../../server/shared/customMessageReports.js";
import { attachImageActions } from "../components/imageActions.js";
import type { MarkdownRenderer } from "../markdown/render.js";
import { createActivitySummaries, liveThinkingPreview, setActivityCardMetadata } from "./activitySummary.js";
import { isCompactDensity, isMinimalDensity } from "../app/appearance.js";
import { customMessageReportData, renderCustomMessageReport, type CustomMessageReportData, type CustomMessageReportInput } from "./customMessageReports.js";
import { cleanThinkingText, imageFileName, imagesFromRawContent, messageText, shouldCollapseMessage, stripImagePathNote } from "./content.js";
import { playToolCardEntry, playToolCardStateTransition } from "./entryAnimation.js";
import { fetchSameOriginAttachmentImage } from "./attachmentImageFetch.js";
import { createSessionRefChip, sessionRefsFromDetails } from "../app/sessionRefs.js";
import type { QuoteRepliesController } from "../quotes/quoteReplies.js";
import type { PiWebPanelEvent } from "../extensions.js";
import type { RuntimeErrorPresentation } from "../tools/toolCards.js";
import { createArtifactOwnerRegistry, placeNodes, planRetention, recordOwner, textBlockOwner } from "./artifactOwnerRetention.js";
import { copyTextToClipboard } from "../app/clipboard.js";
import { parseNotices, placeNotices, type SessionNotice } from "./notices.js";
import { createNoticeView } from "./noticeView.js";

export type AddToolHistoryCard = (toolName: string, isError: boolean, result: unknown, args?: Record<string, unknown>) => void;
export type AddPendingToolCard = (toolCallId: string | undefined, toolName: string, args: Record<string, unknown>, startedAt?: string | number | Date) => void;
export type AddRuntimeErrorCard = (presentation: RuntimeErrorPresentation) => HTMLDivElement;
export type MessageActionKind = "edit" | "rerun" | "continue";
export type MessageActionContext = {
  action: MessageActionKind;
  entryId: string;
  parentEntryId?: string;
  role: "user" | "assistant";
  text: string;
};
export type MessageMetadata = {
  entryId?: string;
  parentEntryId?: string;
  copyText?: string;
  timestamp?: string;
  /** Internal identity for prose blocks belonging to one assistant response. */
  responseKey?: string;
};

export type TranscriptTerminalFailure = {
  text: string;
  body: string;
  raw: string;
  /** Known visible retry-group count; absent for a lone projected failure. */
  attempts?: number;
};

export { transcriptRuntimeState } from "../../server/shared/transcriptPresentation.js";
export type { TranscriptIncomplete, TranscriptRuntimeState } from "../../server/shared/transcriptPresentation.js";
import type { TranscriptRuntimeState } from "../../server/shared/transcriptPresentation.js";
import { appTop } from "../app/elements.js";

export type MessageList = {
  addMessage: (role: Role, text: string, extraClass?: string, images?: AttachedImage[], metadata?: MessageMetadata) => HTMLDivElement;
  appendUserMessage: (text: string, images?: AttachedImage[], presentation?: PromptPresentation, metadata?: MessageMetadata) => HTMLDivElement;
  startStreamingText: (contentIndex?: number | string) => void;
  appendStreamingDelta: (delta: string, contentIndex?: number | string) => void;
  endStreamingText: (content?: string, contentIndex?: number | string) => void;
  startStreamingThinking: (contentIndex?: number | string) => void;
  appendStreamingThinkingDelta: (delta: string, contentIndex?: number | string) => void;
  endStreamingThinking: (content?: string, contentIndex?: number | string) => void;
  checkpoint: () => { restore: () => void };
  clear: () => void;
  beginStreamFollow: (options?: { preserveUserIntent?: boolean }) => void;
  endStreamFollow: () => void;
  refreshMessages: (options: {
    sessionId: string;
    headers: ApiHeaders;
    addToolHistoryCard: AddToolHistoryCard;
    addPendingToolCard: AddPendingToolCard;
    addRuntimeErrorCard: AddRuntimeErrorCard;
    clearActiveToolCards: () => void;
    isStreaming?: boolean;
    updateEmptyCwdChooser?: () => void;
    onTranscriptLoaded?: (sessionId: string, messages: MessageDto[]) => void;
    onTranscriptRuntimeState?: (state: TranscriptRuntimeState) => void;
  }) => Promise<void>;
  /** Show what an extension said outside the conversation. Safe to call again for the same notice. */
  addNotice: (notice: SessionNotice, sessionId: string) => void;
  removeNotice: (noticeId: string, sessionId: string) => void;
  resetStreamingAssistant: () => void;
  invalidateRefreshes: () => void;
  reconcileActivity: () => void;
  appendCommittedMessage: (message: MessageDto, options: {
    addToolHistoryCard: AddToolHistoryCard;
    addPendingToolCard: AddPendingToolCard;
    addRuntimeErrorCard: AddRuntimeErrorCard;
    isStreaming?: boolean;
  }) => void;
  scrollToBottom: () => void;
  /** Center, focus, and briefly highlight a normal persisted message. */
  scrollToEntry: (entryId: string) => boolean;
  copyCitation: (reference: SessionCitation) => Promise<void>;
};

function appendAttachedImage(container: HTMLElement, attachment: AttachedImage, apiHeaders?: ApiHeaders, onMissing?: () => void) {
  const mediaType = attachment.mediaType || attachment.mimeType || "application/octet-stream";
  const name = attachment.label || attachment.name || imageFileName(attachment.path, "attachment");
  const item = document.createElement("span");
  item.className = "messageAttachmentPreview";
  item.title = attachment.title ? `${name} · ${attachment.title}` : `${name}${typeof attachment.bytes === "number" ? ` · ${attachment.bytes.toLocaleString()} bytes` : ""}`;

  if (attachment.type === "reference") {
    item.textContent = attachment.reference?.provider === "github" ? "GH" : "REF";
  } else if (mediaType.startsWith("image/") && (attachment.contentUrl || attachment.data)) {
    const image = document.createElement("img");
    image.className = "messageAttachmentImage";
    image.alt = name;
    if (attachment.data) image.src = `data:${mediaType};base64,${attachment.data}`;
    else if (attachment.contentUrl) {
      const request = fetchSameOriginAttachmentImage(attachment.contentUrl, apiHeaders);
      if (!request) {
        item.classList.add("missing");
        item.textContent = "!";
        item.title = `${name} · Unavailable`;
        onMissing?.();
      } else void request
        .then((response) => {
          if (!response.ok) throw new Error("Attachment unavailable");
          return response.blob();
        })
        .then((blob) => {
          const objectUrl = URL.createObjectURL(blob);
          image.src = objectUrl;
        })
        .catch(() => {
          item.classList.add("missing");
          item.textContent = "!";
          item.title = `${name} · Unavailable`;
          onMissing?.();
        });
    }
    item.append(image);
    attachImageActions(image, "thumbnail");
  } else {
    item.textContent = name.includes(".") ? name.split(".").pop()!.slice(0, 3).toUpperCase() : "FILE";
  }
  container.append(item);
}

function rawContent(message: any) {
  return message?.raw?.content ?? message?.content;
}

export type TerminalFailurePresentationOwner = "transcript" | "external";

/** One settled-pass owner for the SAME final assistant's raw error card.
 * External ownership is an explicit component contract, never inferred from an
 * observer callback. All other rows and the counted-group path stay unchanged.
 */
export function externalOwnsFinalAssistantError(
  messages: readonly MessageDto[], index: number, runtimeState: TranscriptRuntimeState,
  owner: TerminalFailurePresentationOwner = "transcript",
  consumer?: (state: TranscriptRuntimeState) => void,
): boolean {
  return owner === "external" && typeof consumer === "function"
    && terminalFailureOwnsFinalAssistantError(messages, index, runtimeState);
}

export function createMessageList(options: {
  /** Switch to a referenced session in place instead of reloading the app. */
  openSession?: (sessionId: string) => void;
  getSessionName?: (sessionId: string) => string | undefined;
  /** Open a Markdown citation; structured session chips keep openSession. */
  openCitation?: (reference: SessionCitation) => void | Promise<void>;
  getSessionId?: () => string;
  citationHref?: (reference: SessionCitation) => string;
  /** Open an extension panel from a transcript deep link. */
  openPanel?: (key: string, initialEvent: PiWebPanelEvent) => void;
  messagesEl: HTMLDivElement;
  markdown: MarkdownRenderer;
  onMessageAction?: (context: MessageActionContext) => void | Promise<void>;
  apiHeaders?: ApiHeaders;
  quoteReplies?: QuoteRepliesController;
  /** Evaluated in the settled render pass. Opt in only while a real recovery
   * renderer can present; observers alone retain raw fallback. Not persisted. */
  terminalFailurePresentationOwner?: () => TerminalFailurePresentationOwner;
}): MessageList {
  const { messagesEl, markdown, onMessageAction, openSession, openCitation, getSessionId = () => "", citationHref, openPanel, apiHeaders, quoteReplies } = options;
  let streamingAssistant: HTMLDivElement | null = null;
  const streamingTextBlocks = new Map<string, HTMLDivElement>();
  const streamingTextContent = new Map<string, string>();
  const streamingTextBodies = new Map<HTMLElement, string>();
  const assistantMessageText = new WeakMap<HTMLDivElement, string>();
  let currentStreamingTextKey = "current";
  let assistantResponseSerial = 0;
  let currentAssistantResponseKey = "";
  let currentStreamingResponseKey = `stream:${assistantResponseSerial}`;
  const streamingThinkingCards = new Map<string, HTMLDivElement>();
  const thinkingCardRawText = new WeakMap<HTMLDivElement, string>();
  let currentStreamingThinkingKey = "current";
  let isStreaming = false;
  let shouldFollowStream = true;
  let programmaticScroll = false;
  // A gesture can arrive before its corresponding scroll event. Keep that
  // pending intent separate from the settled follow state so layout work in
  // between cannot pull the viewport back to the tail.
  let pendingUserScrollIntent = false;
  let pendingUserScrollTop = 0;
  let pendingUserScrollDirection = 0;
  let refreshSerial = 0;
  let mutationSerial = 0;
  // Connected artifact owners are retained, never detached/reparented: moving an
  // iframe resets its browsing context even when its element identity survives.
  let artifactOwners = createArtifactOwnerRegistry(messagesEl);
  let applyingRefresh = false;
  let bulkRendering = false;
  let thinkingSerial = 0;
  const customReportExpansion = new Map<string, boolean>();
  const activity = createActivitySummaries({
    messagesEl, openSession, isStreaming: () => isStreaming,
    onLayout: () => {
      // A layout update must not cancel explicit scroll intent before the
      // browser has physically moved the viewport (e.g. the first wheel event).
      if (!shouldFollowStream) setJumpButtonVisible(true);
      else showJumpButtonIfAwayFromBottom();
    },
  });
  const bottomThreshold = 48;
  const resumeBottomThreshold = bottomThreshold;
  const jumpButtonGap = 16;

  const jumpButton = document.createElement("button");
  jumpButton.type = "button";
  jumpButton.className = "jumpToLatestButton";
  jumpButton.textContent = "Jump to latest";
  jumpButton.setAttribute("aria-label", "Jump to latest message");
  jumpButton.hidden = true;
  document.querySelector(".app")?.append(jumpButton);

  const actionMenu = document.createElement("div");
  actionMenu.className = "messageActionMenu";
  actionMenu.setAttribute("role", "menu");
  actionMenu.hidden = true;
  document.body.append(actionMenu);
  let actionMenuAnchor: HTMLElement | null = null;
  let longPressTimer: number | undefined;
  let suppressNextMessageClick = false;
  const messageActionHandlers = new WeakMap<HTMLButtonElement, () => void>();

  function updateJumpButtonOffset() {
    const composerEl = document.querySelector<HTMLElement>(".composer");
    if (!composerEl) return;
    const composerRect = composerEl.getBoundingClientRect();
    const attachmentsEl = composerEl.querySelector<HTMLElement>(".attachments:not(:empty)");
    const attachmentsRect = attachmentsEl?.getBoundingClientRect();
    const dockTops = ["waitingSessions", "composerSuggestions"].flatMap(id => {
      const node = document.getElementById(id);
      const rect = node?.getBoundingClientRect();
      return rect && rect.height > 0 ? [rect.top] : [];
    });
    const obstructionTop = Math.min(...dockTops, attachmentsRect && attachmentsRect.height > 0
      ? Math.min(composerRect.top, attachmentsRect.top)
      : composerRect.top);
    const bottom = Math.max(jumpButtonGap, window.innerHeight - obstructionTop + jumpButtonGap);
    jumpButton.style.setProperty("--jump-to-latest-bottom", `${Math.ceil(bottom)}px`);
  }

  updateJumpButtonOffset();
  window.addEventListener("resize", updateJumpButtonOffset);
  const composerEl = document.querySelector<HTMLElement>(".composer");
  if (composerEl && "ResizeObserver" in window) {
    const jumpOffsetObserver = new ResizeObserver(updateJumpButtonOffset);
    jumpOffsetObserver.observe(composerEl);
    // Keyboard overlay changes the transcript's content box, not the dock size.
    jumpOffsetObserver.observe(messagesEl);
    composerEl.addEventListener("transitionend", event => {
      if (event.target === composerEl && event.propertyName === "translate") updateJumpButtonOffset();
    });
    const observeDockRows = () => {
      for (const id of ["waitingSessions", "composerSuggestions"]) {
        const node = document.getElementById(id);
        if (node) jumpOffsetObserver.observe(node);
      }
    };
    observeDockRows();
    // Dock rows can be created after the transcript. Observe their sizes, not
    // transcript/editor mutations throughout the app's entire subtree.
    new MutationObserver(() => {
      observeDockRows();
      updateJumpButtonOffset();
    }).observe(composerEl.parentElement!, { childList: true });
    const attachmentsEl = composerEl.querySelector<HTMLElement>(".attachments");
    if (attachmentsEl) jumpOffsetObserver.observe(attachmentsEl);
  }

  function invalidatePendingRefreshes() {
    if (!applyingRefresh) mutationSerial++;
  }

  function invalidateExternalRefreshes() {
    mutationSerial++;
  }

  function distanceFromBottom() {
    return Math.max(0, messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight);
  }

  function isNearBottom() {
    return distanceFromBottom() <= bottomThreshold;
  }

  function isAtBottom() {
    return distanceFromBottom() <= resumeBottomThreshold;
  }

  function setJumpButtonVisible(visible: boolean) {
    jumpButton.hidden = !visible;
  }

  function showJumpButtonIfAwayFromBottom() {
    if (isAtBottom()) {
      setJumpButtonVisible(false);
      return false;
    }
    setJumpButtonVisible(true);
    return true;
  }

  function forceScrollToBottom() {
    programmaticScroll = true;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    window.setTimeout(() => {
      programmaticScroll = false;
    }, 0);
  }

  function scrollToBottom() {
    if (bulkRendering) return;
    if (!shouldFollowStream) {
      if (isAtBottom() && !pendingUserScrollIntent) {
        shouldFollowStream = true;
        setJumpButtonVisible(false);
      } else {
        setJumpButtonVisible(true);
      }
      return;
    }
    forceScrollToBottom();
    setJumpButtonVisible(false);
  }

  function scrollToEntry(entryId: string) {
    const target = Array.from(messagesEl.querySelectorAll<HTMLDivElement>(".message[data-entry-id]"))
      .find((message) => message.dataset.entryId === entryId);
    if (!target) return false;
    shouldFollowStream = false;
    pendingUserScrollIntent = false;
    target.scrollIntoView({ block: "center", inline: "nearest" });
    target.tabIndex = -1;
    target.classList.add("sessionCitationTarget");
    target.focus({ preventScroll: true });
    window.setTimeout(() => target.isConnected && target.classList.remove("sessionCitationTarget"), 1_200);
    setJumpButtonVisible(!isAtBottom());
    return true;
  }

  function beginStreamFollow(options: { preserveUserIntent?: boolean } = {}) {
    const keepPaused = options.preserveUserIntent && isStreaming && pendingUserScrollIntent && !shouldFollowStream;
    invalidatePendingRefreshes();
    currentStreamingResponseKey = `stream:${++assistantResponseSerial}`;
    currentAssistantResponseKey = currentStreamingResponseKey;
    isStreaming = true;
    if (keepPaused) {
      activity.schedule();
      setJumpButtonVisible(true);
      return;
    }
    shouldFollowStream = true;
    pendingUserScrollIntent = false;
    activity.schedule();
    forceScrollToBottom();
    setJumpButtonVisible(false);
  }

  function endStreamFollow() {
    isStreaming = false;
    activity.schedule();
    // A wheel/key intent can arrive before the browser physically moves the
    // viewport. Settlement must not erase that explicit intent merely because
    // layout still reports the old bottom position.
    if (!shouldFollowStream) setJumpButtonVisible(true);
    else if (isAtBottom()) setJumpButtonVisible(false);
  }

  function userScrollDirection(event: Event) {
    if (event instanceof WheelEvent) return Math.sign(event.deltaY);
    if (!(event instanceof KeyboardEvent)) return 0;
    if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) return -1;
    if (["ArrowDown", "PageDown", "End"].includes(event.key) || event.key === " ") return 1;
    return 0;
  }

  function pauseStreamFollow(event: Event) {
    // Wheel/key/pointer input is explicit user intent even when it arrives in
    // the same task as our automatic scroll. The ownership flag filters scroll
    // events, not input; ignoring input here can keep dragging users to bottom.
    const direction = userScrollDirection(event);
    const canScroll = messagesEl.scrollHeight > messagesEl.clientHeight + 1;
    const atPhysicalBottom = distanceFromBottom() <= 1;
    const canMove = canScroll
      && !(direction < 0 && messagesEl.scrollTop <= 1)
      && !(direction > 0 && atPhysicalBottom);
    // A no-op gesture at an edge must not leave stale intent behind.
    if ((!canMove && direction !== 0) || !canScroll) {
      pendingUserScrollIntent = false;
      if (atPhysicalBottom) {
        shouldFollowStream = true;
        setJumpButtonVisible(false);
      }
      return;
    }
    pendingUserScrollIntent = true;
    pendingUserScrollTop = messagesEl.scrollTop;
    pendingUserScrollDirection = direction;
    if (!isStreaming) return;
    shouldFollowStream = false;
    setJumpButtonVisible(true);
  }

  messagesEl.addEventListener("click", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!anchor || !messagesEl.contains(anchor) || event.defaultPrevented) return;
    const href = anchor.getAttribute("href")?.trim() || "";
    if (anchor.dataset.sessionCitation) {
      const reference = sessionCitationFromHref(href);
      if (!reference || !openCitation || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      void Promise.resolve(openCitation(reference));
      return;
    }
    if (!href.startsWith("#panel:")) return;
    event.preventDefault();
    const target = href.slice("#panel:".length);
    const separator = target.indexOf(":");
    const key = (separator < 0 ? target : target.slice(0, separator)).trim();
    const query = separator < 0 ? "" : target.slice(separator + 1);
    if (!key || key.length > 80 || query.length > 8_192) return;
    const params = new URLSearchParams(query);
    if (Array.from(params).length > 64) return;
    const payload = Object.fromEntries(params);
    openPanel?.(key, { action: "deep-link", payload });
  });
  function settlePointerIntent() {
    if (!pendingUserScrollIntent || Math.abs(messagesEl.scrollTop - pendingUserScrollTop) > 1) return;
    pendingUserScrollIntent = false;
    if (isAtBottom()) {
      shouldFollowStream = true;
      setJumpButtonVisible(false);
    }
  }

  messagesEl.addEventListener("wheel", pauseStreamFollow, { passive: true });
  messagesEl.addEventListener("touchstart", pauseStreamFollow, { passive: true });
  messagesEl.addEventListener("touchend", settlePointerIntent, { passive: true });
  messagesEl.addEventListener("touchcancel", settlePointerIntent, { passive: true });
  messagesEl.addEventListener("pointerdown", pauseStreamFollow);
  messagesEl.addEventListener("pointerup", settlePointerIntent);
  messagesEl.addEventListener("pointercancel", settlePointerIntent);
  messagesEl.addEventListener("keydown", (event) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) pauseStreamFollow(event);
  });
  messagesEl.addEventListener("scroll", () => {
    if (!actionMenu.hidden) closeActionMenu();
    if (programmaticScroll) return;
    // Ignore layout/anchoring events until the viewport has moved in the
    // gesture's direction. Once it has, the settled position is authoritative.
    if (pendingUserScrollIntent) {
      const delta = messagesEl.scrollTop - pendingUserScrollTop;
      if (Math.abs(delta) <= 1 || (pendingUserScrollDirection !== 0 && Math.sign(delta) !== pendingUserScrollDirection)) return;
      if (!isAtBottom()) {
        if (pendingUserScrollDirection === 0) pendingUserScrollDirection = Math.sign(delta);
        // The gesture moved away. Pause now, but retain its intent so a later
        // layout/anchoring event at the bottom cannot silently resume follow.
        shouldFollowStream = false;
        setJumpButtonVisible(true);
        return;
      }
      // Upward intent can coincide with anchoring that changes scrollTop while
      // remaining at the bottom; only return/toward-bottom intent may resume.
      if (pendingUserScrollDirection < 0) return;
      pendingUserScrollIntent = false;
    }
    if (isAtBottom()) {
      shouldFollowStream = true;
      setJumpButtonVisible(false);
      return;
    }
    if (shouldFollowStream && !isNearBottom()) {
      shouldFollowStream = false;
      setJumpButtonVisible(true);
    }
  }, { passive: true });
  jumpButton.addEventListener("click", () => {
    shouldFollowStream = true;
    pendingUserScrollIntent = false;
    forceScrollToBottom();
    setJumpButtonVisible(false);
  });

  function isMobileActionMenuEnabled() {
    return window.matchMedia("(max-width: 700px), (pointer: coarse)").matches;
  }

  function cancelLongPress() {
    if (longPressTimer !== undefined) {
      window.clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
  }

  function closeActionMenu() {
    actionMenu.hidden = true;
    actionMenu.textContent = "";
    actionMenuAnchor = null;
  }

  function positionActionMenu(anchor: HTMLElement, clientX?: number) {
    const anchorRect = anchor.getBoundingClientRect();
    const menuRect = actionMenu.getBoundingClientRect();
    const safeGap = 8;
    const centerX = typeof clientX === "number" ? clientX : anchorRect.left + anchorRect.width / 2;
    const left = Math.min(
      window.innerWidth - menuRect.width - safeGap,
      Math.max(safeGap, centerX - menuRect.width / 2),
    );
    // Above the message when there is room below the app's top edge, else below it.
    const highest = appTop() + safeGap;
    let top = anchorRect.top - menuRect.height - safeGap;
    if (top < highest) top = Math.min(window.innerHeight - menuRect.height - safeGap, anchorRect.bottom + safeGap);
    actionMenu.style.left = `${Math.round(Math.max(safeGap, left))}px`;
    actionMenu.style.top = `${Math.round(Math.max(highest, top))}px`;
  }

  function showActionMenu(anchor: HTMLElement, actions: HTMLElement, clientX?: number) {
    const buttons = Array.from(actions.querySelectorAll<HTMLButtonElement>(".messageActionButton"));
    if (buttons.length === 0) return;
    cancelLongPress();
    actionMenu.textContent = "";
    actionMenuAnchor = anchor;
    for (const sourceButton of buttons) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "messageActionMenuItem";
      item.setAttribute("role", "menuitem");
      item.textContent = sourceButton.dataset.menuLabel || sourceButton.title || sourceButton.getAttribute("aria-label") || "Action";
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        const handler = messageActionHandlers.get(sourceButton);
        closeActionMenu();
        handler?.();
      });
      actionMenu.append(item);
    }
    actionMenu.hidden = false;
    positionActionMenu(anchor, clientX);
  }

  function isInteractiveMessageTarget(target: EventTarget | null) {
    // Element, not HTMLElement: a press on an icon lands on its SVG path.
    return target instanceof Element && Boolean(target.closest("button, a, input, textarea, select, summary, .imageFrame, .imageActions, .messageActions, .messageActionMenu"));
  }

  function hasTextSelectionInMessage(messageEl: HTMLElement) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      const start = range.startContainer;
      const end = range.endContainer;
      if (messageEl.contains(start) || messageEl.contains(end) || range.intersectsNode(messageEl)) return true;
    }
    return false;
  }

  document.addEventListener("pointerdown", (event) => {
    if (actionMenu.hidden) return;
    const target = event.target;
    if (target instanceof Node && (actionMenu.contains(target) || actionMenuAnchor?.contains(target))) return;
    closeActionMenu();
  }, true);
  window.addEventListener("resize", closeActionMenu);

  function copyCitation(reference: SessionCitation) {
    if (!citationHref) return Promise.reject(new Error("Citation copying is unavailable"));
    return copyTextToClipboard(citationHref(reference));
  }

  function renderMessageActionIcon(button: HTMLButtonElement, icon: IconName, title: string) {
    button.textContent = "";
    button.append(iconElement(icon));
    button.title = title;
    button.setAttribute("aria-label", title);
  }

  function flashActionButton(button: HTMLButtonElement, icon: IconName, title: string) {
    renderMessageActionIcon(button, icon, title);
    window.setTimeout(() => {
      const defaultIcon = button.dataset.defaultIcon as IconName | undefined;
      const defaultTitle = button.dataset.defaultTitle;
      if (button.isConnected && defaultIcon && defaultTitle) renderMessageActionIcon(button, defaultIcon, defaultTitle);
    }, 1200);
  }

  function appendMessageActionButton(actions: HTMLElement, icon: IconName, title: string, menuLabel: string, onClick: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "messageActionButton";
    button.dataset.defaultIcon = icon;
    button.dataset.defaultTitle = title;
    button.dataset.menuLabel = menuLabel;
    renderMessageActionIcon(button, icon, title);
    messageActionHandlers.set(button, onClick);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick();
    });
    actions.append(button);
    return button;
  }

  function bindMobileActionMenu(messageEl: HTMLDivElement, actions: HTMLElement) {
    let startX = 0;
    let startY = 0;
    const moveThreshold = 10;
    const longPressMs = 520;

    messageEl.addEventListener("pointerdown", (event) => {
      if (!isMobileActionMenuEnabled() || event.button !== 0 || !event.isPrimary || isInteractiveMessageTarget(event.target)) return;
      closeActionMenu();
      startX = event.clientX;
      startY = event.clientY;
      cancelLongPress();
      longPressTimer = window.setTimeout(() => {
        longPressTimer = undefined;
        if (hasTextSelectionInMessage(messageEl)) return;
        suppressNextMessageClick = true;
        showActionMenu(messageEl, actions, startX);
        navigator.vibrate?.(8);
      }, longPressMs);
    });
    messageEl.addEventListener("pointermove", (event) => {
      if (longPressTimer === undefined) return;
      if (Math.abs(event.clientX - startX) > moveThreshold || Math.abs(event.clientY - startY) > moveThreshold) cancelLongPress();
    });
    messageEl.addEventListener("pointerup", cancelLongPress);
    messageEl.addEventListener("pointercancel", cancelLongPress);
    messageEl.addEventListener("click", (event) => {
      if (!suppressNextMessageClick) return;
      suppressNextMessageClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    messageEl.addEventListener("contextmenu", (event) => {
      if (!isMobileActionMenuEnabled() || isInteractiveMessageTarget(event.target) || hasTextSelectionInMessage(messageEl)) return;
      event.preventDefault();
      showActionMenu(messageEl, actions, event.clientX || undefined);
    });
  }

  function appendMessageActions(messageEl: HTMLDivElement, role: Role, body: HTMLElement, copyText: string, metadata: MessageMetadata) {
    if (role !== "user" && role !== "assistant") return;

    const actions = document.createElement("div");
    actions.className = "messageActions";

    const actionText = () => copyText || body.textContent || "";
    const entryId = metadata.entryId?.trim();
    if (entryId) messageEl.dataset.entryId = entryId;
    if (entryId && onMessageAction) {
      const runAction = (action: MessageActionKind) => {
        void onMessageAction({ action, entryId, parentEntryId: metadata.parentEntryId?.trim(), role, text: actionText() });
      };
      if (role === "user") {
        appendMessageActionButton(actions, "square-pen", "Edit message from here", "Edit", () => runAction("edit"));
        appendMessageActionButton(actions, "rotate-ccw", "Rerun message from here", "Rerun", () => runAction("rerun"));
      } else {
        appendMessageActionButton(actions, "corner-down-right", "Continue from this assistant message", "Continue", () => runAction("continue"));
      }
    }

    const copyButton = appendMessageActionButton(actions, "copy", `Copy ${role} message`, "Copy", () => {
      const textToCopy = actionText();
      void copyTextToClipboard(textToCopy).then(
        () => flashActionButton(copyButton, "check", "Copied"),
        () => flashActionButton(copyButton, "x", "Copy failed"),
      );
    });
    const sessionId = getSessionId().trim();
    if (entryId && sessionId && citationHref) {
      const copyLinkButton = appendMessageActionButton(actions, "copy", "Copy link to this message", "Copy link", () => {
        void copyCitation({ sessionId, entryId }).then(
          () => flashActionButton(copyLinkButton, "check", "Copied link"),
          () => flashActionButton(copyLinkButton, "x", "Copy failed"),
        );
      });
    }

    messageEl.append(actions);
    bindMobileActionMenu(messageEl, actions);
  }

  function reconcileAssistantMessageCollapse() {
    const prose = Array.from(messagesEl.querySelectorAll<HTMLDivElement>(".message.assistant"));
    const latestResponseKey = prose.at(-1)?.dataset.assistantResponseKey;
    for (const message of prose) {
      if (!message.classList.contains("collapsible") || message.dataset.collapsePreference) continue;
      const latest = Boolean(latestResponseKey && message.dataset.assistantResponseKey === latestResponseKey);
      message.classList.toggle("collapsed", !latest);
      const toggle = message.querySelector<HTMLButtonElement>(".messageToggle");
      if (toggle) toggle.textContent = latest ? "Show less" : "Show more";
      if (latest && !bulkRendering) {
        const body = message.querySelector<HTMLElement>(":scope > .body");
        const text = assistantMessageText.get(message) || "";
        if (body && text && !streamingTextBodies.has(body) && !body.dataset.markdownRendered) {
          markdown.unobserve(body);
          markdown.renderAssistantMarkdown(body, text);
        }
      }
    }
  }

  function appendMessageCollapseToggle(div: HTMLDivElement, role: Role, body: HTMLElement) {
    if (div.querySelector(":scope > .messageToggle")) return;
    div.classList.add("collapsible");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "messageToggle";
    toggle.textContent = div.classList.contains("collapsed") ? "Show more" : "Show less";
    toggle.addEventListener("click", () => {
      const collapsed = div.classList.toggle("collapsed");
      div.dataset.collapsePreference = collapsed ? "collapsed" : "expanded";
      const text = assistantMessageText.get(div) || "";
      if (!collapsed && role === "assistant" && text && !body.dataset.markdownRendered) {
        markdown.unobserve(body);
        markdown.renderAssistantMarkdown(body, text);
      }
      toggle.textContent = collapsed ? "Show more" : "Show less";
    });
    div.insertBefore(toggle, div.querySelector(":scope > .messageActions"));
  }

  function assignAssistantResponseKey(div: HTMLElement, entryId?: string, preferred?: string) {
    currentAssistantResponseKey = preferred || currentAssistantResponseKey || entryId || `message:${++assistantResponseSerial}`;
    div.dataset.assistantResponseKey = currentAssistantResponseKey;
  }

  function addMessage(role: Role, text: string, extraClass = "", images: AttachedImage[] = [], metadata: MessageMetadata = {}) {
    invalidatePendingRefreshes();
    const entryId = metadata.entryId?.trim();
    const { element: div, body } = createMessagePresentation(role, extraClass, entryId);
    if (role === "user") currentAssistantResponseKey = "";
    if (role === "assistant") {
      assignAssistantResponseKey(div, entryId, metadata.responseKey);
    }
    const collapsible = shouldCollapseMessage(text);
    div.className = `message ${role} ${extraClass}${collapsible ? ` collapsible${role === "assistant" ? "" : " collapsed"}` : ""}`.trim();
    if (role === "assistant") assistantMessageText.set(div, text);
    const renderedQuoteReplies = role === "user" && quoteReplies?.renderSubmittedMessage(body, text, images);
    const standardAttachments = images.filter((attachment) => attachment.type !== "quote-reply");
    const renderUserText = (container: HTMLElement, value: string) => {
      container.textContent = value;
      if (/\]\(\s*#panel:/i.test(value)) markdown.renderAssistantMarkdown(container, value);
    };
    if (renderedQuoteReplies) {
      // Structured quote prompts render as a compact linked-excerpt summary.
    } else if (role === "user" && images.length > 0) {
      const cleanText = stripImagePathNote(text);
      if (cleanText) {
        const textNode = document.createElement("span");
        textNode.className = "messageText";
        renderUserText(textNode, cleanText);
        body.append(textNode);
      }
    } else if (role === "assistant" && text) {
      body.textContent = text;
      if (collapsible) markdown.queueAssistantMarkdownRender(body, text);
      else markdown.renderAssistantMarkdown(body, text);
    } else if (role === "user") {
      renderUserText(body, text || "");
    } else {
      body.textContent = text || "";
    }

    div.append(body);

    if (role === "user") {
      const baseline = document.createElement("div");
      baseline.className = `messageAttachmentBaseline${standardAttachments.length ? "" : " messageAttachmentBaseline--timeOnly"}`;
      if (standardAttachments.length) div.classList.add("hasAttachments");
      if (standardAttachments.length) {
        const summary = document.createElement("button");
        summary.type = "button";
        summary.className = "messageAttachmentSummary";
        summary.setAttribute("aria-expanded", "false");
        const previews = document.createElement("span");
        previews.className = "messageAttachmentConstellation";
        const popover = document.createElement("div");
        popover.className = "messageAttachmentPopover";
        popover.hidden = true;
        const missingRows = new Map<number, HTMLElement>();
        standardAttachments.forEach((attachment, index) => {
          const row = document.createElement("div");
          row.className = "messageAttachmentRow";
          const name = document.createElement("span");
          name.className = "messageAttachmentName";
          name.textContent = attachment.name || imageFileName(attachment.path, "attachment");
          const info = document.createElement("span");
          info.className = "messageAttachmentInfo";
          info.textContent = `${attachment.mediaType || attachment.mimeType || "file"}${typeof attachment.bytes === "number" ? ` · ${attachment.bytes.toLocaleString()} bytes` : ""}`;
          row.append(name, info);
          missingRows.set(index, row);
          popover.append(row);
        });
        standardAttachments.slice(0, 3).forEach((attachment, index) => appendAttachedImage(previews, attachment, apiHeaders, () => {
          const row = missingRows.get(index);
          if (!row || row.classList.contains("missing")) return;
          row.classList.add("missing");
          const unavailable = document.createElement("span");
          unavailable.className = "messageAttachmentUnavailable";
          unavailable.textContent = "Unavailable";
          row.append(unavailable);
          summary.classList.add("hasMissing");
        }));
        const label = document.createElement("span");
        label.className = "messageAttachmentCount";
        label.textContent = `${standardAttachments.length} attached`;
        summary.append(label);
        summary.addEventListener("click", (event) => {
          event.stopPropagation();
          popover.hidden = !popover.hidden;
          summary.setAttribute("aria-expanded", String(!popover.hidden));
        });
        baseline.append(previews, summary, popover);
      }
      const time = document.createElement("time");
      const timestamp = metadata.timestamp ? new Date(metadata.timestamp) : new Date();
      time.className = "messageTimestamp";
      time.dateTime = Number.isNaN(timestamp.valueOf()) ? "" : timestamp.toISOString();
      time.textContent = `You · ${Number.isNaN(timestamp.valueOf()) ? "now" : timestamp.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
      baseline.append(time);
      div.append(baseline);
    }

    if (collapsible) appendMessageCollapseToggle(div, role, body);

    appendMessageActions(div, role, body, metadata.copyText ?? text, metadata);
    messagesEl.append(div);
    reconcileAssistantMessageCollapse();
    activity.schedule();
    scrollToBottom();
    return div;
  }

  function thinkingWordCount(text: string) {
    return text.split(/\s+/).filter(Boolean).length;
  }

  // ── Custom (extension-injected) message cards ───────────────────────────
  // pi custom messages reach the LLM as user messages; here they render as a
  // distinct notification card. `details` may carry structured session
  // references (e.g. spawned workers) which render as link chips.

  function prettyCustomType(customType: string) {
    const text = (customType || "notification").replace(/[-_]+/g, " ").trim();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function addCustomMessageCard(message: CustomMessageReportInput & { entryId?: string }, preparedReport?: CustomMessageReportData) {
    invalidatePendingRefreshes();
    const text = String(message.text || "").trim();
    const raw = message.raw && typeof message.raw === "object" ? message.raw as Record<string, unknown> : {};
    const customType = message.customType || (typeof raw.customType === "string" ? raw.customType : "");
    const details = message.details ?? raw.details;
    const sessionRefs = preparedReport?.refs ?? sessionRefsFromDetails(details);
    const reportData = preparedReport ?? customMessageReportData(message);
    // Nothing to show: upstream drops text-less custom messages, so do not
    // leave an empty bordered strip in the conversation.
    if (!text && sessionRefs.length === 0) return undefined;

    // Realtime projection can briefly emit a details-only copy of a custom
    // worker event after its complete transcript entry has already rendered.
    // Avoid leaving a duplicate, empty bordered strip in the conversation.
    if (!text && sessionRefs.length) {
      const refIds = new Set(sessionRefs.map((ref) => ref.sessionId));
      const existing = Array.from(messagesEl.querySelectorAll<HTMLDivElement>(".customCard"))
        .find((card) => (card.dataset.sessionRefs || "").split(",").some((id) => refIds.has(id)));
      if (existing) return existing;
    }

    if (isMinimalDensity() || reportData?.badge || reportData?.layout === "brief") {
      const key = message.entryId || `${customType}:${text}`;
      const report = renderCustomMessageReport(message, {
        markdown, data: reportData, openSession, getSessionName: options.getSessionName, entryId: key, expanded: customReportExpansion.get(key),
        onExpandedChange: (id, expanded) => {
          if (id) customReportExpansion.set(id, expanded);
          while (customReportExpansion.size > 500) customReportExpansion.delete(customReportExpansion.keys().next().value!);
        },
      });
      if (!report) return undefined;
      messagesEl.append(report);
      activity.schedule();
      scrollToBottom();
      return report;
    }

    const div = document.createElement("div");
    div.dataset.sessionRefs = sessionRefs.map((ref) => ref.sessionId).join(",");
    const collapsible = shouldCollapseMessage(text);
    // Keep the `custom--<type>` styling hook that plain custom messages expose,
    // so extension-specific CSS and selectors keep working on the card form.
    const typeClass = customType.replace(/[^a-zA-Z0-9_-]+/g, "-");
    div.className = `message custom customCard${typeClass ? ` custom--${typeClass}` : ""}${collapsible ? " collapsible collapsed" : ""}${message.isError ? " error" : ""}`;

    const header = document.createElement("div");
    header.className = "customCardHeader";
    header.append(iconElement("bell"));
    const label = document.createElement("span");
    label.className = "customCardLabel";
    label.textContent = prettyCustomType(customType);
    label.title = customType ? `Injected by extension (${customType})` : "Injected by extension";
    header.append(label);

    for (const ref of sessionRefs) {
      header.append(createSessionRefChip(ref, { openSession }));
    }
    div.append(header);

    const body = document.createElement("div");
    body.className = "body";
    body.textContent = text;
    if (text) markdown.renderAssistantMarkdown(body, text);
    div.append(body);

    if (collapsible) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "messageToggle";
      toggle.textContent = "Show more";
      toggle.addEventListener("click", () => {
        const collapsed = div.classList.toggle("collapsed");
        toggle.textContent = collapsed ? "Show more" : "Show less";
      });
      div.append(toggle);
    }
    messagesEl.append(div);
    activity.schedule();
    scrollToBottom();
    return div;
  }

  function updateThinkingCardText(card: HTMLDivElement, text: string, streaming = false) {
    thinkingCardRawText.set(card, text);
    const displayText = cleanThinkingText(text);
    card.classList.toggle("toolCard--thinkingEmpty", !displayText.trim());
    const body = card.querySelector<HTMLElement>(".toolCardBody");
    const subtitle = card.querySelector<HTMLElement>(".toolCardSubtitle");
    if (body) {
      renderThinkingBody(body, displayText);
      if (!streaming && thinkingBodyCollapses(text)) body.classList.add("collapsed");
      // A clipped body always needs a way to open it, also when it was clipped
      // only after streaming ended and the card was built without a toggle.
      if (body.classList.contains("collapsed")) ensureThinkingCollapseToggle(card, body);
    }
    if (subtitle) {
      const words = thinkingWordCount(displayText);
      if (streaming && isMinimalDensity()) {
        subtitle.classList.add("thinkingLivePreview");
        let tail = subtitle.firstElementChild as HTMLSpanElement | null;
        if (!tail) {
          tail = document.createElement("span");
          subtitle.replaceChildren(tail);
        }
        tail.textContent = liveThinkingPreview(displayText) || "Thinking…";
        // Right-aligned overflow keeps the latest words visible at every update.
        tail.getAnimations?.().forEach(animation => animation.cancel());
        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          tail.animate?.([{ transform: "translateX(14px)", opacity: 0.7 }, { transform: "translateX(0)", opacity: 1 }], { duration: 180, easing: "ease-out" });
        }
      } else {
        subtitle.classList.remove("thinkingLivePreview");
        subtitle.textContent = streaming ? words > 0 ? `${words.toLocaleString()} words · streaming` : "streaming" : `${words.toLocaleString()} words`;
      }
    }
  }

  function updateThinkingCompactToggle(toggle: HTMLButtonElement, collapsed: boolean) {
    toggle.textContent = "";
    toggle.setAttribute("aria-label", collapsed ? "Show thinking" : "Hide thinking");
    toggle.title = collapsed ? "Show thinking" : "Hide thinking";
    toggle.setAttribute("aria-expanded", String(!collapsed));
  }

  function setThinkingCompactCollapsed(card: HTMLDivElement, collapsed: boolean) {
    card.classList.toggle("toolCard--compactCollapsed", collapsed);
    const toggle = card.querySelector<HTMLButtonElement>(".toolCardExpandToggle");
    if (toggle) updateThinkingCompactToggle(toggle, collapsed);
  }

  function setThinkingBodyCollapsed(body: HTMLElement, toggle: HTMLButtonElement, collapsed: boolean) {
    body.classList.toggle("collapsed", collapsed);
    updateThinkingCompactToggle(toggle, collapsed);
  }

  function ensureThinkingCollapseToggle(card: HTMLDivElement, body: HTMLElement) {
    const existing = card.querySelector<HTMLButtonElement>(":scope > .toolCardCollapseToggle");
    if (existing) {
      setThinkingBodyCollapsed(body, existing, body.classList.contains("collapsed"));
      return;
    }
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "toolCardCollapseToggle";
    setThinkingBodyCollapsed(body, toggle, true);
    body.addEventListener("click", () => setThinkingBodyCollapsed(body, toggle, !body.classList.contains("collapsed")));
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      setThinkingBodyCollapsed(body, toggle, !body.classList.contains("collapsed"));
    });
    card.append(toggle);
  }

  function addThinkingCard(text: string, streaming = false) {
    invalidatePendingRefreshes();
    const { element: card, header, body, toggle } = createThinkingPresentation(text, streaming);
    const expandToggle = toggle!;
    setActivityCardMetadata(card, { key: `thinking:${thinkingSerial++}` });
    updateThinkingCompactToggle(expandToggle, true);
    expandToggle.addEventListener("click", (event) => {
      event.stopPropagation();
      setThinkingCompactCollapsed(card, !card.classList.contains("toolCard--compactCollapsed"));
    });

    header.addEventListener("click", (event) => {
      const target = event.target instanceof HTMLElement ? event.target : undefined;
      if (!isCompactDensity() || target?.closest("button, a, input, summary")) return;
      setThinkingCompactCollapsed(card, !card.classList.contains("toolCard--compactCollapsed"));
    });

    updateThinkingCardText(card, text, streaming);

    messagesEl.append(card);
    activity.schedule();
    scrollToBottom();
    if (streaming) playToolCardEntry(card);
    return card;
  }

  function clearStreamingText(flush = false) {
    const hadStreamingText = streamingTextBodies.size > 0;
    for (const [body, text] of streamingTextBodies) {
      if (flush) markdown.finalizeStreamingAssistantMarkdown(body, text);
      else markdown.cancelStreamingAssistantMarkdown(body);
    }
    streamingTextBodies.clear();
    streamingTextBlocks.clear();
    streamingTextContent.clear();
    currentStreamingTextKey = "current";
    if (flush && hadStreamingText) scrollToBottom();
  }

  function clearInternal(invalidate = true, retained = new Set<HTMLElement>(), appendSessionId?: string) {
    if (invalidate) invalidatePendingRefreshes();
    if (appendSessionId) quoteReplies?.retainTranscriptSources(appendSessionId, retained);
    else quoteReplies?.clear(retained);
    clearStreamingText();
    for (const child of Array.from(messagesEl.children)) {
      if (!retained.has(child as HTMLElement)) child.remove();
    }
    if (invalidate) artifactOwners = createArtifactOwnerRegistry(messagesEl);
    thinkingSerial = 0;
    currentAssistantResponseKey = "";
    streamingAssistant = null;
    streamingThinkingCards.clear();
    currentStreamingThinkingKey = "current";
    setJumpButtonVisible(false);
  }

  const noticeView = createNoticeView({
    messagesEl,
    headers: apiHeaders,
    currentSessionId: getSessionId,
    onAppended: () => { activity.schedule(); scrollToBottom(); },
    onError: (message) => addMessage("system", message, "error"),
  });

  function checkpoint() {
    invalidatePendingRefreshes();
    const nodes = Array.from(messagesEl.childNodes);
    const scrollTop = messagesEl.scrollTop;
    const scalars = { streamingAssistant, currentStreamingTextKey, currentAssistantResponseKey, currentStreamingResponseKey, currentStreamingThinkingKey, thinkingSerial, isStreaming, shouldFollowStream };
    const saveMap = <K, V>(map: Map<K, V>) => {
      const entries = new Map(map);
      return () => { map.clear(); entries.forEach((value, key) => map.set(key, value)); };
    };
    const restoreMaps = [saveMap(streamingTextBlocks), saveMap(streamingTextContent), saveMap(streamingTextBodies), saveMap(streamingThinkingCards), saveMap(customReportExpansion)];
    const quotes = quoteReplies?.checkpoint();
    return { restore() {
      clear();
      messagesEl.replaceChildren(...nodes);
      ({ streamingAssistant, currentStreamingTextKey, currentAssistantResponseKey, currentStreamingResponseKey, currentStreamingThinkingKey, thinkingSerial, isStreaming, shouldFollowStream } = scalars);
      restoreMaps.forEach((restore) => restore());
      quotes?.restore();
      messagesEl.scrollTop = scrollTop;
      activity.schedule();
    } };
  }

  function clear() {
    activity.reset();
    customReportExpansion.clear();
    clearInternal(true);
  }

  function resetStreamingAssistant() {
    streamingAssistant = null;
    // Unlike a transcript clear, a runtime boundary must not discard a final
    // provider prefix when text_end was omitted.
    clearStreamingText(true);
    streamingThinkingCards.clear();
    currentStreamingThinkingKey = "current";
  }

  function textKey(contentIndex?: number | string) {
    return contentIndex === undefined || contentIndex === null ? currentStreamingTextKey : String(contentIndex);
  }

  function createStreamingTextBlock(key: string) {
    invalidatePendingRefreshes();
    // Each indexed text part is a distinct persisted transcript part. Sharing
    // one body lets independent buffers overwrite each other.
    streamingAssistant = addMessage("assistant", "", "", [], { responseKey: currentStreamingResponseKey });
    streamingTextBlocks.set(key, streamingAssistant);
    streamingTextContent.set(key, "");
    return streamingAssistant;
  }

  function startStreamingText(contentIndex?: number | string) {
    const key = textKey(contentIndex);
    currentStreamingTextKey = key;
    if (!streamingTextBlocks.get(key)?.isConnected) createStreamingTextBlock(key);
  }

  function appendStreamingDelta(delta: string, contentIndex?: number | string) {
    invalidatePendingRefreshes();
    const key = textKey(contentIndex);
    currentStreamingTextKey = key;
    let card = streamingTextBlocks.get(key);
    if (!card?.isConnected || messagesEl.lastElementChild !== card) card = createStreamingTextBlock(key);
    const text = `${streamingTextContent.get(key) || ""}${delta || ""}`;
    streamingTextContent.set(key, text);
    assistantMessageText.set(card, text);
    const body = card.querySelector<HTMLElement>(".body");
    if (body) {
      if (shouldCollapseMessage(text)) appendMessageCollapseToggle(card, "assistant", body);
      streamingTextBodies.set(body, text);
      reconcileAssistantMessageCollapse();
      markdown.queueStreamingAssistantMarkdown(body, text, scrollToBottom);
    }
  }

  function endStreamingText(content?: string, contentIndex?: number | string) {
    const key = textKey(contentIndex);
    const card = streamingTextBlocks.get(key);
    const text = typeof content === "string" ? content : streamingTextContent.get(key) || "";
    if (card?.isConnected) {
      assistantMessageText.set(card, text);
      const body = card.querySelector<HTMLElement>(".body");
      if (body) {
        if (shouldCollapseMessage(text)) appendMessageCollapseToggle(card, "assistant", body);
        reconcileAssistantMessageCollapse();
        markdown.finalizeStreamingAssistantMarkdown(body, text);
        streamingTextBodies.delete(body);
      }
    }
    streamingTextBlocks.delete(key);
    streamingTextContent.delete(key);
    scrollToBottom();
  }

  function thinkingKey(contentIndex?: number | string) {
    return contentIndex === undefined || contentIndex === null ? currentStreamingThinkingKey : String(contentIndex);
  }

  function startStreamingThinking(contentIndex?: number | string) {
    invalidatePendingRefreshes();
    const key = thinkingKey(contentIndex);
    currentStreamingThinkingKey = key;
    if (!streamingThinkingCards.get(key)?.isConnected) {
      streamingAssistant = null;
      streamingThinkingCards.set(key, addThinkingCard("", true));
    }
  }

  function appendStreamingThinkingDelta(delta: string, contentIndex?: number | string) {
    invalidatePendingRefreshes();
    const key = thinkingKey(contentIndex);
    currentStreamingThinkingKey = key;
    let card = streamingThinkingCards.get(key);
    if (!card?.isConnected) {
      streamingAssistant = null;
      card = addThinkingCard("", true);
      streamingThinkingCards.set(key, card);
    }
    const rawText = thinkingCardRawText.get(card) ?? card.querySelector<HTMLElement>(".toolCardBody")?.textContent ?? "";
    updateThinkingCardText(card, `${rawText}${delta || ""}`, true);
    scrollToBottom();
  }

  function endStreamingThinking(content?: string, contentIndex?: number | string) {
    invalidatePendingRefreshes();
    const key = thinkingKey(contentIndex);
    const card = streamingThinkingCards.get(key);
    if (!card?.isConnected) return;
    card.classList.remove("toolCard--thinkingStreaming");
    const finalText = typeof content === "string"
      ? content
      : thinkingCardRawText.get(card) ?? card.querySelector<HTMLElement>(".toolCardBody")?.textContent ?? "";
    if (!cleanThinkingText(finalText).trim()) {
      card.remove();
    } else {
      updateThinkingCardText(card, finalText, false);
      playToolCardStateTransition(card);
    }
    streamingThinkingCards.delete(key);
    streamingAssistant = null;
    activity.schedule();
    scrollToBottom();
  }

  function renderToolResultMessage(message: any, addToolHistoryCard: AddToolHistoryCard, argsOverride?: Record<string, unknown>) {
    const toolName = message.toolName || message.raw?.toolName || message.name || "tool";
    const isError = Boolean(message.isError);
    addToolHistoryCard(toolName, isError, message, argsOverride || message.toolArgs);
  }

  function renderAssistantMessageParts(message: Extract<MessageDto, { role: "assistant" }>, options: {
    addToolHistoryCard: AddToolHistoryCard;
    addPendingToolCard: AddPendingToolCard;
    addRuntimeErrorCard: AddRuntimeErrorCard;
    completedToolResults: Map<string, MessageDto>;
    renderedToolResultIds: Set<string>;
    isStreaming?: boolean;
    renderText?: (text: string, key: string) => void;
  }) {
    const { addToolHistoryCard, addPendingToolCard, addRuntimeErrorCard, completedToolResults, renderedToolResultIds, isStreaming, renderText } = options;
    const text = messageText(message);

    const plan = messagePresentation(message);
    if (plan.kind === "runtime-error") { addRuntimeErrorCard(plan); return; }

    for (const part of assistantParts(message)) {
      if (part.kind === "thinking") {
        addThinkingCard(part.text);
      } else if (part.kind === "text") {
        if (renderText) renderText(part.text, part.key);
        else addMessage("assistant", part.text, "", [], { entryId: message.entryId });
      } else {
        const { call } = part;
        const result = call.id ? completedToolResults.get(call.id) : undefined;
        if (result) {
          renderToolResultMessage(result, addToolHistoryCard, call.args);
          renderedToolResultIds.add(call.id || "");
        } else if (isStreaming) {
          addPendingToolCard(call.id, call.toolName, call.args, call.startedAt);
        }
      }
    }
  }

  function assertNeverMessage(message: never): never {
    throw new Error(`Unsupported transcript message: ${JSON.stringify(message)}`);
  }

  function renderMessage(message: MessageDto, options: {
    addToolHistoryCard: AddToolHistoryCard;
    addPendingToolCard: AddPendingToolCard;
    addRuntimeErrorCard: AddRuntimeErrorCard;
    completedToolResults: Map<string, MessageDto>;
    renderedToolResultIds: Set<string>;
    isStreaming?: boolean;
    renderText?: (text: string, key: string) => void;
  }) {
    const { addToolHistoryCard, addPendingToolCard, addRuntimeErrorCard, completedToolResults, renderedToolResultIds, isStreaming, renderText } = options;
    const presentation = messagePresentation(message);
    if (presentation.kind === "hidden") return;
    switch (message.role) {
      case "toolResult": {
        const id = message.toolCallId;
        if (id && renderedToolResultIds.has(id)) return;
        renderToolResultMessage(message, addToolHistoryCard);
        return;
      }
      case "bashExecution": {
        const exitCode = typeof message.exitCode === "number" ? message.exitCode : undefined;
        addToolHistoryCard("bash", Boolean(message.cancelled || (exitCode !== undefined && exitCode !== 0)), message, { command: String(message.command || "") });
        return;
      }
      case "assistant":
        renderAssistantMessageParts(message, { addToolHistoryCard, addPendingToolCard, addRuntimeErrorCard, completedToolResults, renderedToolResultIds, isStreaming, renderText });
        return;
      case "user": {
        if (presentation.kind === "custom" && presentation.report) {
          appendUserMessage(message.text || "", message.attachments || imagesFromRawContent(rawContent(message)), message.presentation,
            { entryId: message.entryId, parentEntryId: message.parentEntryId, timestamp: message.timestamp });
          return;
        }
        if (presentation.kind !== "prose") return;
        const text = presentation.text;
        const attachments = message.attachments || imagesFromRawContent(rawContent(message));
        if (text || attachments.length) addMessage("user", text, presentation.extraClass, attachments, { entryId: message.entryId, parentEntryId: message.parentEntryId, timestamp: message.timestamp });
        return;
      }
      case "system":
      case "unknown": {
        const text = messageText(message);
        if (text && presentation.kind === "prose") addMessage("system", presentation.text, presentation.extraClass, [], { entryId: message.entryId });
        return;
      }
      case "compactionSummary":
      case "branchSummary": {
        const text = messageText(message);
        if (text && presentation.kind === "prose") addMessage("system", presentation.text, presentation.extraClass, [], { entryId: message.entryId });
        return;
      }
      case "custom": {
        // Extension-injected custom messages render as a rich notification card
        // (with session-link chips from `details`), not a plain system message.
        // Non-display customs are already filtered out by the projection.
        addCustomMessageCard(message);
        return;
      }
      default:
        assertNeverMessage(message);
    }
  }

  /** The host wire descriptor is separate from SDK message properties. */
  function appendUserMessage(text: string, images: AttachedImage[] = [], presentation?: PromptPresentation, metadata: MessageMetadata = {}) {
    const report = promptMessageReportData({ role: "user", text, presentation });
    if (!report || images.length) return addMessage("user", text, "", images, metadata);
    currentAssistantResponseKey = "";
    const card = addCustomMessageCard({ text, entryId: metadata.entryId, customType: "prompt-presentation" }, report)!;
    const body = card.querySelector<HTMLElement>(".customMessageReportBody")!;
    appendMessageActions(card, "user", body, text, metadata);
    return card;
  }

  function appendCommittedMessage(message: MessageDto, options: {
    addToolHistoryCard: AddToolHistoryCard;
    addPendingToolCard: AddPendingToolCard;
    addRuntimeErrorCard: AddRuntimeErrorCard;
    isStreaming?: boolean;
  }) {
    const streamingAnchor = streamingAssistant?.isConnected ? streamingAssistant : null;
    const existingChildren = new Set(messagesEl.children);
    renderMessage(message, {
      ...options,
      completedToolResults: new Map(),
      renderedToolResultIds: new Set(),
    });
    if (streamingAnchor) {
      for (const child of Array.from(messagesEl.children)) {
        if (!existingChildren.has(child)) messagesEl.insertBefore(child, streamingAnchor);
      }
    }
  }

  async function refreshMessages({ sessionId, headers, addToolHistoryCard, addPendingToolCard, addRuntimeErrorCard, clearActiveToolCards, isStreaming: historyIsStreaming, updateEmptyCwdChooser, onTranscriptRuntimeState, onTranscriptLoaded }: {
    sessionId: string;
    headers: ApiHeaders;
    addToolHistoryCard: AddToolHistoryCard;
    addPendingToolCard: AddPendingToolCard;
    addRuntimeErrorCard: AddRuntimeErrorCard;
    clearActiveToolCards: () => void;
    isStreaming?: boolean;
    updateEmptyCwdChooser?: () => void;
    onTranscriptLoaded?: (sessionId: string, messages: MessageDto[]) => void;
    onTranscriptRuntimeState?: (state: TranscriptRuntimeState) => void;
  }) {
    const refreshId = ++refreshSerial;
    const mutationAtStart = mutationSerial;
    const noticesAtStart = noticeView.clock();
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    const res = await fetch(`/api/messages${query}`, { headers: headers() });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    if (refreshId !== refreshSerial || mutationAtStart !== mutationSerial) return;

    const wasFollowing = shouldFollowStream;
    const previousScrollTop = messagesEl.scrollTop;
    applyingRefresh = true;
    activity.capture();
    let activityRestored = false;
    try {
      isStreaming = Boolean(historyIsStreaming);
      const allMessages = (data.messages || []) as MessageDto[];
      const blocks = allMessages.flatMap(message => assistantParts(message).flatMap(part =>
        part.kind === "text" ? [textBlockOwner(message, part.key, part.text)] : []));
      const { reusable, retained, appendOnly, nextRegistry } = planRetention(blocks, artifactOwners, sessionId, messagesEl, allMessages);
      clearInternal(false, retained, appendOnly ? sessionId : undefined);
      clearActiveToolCards();
      artifactOwners = nextRegistry;
      const orderedNodes: HTMLElement[] = [];
      const runtimeState = transcriptRuntimeState(allMessages, historyIsStreaming);
      bulkRendering = true;
      const completedToolResults = new Map<string, MessageDto>();
      const renderedToolResultIds = new Set<string>();
      for (const message of allMessages) {
        if (message.role === "toolResult" && message.toolCallId) completedToolResults.set(message.toolCallId, message);
      }
      const notices = noticeView.reconcile(sessionId, parseNotices(data.notices), noticesAtStart);
      const noticePlacement = placeNotices(notices.placed, allMessages);
      const drawNotices = (list: readonly SessionNotice[] | undefined) => {
        for (const notice of list ?? []) {
          const node = noticeView.element(notice);
          messagesEl.append(node);
          orderedNodes.push(node);
        }
      };
      let noticesDrawnThrough = -1;
      /** Draw the notices that follow every message up to and including `index`. */
      const drawNoticesThrough = (index: number) => {
        for (; noticesDrawnThrough < index; noticesDrawnThrough += 1) drawNotices(noticePlacement.afterIndex.get(noticesDrawnThrough + 1));
      };
      drawNotices(noticePlacement.top);
      for (let index = 0; index < allMessages.length; index += 1) {
        drawNoticesThrough(index - 1);
        const message = allMessages[index];
        const retryGroup = retryGroupPresentation(allMessages, index);
        if (retryGroup) {
          index += retryGroup.count - 1;
          if (retryGroup.trailing) continue;
          const previousLast = messagesEl.lastElementChild;
          addRuntimeErrorCard(retryGroup.presentation);
          let added = previousLast ? previousLast.nextElementSibling : messagesEl.firstElementChild;
          while (added) { if (added instanceof HTMLElement) orderedNodes.push(added); added = added.nextElementSibling; }
          continue;
        }

        if (externalOwnsFinalAssistantError(allMessages, index, runtimeState, options.terminalFailurePresentationOwner?.(), onTranscriptRuntimeState)) continue;

        let previousLast = messagesEl.lastElementChild;
        let partIndex = 0;
        const collectFreshNodes = () => {
          const nodes: HTMLElement[] = [];
          let added = previousLast ? previousLast.nextElementSibling : messagesEl.firstElementChild;
          while (added) {
            if (added instanceof HTMLElement) {
              nodes.push(added);
              if (added.matches(".toolCard")) added.dataset.activityKey = `history:${message.entryId || index}:${partIndex}`;
            }
            partIndex++;
            added = added.nextElementSibling;
          }
          previousLast = messagesEl.lastElementChild;
          orderedNodes.push(...nodes);
          return nodes;
        };
        renderMessage(message, {
          addToolHistoryCard, addPendingToolCard, addRuntimeErrorCard, completedToolResults, renderedToolResultIds, isStreaming: historyIsStreaming,
          renderText: (text, key) => {
            collectFreshNodes();
            const block = textBlockOwner(message, key, text);
            const owner = block.entryId ? reusable.get(block.entryId) : undefined;
            if (owner) {
              owner.nodes.forEach(node => assignAssistantResponseKey(node, message.entryId));
              orderedNodes.push(...owner.nodes);
              partIndex += owner.nodes.length;
              recordOwner(artifactOwners, block, owner.nodes);
            } else {
              addMessage("assistant", text, "", [], { entryId: message.entryId });
              // Record lazy Markdown candidates; selection requires a mounted preview.
              recordOwner(artifactOwners, block, collectFreshNodes());
            }
          },
        });
        collectFreshNodes();
      }
      drawNoticesThrough(allMessages.length - 1);
      // Said after this snapshot was taken: still the newest thing on the page.
      drawNotices(notices.newer);
      // Insert newly rendered nodes around connected owners; never move owners.
      placeNodes(messagesEl, orderedNodes, retained);
      activity.restore();
      activityRestored = true;
      bulkRendering = false;
      reconcileAssistantMessageCollapse();
      // Retained owners need not produce child-list mutations or a Markdown
      // render callback (for example, an inert quote wrapper around an iframe).
      // Reconcile anchors once against the completed authoritative transcript.
      quoteReplies?.restoreSubmittedReferences();
      if (wasFollowing) scrollToBottom();
      else {
        programmaticScroll = true;
        messagesEl.scrollTop = previousScrollTop;
        window.setTimeout(() => {
          programmaticScroll = false;
        }, 0);
        showJumpButtonIfAwayFromBottom();
      }
      onTranscriptRuntimeState?.(runtimeState);
      onTranscriptLoaded?.(sessionId, allMessages);
      updateEmptyCwdChooser?.();
    } finally {
      bulkRendering = false;
      applyingRefresh = false;
      if (!activityRestored) activity.restore();
    }
  }

  return {
    addMessage,
    appendCommittedMessage,
    appendUserMessage,
    startStreamingText,
    appendStreamingDelta,
    endStreamingText,
    appendStreamingThinkingDelta,
    beginStreamFollow,
    clear,
    endStreamFollow,
    endStreamingThinking,
    refreshMessages,
    addNotice: noticeView.add,
    removeNotice: noticeView.remove,
    checkpoint,
    resetStreamingAssistant,
    invalidateRefreshes: invalidateExternalRefreshes,
    reconcileActivity: activity.schedule,
    scrollToBottom,
    scrollToEntry,
    copyCitation,
    startStreamingThinking,
  };
}
