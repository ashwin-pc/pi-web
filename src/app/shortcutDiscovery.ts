import type { ActionLauncherController } from "./actionLauncher.js";
import type { PaletteItem } from "./commandPalette.js";
import type { AppElements } from "./elements.js";
import { iconElement } from "./icons.js";
import { attachShortcutHint, keycaps, type ShortcutHelpController } from "./shortcutHelp.js";
import {
  defaultShortcutGroup, runShortcut, shortcutAvailability, shortcutKeys, shortcutLabel,
  type Shortcut, type ShortcutEnvironment,
} from "./shortcuts.js";

/** One action-search entry per described action, listing every key that runs it. */
export function paletteActions(shortcuts: Shortcut[], environment: ShortcutEnvironment): PaletteItem[] {
  const items = new Map<string, PaletteItem & { candidates: Shortcut[] }>();
  for (const shortcut of shortcuts) {
    if (!shortcut.description || shortcut.palette === false || shortcut.listed?.() === false) continue;
    const group = shortcut.group || defaultShortcutGroup;
    const id = `${group}\n${shortcut.description}`;
    const available = Boolean(shortcutAvailability(shortcut, environment));
    let item = items.get(id);
    if (!item) {
      const candidates: Shortcut[] = [];
      item = {
        id: shortcut.id, title: shortcut.description, group, bindings: [], disabled: true, candidates,
        run: () => { for (const candidate of candidates) if (runShortcut(candidate, environment)) return; },
      };
      items.set(id, item);
    }
    if (shortcut.key) item.bindings!.push(shortcutKeys(shortcut));
    // Try shortcuts that are available now first; state may still change before the run.
    if (available) { item.candidates.unshift(shortcut); item.disabled = false; } else item.candidates.push(shortcut);
  }
  return [...items.values()];
}

/** Sessions the action search can jump to; shown only while searching. */
export function paletteSessions(
  choices: Array<{ id: string; title: string; firstMessage?: string; cwd: string; current: boolean; running: boolean }>,
  open: (sessionId: string) => void,
): PaletteItem[] {
  return choices.filter((session) => !session.current).map((session) => ({
    id: `session:${session.id}`,
    title: session.title,
    group: "Go to session",
    detail: [session.cwd.split(/[\\/]+/).filter(Boolean).at(-1), session.running ? "running" : ""].filter(Boolean).join(" · "),
    // A title holds at most the start of the first message; the search still reaches all of it.
    keywords: session.firstMessage,
    run: () => open(session.id),
  }));
}

/**
 * Show the keys where the actions already live: button tooltips, the launcher
 * menu, a button for shortcut help in the sessions drawer, and a hint line on
 * the new-session view.
 */
export function installShortcutDiscovery(options: {
  elements: AppElements;
  shortcutById: (id: string) => Shortcut | undefined;
  paletteShortcut: Pick<Shortcut, "key" | "mod" | "shift" | "alt">;
  actionLauncher: ActionLauncherController;
  shortcutHelp: ShortcutHelpController;
  setReplyHint: (label: string) => void;
}) {
  const { elements, shortcutById } = options;
  const label = (id: string) => shortcutLabel(shortcutById(id) || {});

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
  attachShortcutHint(elements.zenButton, shortcutById("app.zenMode"));
  attachShortcutHint(elements.zenExitButton, shortcutById("app.zenMode.leave"));
  options.actionLauncher.setShortcutHints({
    "Session details": label("panels.sessionDetails"),
    Git: label("panels.git"),
    "File explorer": label("panels.files"),
    "Conversation tree": label("panels.conversationTree"),
    "New session": label("sessions.new"),
    "Search actions": shortcutLabel(options.paletteShortcut),
  });
  options.setReplyHint(label("quote.reply"));

  const shortcutsButton = document.createElement("button");
  shortcutsButton.type = "button";
  shortcutsButton.id = "sessionDrawerShortcutsButton";
  shortcutsButton.className = "sessionDrawerFooterButton sessionDrawerShortcutsButton";
  shortcutsButton.title = "Keyboard shortcuts";
  shortcutsButton.setAttribute("aria-label", "Keyboard shortcuts");
  shortcutsButton.append(iconElement("keyboard"));
  shortcutsButton.addEventListener("click", () => options.shortcutHelp.toggle());
  elements.sessionDrawer.querySelector(".sessionDrawerFooter")?.append(shortcutsButton);
  attachShortcutHint(shortcutsButton, shortcutById("app.showKeyboardShortcuts"));

  // The new-session view has room to teach the keys that matter before the first prompt.
  const hints = document.createElement("p");
  hints.className = "emptyShortcutHints";
  for (const [id, text] of [["sessions.changeFolder", "folder"], ["app.commandPalette", "actions"], ["app.showKeyboardShortcuts", "shortcuts"]] as const) {
    const shortcut = shortcutById(id);
    if (!shortcut) continue;
    const hint = document.createElement("span");
    hint.append(keycaps(shortcutKeys(shortcut)), document.createTextNode(text));
    hints.append(hint);
  }
  elements.emptyCwdChooserEl.append(hints);
}
