import type { CommandPaletteController } from "./commandPalette.js";
import type { AppElements } from "./elements.js";
import { focusIfKeyboardFriendly } from "./focus.js";
import { sessionRuntime } from "./sessionState.js";
import type { ShortcutHelpController, SingleKeyPreference } from "./shortcutHelp.js";
import { isEditableTarget, type Shortcut, type ShortcutEnvironment, type ShortcutReference } from "./shortcuts.js";
import type { AppState } from "./types.js";
import type { ZenModeController } from "./zenMode.js";
import type { ComposerController } from "../composer/composer.js";
import { activeCapturePhase, cancelActiveCapture } from "../composer/composerCapture.js";
import type { RightPanelManager } from "../layout/rightPanel.js";
import { panelOverlayModeQuery, sessionDrawerAutoCloseQuery } from "../layout/responsive.js";
import type { QuoteRepliesController } from "../quotes/quoteReplies.js";
import type { SessionInfoController } from "../sessionInfo/sessionInfo.js";
import type { SessionsController } from "../sessions/sessionDrawer.js";
import type { ConversationTreeController } from "../tree/conversationTree.js";

/** Headings that actions are listed under in shortcut help and the action search. */
export const shortcutGroups = { composer: "Composer", comments: "Comments", sessions: "Sessions", panels: "Panels", app: "App" };
export const paletteKey = { key: "k", mod: true } as const;

export type KeyboardActionDeps = {
  state: AppState;
  elements: AppElements;
  composer: ComposerController;
  quoteReplies: QuoteRepliesController;
  sessions: SessionsController;
  sessionInfo: SessionInfoController;
  conversationTree: ConversationTreeController;
  rightPanels: RightPanelManager;
  zenMode: ZenModeController;
  singleKeys: SingleKeyPreference;
  /** Created after the actions, because each needs the list of actions. */
  commandPalette: () => CommandPaletteController;
  shortcutHelp: () => ShortcutHelpController;
  /** Whether any extension contributes a capture (dictation); recording keys are listed only then. */
  hasCaptures: () => boolean;
  /** Shows what git sees as changed, or closes it. */
  toggleChanges: () => void;
  onError: (error: unknown) => void;
};

/**
 * pi-web's own keyboard actions: the table of shortcuts, the conditions they
 * run under, and the environment the key handler reads. Keys that extensions
 * declare are built separately (see extensionShortcuts.ts) from the same
 * conditions, so both kinds obey the same rules.
 */
export function createKeyboardActions(deps: KeyboardActionDeps) {
  const { state, elements, composer, quoteReplies, sessions, sessionInfo, conversationTree, rightPanels, zenMode } = deps;

  const hasBlockingOverlay = () => Boolean(document.fullscreenElement
    || document.querySelector('dialog[open], [aria-modal="true"]:not([hidden]), .folderPickerBackdrop'));
  /**
   * A menu or popover that is open without being modal. Letters and digits
   * typed while one is showing must not run an action behind it.
   */
  const hasOpenMenu = () => !elements.settingsPanel.hidden || !elements.modelSettingsPopover.hidden
    || !elements.contextMeterPopoverEl.hidden
    || Array.from(document.querySelectorAll('[role="menu"]:not([hidden])')).some((menu) => {
      // The launcher keeps its menu rendered while it animates shut; its toggle says whether it is open.
      const launcher = menu.closest(".actionLauncher");
      return !launcher || Boolean(launcher.querySelector('.actionLauncherToggle[aria-expanded="true"]'));
    });
  /** Something over the transcript that Escape dismisses: a panel, a menu or popover, or a text selection's toolbar. */
  const hasEscapeTarget = () => Boolean(rightPanels.activeId()) || hasOpenMenu() || conversationTree.isOpen() || quoteReplies.hasReplyableSelection();
  /**
   * Escape presses that arrived with something else to dismiss. Several of
   * those surfaces close themselves in listeners that run before the shortcut
   * handler and do not mark the event, so by then nothing looks open. This is
   * recorded on the way down, before any of them has run.
   */
  const escapesWithOtherWork = new WeakSet<KeyboardEvent>();
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && hasEscapeTarget()) escapesWithOtherWork.add(event);
  }, true);
  const canCyclePinnedSessions = () => sessions.focusedLaneSessionCount() > 1
    && !elements.formEl.classList.contains("expanded");
  const inConversation = () => state.mainView.kind === "conversation";
  const canCompose = () => inConversation() && !elements.promptEl.disabled;
  // The palette and direct keys must honor the same session controls as taps.
  const actionable = (button: HTMLButtonElement) => !button.hidden && !button.disabled;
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
    // Radio buttons, checkboxes and review buttons are not text editors,
    // but a shortcut in their panel must never send a separate chat draft.
    if (target instanceof Element && target.closest('#harnessInteractions')) return false;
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
  /** Bring the composer into view: out of a mode that hides it, and from under a drawer or panel that covers the conversation. */
  function revealComposer() {
    composer.reveal();
    if (!elements.sessionDrawer.hidden && window.matchMedia(sessionDrawerAutoCloseQuery).matches) sessions.setSessionDrawerOpen(false);
    const panelsCoverConversation = () => window.matchMedia(panelOverlayModeQuery).matches;
    for (let remaining = 2; remaining > 0 && panelsCoverConversation() && rightPanels.activeId(); remaining -= 1) rightPanels.closeActive();
  }
  function startSlashCommand() {
    revealComposer();
    // Never overwrite a draft; with one, this only moves focus to it.
    if (elements.promptEl.value) elements.promptEl.focus();
    else composer.setPromptText("/");
  }

  const shortcuts: Shortcut[] = [
    // Composer
    {
      id: "composer.focus",
      key: ".",
      description: "Focus composer",
      group: shortcutGroups.composer,
      when: () => canCompose() && document.activeElement !== elements.promptEl && !quoteReplies.hasReplyableSelection(),
      run: () => { revealComposer(); elements.promptEl.focus(); },
    },
    {
      id: "composer.slashCommand",
      key: "/",
      description: "Start a slash command",
      group: shortcutGroups.composer,
      when: canCompose,
      run: startSlashCommand,
    },
    {
      id: "composer.submit",
      key: "Enter",
      description: "Send prompt",
      group: shortcutGroups.composer,
      mod: true,
      allowInEditable: true,
      when: ({ event }) => inConversation() && focusAllowsComposerAction(event) && composer.canSubmit(),
      run: () => elements.formEl.requestSubmit(),
    },
    {
      id: "capture.cancel",
      key: "Escape",
      description: "Cancel recording",
      group: shortcutGroups.composer,
      scopes: ["composer", "global"],
      allowInEditable: true,
      palette: false,
      // Recording is an extension's feature; without one there is nothing to cancel.
      listed: () => deps.hasCaptures(),
      when: () => Boolean(activeCapturePhase()),
      run: () => cancelActiveCapture(),
    },
    {
      id: "session.stopFromPrompt",
      key: "Escape",
      description: "Stop response",
      group: shortcutGroups.composer,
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
      group: shortcutGroups.composer,
      mod: true,
      allowInEditable: true,
      when: () => Boolean(state.currentSessionId) && isResponding(),
      run: () => composer.stopStreaming(),
    },
    {
      id: "composer.attach",
      key: "u",
      description: "Attach files",
      group: shortcutGroups.composer,
      mod: true,
      allowInEditable: true,
      when: ({ event }) => inConversation() && actionable(elements.attachButton) && focusAllowsComposerAction(event),
      run: () => elements.imageInput.click(),
    },
    {
      id: "composer.toggleExpanded",
      key: "e",
      description: "Expand or collapse editor",
      group: shortcutGroups.composer,
      mod: true,
      shift: true,
      allowInEditable: true,
      when: ({ event }) => canCompose() && focusAllowsComposerAction(event),
      run: () => elements.expandButton.click(),
    },
    {
      id: "model.choose",
      key: "m",
      description: "Choose model",
      group: shortcutGroups.composer,
      mod: true,
      shift: true,
      allowInEditable: true,
      when: () => canCompose() && !elements.modelSettingsButton.disabled,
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
      group: shortcutGroups.composer,
      mod: true,
      shift: true,
      allowInEditable: true,
      // The select is hidden for a session whose harness has no reasoning levels.
      when: () => canCompose() && !elements.thinkingSelectEl.hidden && !elements.thinkingSelectEl.disabled && thinkingLevels().length > 1,
      run: cycleThinkingLevel,
    },
    {
      id: "composer.toggleQueueMode",
      description: "Switch queue mode (steer or follow up)",
      group: shortcutGroups.composer,
      when: () => inConversation() && actionable(elements.queueToggle),
      run: () => elements.queueToggle.click(),
    },

    // Comments on selected assistant text
    {
      id: "quote.reply",
      key: ".",
      description: "Comment on selection",
      group: shortcutGroups.comments,
      when: () => quoteReplies.hasReplyableSelection(),
      run: () => quoteReplies.replyToSelection(),
    },

    // Sessions
    {
      id: "sessions.new",
      key: "o",
      description: "New session",
      group: shortcutGroups.sessions,
      mod: true,
      shift: true,
      allowInEditable: true,
      run: () => sessions.startNewSession(),
    },
    {
      id: "sessions.newWindow",
      description: "New window",
      group: shortcutGroups.sessions,
      run: () => sessions.createWindow(),
    },
    {
      id: "sessions.changeFolder",
      key: "d",
      description: "Change folder of a new session",
      group: shortcutGroups.sessions,
      mod: true,
      allowInEditable: true,
      when: () => !elements.emptyCwdChooserEl.hidden && actionable(elements.emptyCwdButton),
      run: (event) => sessions.changeNewSessionFolder(Boolean(event)),
    },
    {
      id: "sessions.toggleDrawer",
      key: "b",
      description: "Toggle sessions drawer",
      group: shortcutGroups.sessions,
      mod: true,
      allowInEditable: true,
      run: () => sessions.setSessionDrawerOpen(elements.sessionDrawer.hidden),
    },
    {
      id: "sessions.overview",
      key: "o",
      description: "Session overview",
      group: shortcutGroups.sessions,
      when: () => inConversation(),
      run: () => sessions.openOverview(),
    },
    {
      id: "sessions.previousPinned",
      key: "ArrowLeft",
      description: "Previous session in lane",
      group: shortcutGroups.sessions,
      mod: true,
      shift: true,
      when: canCyclePinnedSessions,
      run: () => sessions.openAdjacentPinnedSession(-1),
    },
    {
      id: "sessions.previousPinned.bracket",
      key: "[",
      description: "Previous session in lane",
      group: shortcutGroups.sessions,
      when: canCyclePinnedSessions,
      run: () => sessions.openAdjacentPinnedSession(-1),
    },
    {
      id: "sessions.nextPinned",
      key: "ArrowRight",
      description: "Next session in lane",
      group: shortcutGroups.sessions,
      mod: true,
      shift: true,
      when: canCyclePinnedSessions,
      run: () => sessions.openAdjacentPinnedSession(1),
    },
    {
      id: "sessions.nextPinned.bracket",
      key: "]",
      description: "Next session in lane",
      group: shortcutGroups.sessions,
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
      description: "Keep in or remove from window",
      group: shortcutGroups.sessions,
      mod: true,
      shift: true,
      allowInEditable: true,
      when: () => Boolean(state.currentSessionId),
      run: () => sessions.toggleCurrentSessionPin(),
    },
    {
      id: "session.rename",
      key: "F2",
      description: "Rename session",
      group: shortcutGroups.sessions,
      allowInEditable: true,
      when: ({ event }) => inConversation() && Boolean(state.currentSessionId) && focusAllowsComposerAction(event),
      run: () => elements.statusTitleEl.click(),
    },
    {
      id: "session.copyLink",
      description: "Copy session link",
      group: shortcutGroups.sessions,
      when: () => inConversation() && actionable(elements.copySessionLinkButton),
      run: () => elements.copySessionLinkButton.click(),
    },

    // Panels
    {
      id: "panels.git",
      key: "g",
      description: "Changes in Git",
      group: shortcutGroups.panels,
      when: () => inConversation(),
      run: () => deps.toggleChanges(),
    },
    {
      id: "panels.files",
      key: "f",
      description: "Files",
      group: shortcutGroups.panels,
      when: () => inConversation(),
      run: () => elements.filesButton.click(),
    },
    {
      id: "panels.conversationTree",
      key: "t",
      description: "Conversation tree",
      group: shortcutGroups.panels,
      // Hidden for a session whose harness has no tree; the key and the search follow the button.
      when: () => inConversation() && actionable(elements.conversationTreeButton),
      run: () => elements.conversationTreeButton.click(),
    },
    {
      id: "panels.sessionDetails",
      key: "i",
      description: "Session details",
      group: shortcutGroups.panels,
      when: () => inConversation(),
      run: () => sessionInfo.isOpen() ? rightPanels.closeActive() : sessionInfo.open(),
    },

    // App
    {
      id: "app.zenMode",
      // No key, on purpose: a plain key pressed by someone who believes they are typing would hide the composer.
      description: "Zen mode",
      group: shortcutGroups.app,
      when: () => inConversation() && (zenMode.isActive() || zenMode.canEnter()),
      run: () => zenMode.toggle(),
    },
    {
      id: "app.zenMode.leave",
      key: "Escape",
      description: "Leave zen mode",
      group: shortcutGroups.app,
      palette: false,
      // Esc first closes whatever is open over the transcript; only the next press ends zen mode.
      when: ({ event }) => zenMode.isActive() && inConversation() && !hasEscapeTarget() && !(event && escapesWithOtherWork.has(event)),
      run: () => zenMode.set(false),
    },
    {
      id: "app.commandPalette",
      ...paletteKey,
      description: "Search actions and sessions",
      group: shortcutGroups.app,
      allowInEditable: true,
      allowInOverlay: true,
      palette: false,
      when: () => deps.commandPalette().isOpen() || deps.shortcutHelp().isOpen() || !hasBlockingOverlay(),
      run: (event) => { deps.shortcutHelp().close(); deps.commandPalette().toggle(Boolean(event)); },
    },
    {
      id: "app.showKeyboardShortcuts",
      key: "/",
      description: "Keyboard shortcuts",
      group: shortcutGroups.app,
      mod: true,
      allowInEditable: true,
      allowInOverlay: true,
      run: (event) => { deps.commandPalette().close(); deps.shortcutHelp().toggle(Boolean(event)); },
    },
    {
      id: "app.showKeyboardShortcuts.question",
      key: "?",
      description: "Keyboard shortcuts",
      group: shortcutGroups.app,
      run: (event) => deps.shortcutHelp().toggle(Boolean(event)),
    },
    {
      id: "app.preferences",
      description: "Preferences",
      group: shortcutGroups.app,
      run: () => { document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "preferences" } })); },
    },
    {
      id: "app.system",
      description: "System status",
      group: shortcutGroups.app,
      run: () => { document.dispatchEvent(new CustomEvent("pi-web-open-settings", { detail: { scope: "system" } })); },
    },
  ];

  const references: ShortcutReference[] = [
    { description: "Save open comment", group: shortcutGroups.comments, keys: ["Enter"] },
    { description: "Go to session 1–9 in lane", group: shortcutGroups.sessions, keys: ["1", "…", "9"] },
    { description: "Close panel or dialog", group: shortcutGroups.app, keys: ["Esc"] },
  ];

  const environment: ShortcutEnvironment = {
    getScopes: () => {
      const scopes: string[] = [];
      if (!elements.settingsPanel.hidden) scopes.push("settings");
      if (!elements.modelSettingsPopover.hidden) scopes.push("modelSettings");
      if (conversationTree.isOpen()) scopes.push("conversationTree");
      if (document.activeElement === elements.promptEl) scopes.push("composer");
      if (!elements.sessionDrawer.hidden) scopes.push("sessions");
      if (!elements.filesPanel.hidden) scopes.push("files");
      return scopes;
    },
    isOverlayOpen: hasBlockingOverlay,
    singleKeysEnabled: () => deps.singleKeys.enabled() && !hasOpenMenu(),
    onError: deps.onError,
  };

  return {
    shortcuts,
    references,
    environment,
    byId: (id: string) => shortcuts.find((shortcut) => shortcut.id === id),
    /** Shared with the keys that extensions declare. */
    conditions: { inConversation, canDictateIntoComposer, canDictateSelection, canDictateFocusedComment },
    revealComposer,
  };
}

export type KeyboardActions = ReturnType<typeof createKeyboardActions>;
