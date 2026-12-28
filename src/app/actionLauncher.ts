import type { AppElements } from "./elements.js";
import { iconElement, isIconName, type IconName } from "./icons.js";

type LauncherAction = {
  /** Shortcut shown in the tooltip; built-in actions are looked up by label instead. */
  hint?: string;
  label: string;
  icon: IconName;
  run: () => void;
  available?: () => boolean;
};

type ExtensionLauncherAction = {
  key: string;
  label: string;
  icon: IconName;
  opens: string;
};

/** How long the launcher must be held before release opens the action search. */
const holdMs = 450;

/** FAB entries are explicit launcher registrations; each must reference a panel. */
function normalizeExtensionActions(value: unknown): ExtensionLauncherAction[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((raw): ExtensionLauncherAction[] => {
    if (!raw || typeof raw !== "object") return [];
    const entry = raw as Record<string, unknown>;
    const key = typeof entry.key === "string" ? entry.key.trim() : "";
    const opens = typeof entry.opens === "string" ? entry.opens.trim() : "";
    if (!key || !opens || seen.has(key)) return [];
    seen.add(key);
    const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : key;
    const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : title;
    const icon = typeof entry.icon === "string" && isIconName(entry.icon) ? entry.icon : "square-pen";
    return [{ key, label, icon, opens }];
  });
}

export type ActionLauncherController = {
  setExtensionActions(value: unknown): void;
  /** Keys to show in an action's tooltip, by built-in action label. */
  setShortcutHints(hints: Record<string, string>): void;
  /** Keys to show for extension entries, by the key of the panel each one opens. */
  setExtensionShortcutHints(hints: Record<string, string>): void;
};

export function initActionLauncher(
  elements: AppElements,
  options: {
    onSessionDetails?: () => void;
    onExtensionAction?: (opensPanelKey: string) => void;
    onComposerBlurred?: () => void;
    /** Opens the action search; also what pressing and holding the launcher does. */
    onSearchActions?: () => void;
  } = {},
): ActionLauncherController {
  const root = document.createElement("div");
  root.className = "actionLauncher";

  const menu = document.createElement("div");
  menu.className = "actionLauncherMenu";
  menu.id = "actionLauncherMenu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  const builtInActions: LauncherAction[] = [
    { label: "Session details", icon: "info", run: () => options.onSessionDetails?.() },
    { label: "Git", icon: "git-branch", run: () => elements.gitButton.click() },
    { label: "File explorer", icon: "folder-tree", run: () => elements.filesButton.click() },
    { label: "Conversation tree", icon: "git-fork", available: () => !elements.conversationTreeButton.hidden, run: () => elements.conversationTreeButton.click() },
    { label: "New session", icon: "square-pen", run: () => elements.newSessionHeaderButton.click() },
    ...(options.onSearchActions ? [{ label: "Search actions", icon: "search" as const, run: () => options.onSearchActions!() }] : []),
  ];
  let extensionActions: ExtensionLauncherAction[] = [];
  let shortcutHints: Record<string, string> = {};
  let extensionShortcutHints: Record<string, string> = {};
  let menuHideTimer: number | undefined;

  // aria-expanded is synchronous. The CSS class follows on the next frame
  // and must not reopen a menu dismissed before the transition started.
  const isOpen = () => toggle.getAttribute("aria-expanded") === "true";
  function setOpen(open: boolean) {
    if (isOpen() === open) return;
    if (menuHideTimer !== undefined) window.clearTimeout(menuHideTimer);
    if (open) {
      menu.hidden = false;
      layoutActions();
      // Start from the collapsed styles even when reopening shortly after close.
      requestAnimationFrame(() => { if (isOpen()) root.classList.add("open"); });
    } else {
      root.classList.remove("open");
      // Keep the menu rendered until the fan-in transition completes.
      menuHideTimer = window.setTimeout(() => {
        menu.hidden = true;
        menuHideTimer = undefined;
      }, 420);
    }
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close session actions" : "Open session actions");
  }

  function renderActions() {
    menu.textContent = "";
    const actions: LauncherAction[] = [
      ...builtInActions.filter(action => action.available?.() !== false),
      ...extensionActions.map((action) => ({
        hint: extensionShortcutHints[action.opens],
        label: action.label,
        icon: action.icon,
        run: () => options.onExtensionAction?.(action.opens),
      })),
    ];
    actions.forEach((action) => {
      const button = document.createElement("button");
      button.className = "actionLauncherItem";
      button.type = "button";
      button.setAttribute("role", "menuitem");
      const hint = "hint" in action ? action.hint : shortcutHints[action.label];
      button.title = hint ? `${action.label} (${hint})` : action.label;
      button.append(iconElement(action.icon));
      const label = document.createElement("span");
      label.textContent = action.label;
      button.append(label);

      // The launcher lives inside the form, so do not let an action take focus
      // and temporarily activate/expand the composer before opening its panel.
      button.addEventListener("pointerdown", (event) => event.preventDefault());
      button.addEventListener("click", () => {
        button.blur();
        elements.promptEl.blur();
        options.onComposerBlurred?.();
        setOpen(false);
        action.run();
      });
      menu.append(button);
    });
    if (!menu.hidden) layoutActions();
  }

  function layoutActions() {
    // Computed layout width is fractional and independent of the fan transform and
    // staggered animation. Measure the actual buttons with their inherited CSS.
    const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>(".actionLauncherItem"));
    buttons.sort((a, b) => parseFloat(getComputedStyle(a).width) - parseFloat(getComputedStyle(b).width));
    const lastIndex = Math.max(0, buttons.length - 1);
    buttons.forEach((button, index) => {
      menu.append(button);
      const fromBottom = lastIndex - index;
      const arc = lastIndex > 0 ? fromBottom / lastIndex : 0;
      const defaultX = [-5, -18, -36, -51, -59];
      const defaultY = [-254, -204, -154, -103, -52];
      const defaultFocusedY = [-202, -152, -102, -51, 0];
      button.style.setProperty("--fan-x", `${buttons.length === 5 ? defaultX[index] : Math.round(-59 + 54 * arc)}px`);
      button.style.setProperty("--fan-y", `${buttons.length === 5 ? defaultY[index] : Math.round(-52 - 50.5 * fromBottom)}px`);
      button.style.setProperty("--fan-focused-y", `${buttons.length === 5 ? defaultFocusedY[index] : Math.round(-50.5 * fromBottom)}px`);
      button.style.setProperty("--fan-open-delay", `${(fromBottom * 0.035).toFixed(3)}s`);
      button.style.setProperty("--fan-close-delay", `${(index * 0.035).toFixed(3)}s`);
    });
  }

  const toggle = document.createElement("button");
  toggle.className = "actionLauncherToggle";
  toggle.type = "button";
  toggle.setAttribute("aria-label", "Open session actions");
  toggle.setAttribute("aria-controls", menu.id);
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = "Session actions";
  const mascot = document.createElement("img");
  // The saved identity is asynchronous; do not request/display Pi before it arrives.
  mascot.alt = "";
  toggle.append(mascot, iconElement("layout-grid"));

  // Keep the launcher from putting the composer into its focus-within state.
  // Keyboard activation still works; focus is returned to the page after toggling.
  toggle.addEventListener("pointerdown", (event) => event.preventDefault());

  // Press and hold opens the action search directly. The launcher swells while
  // the hold is counted and the search opens on release, so sliding off the
  // launcher cancels. A tap still opens the menu, whose "Search actions" item
  // is the visible route to the same place.
  let holdTimer: number | undefined;
  let held = false;
  const endHold = () => {
    if (holdTimer !== undefined) window.clearTimeout(holdTimer);
    holdTimer = undefined;
    root.classList.remove("holding", "held");
  };
  if (options.onSearchActions) {
    toggle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      endHold();
      held = false;
      root.classList.add("holding");
      holdTimer = window.setTimeout(() => {
        held = true;
        root.classList.add("held");
        navigator.vibrate?.(10);
      }, holdMs);
    });
    toggle.addEventListener("pointerup", () => {
      const fire = held;
      endHold();
      if (!fire) return;
      setOpen(false);
      options.onSearchActions!();
    });
    // Touch pointers stay captured by the launcher, so leaving it is measured, not signalled.
    toggle.addEventListener("pointermove", (event) => {
      if (holdTimer === undefined && !held) return;
      const box = toggle.getBoundingClientRect();
      const slack = 16;
      if (event.clientX < box.left - slack || event.clientX > box.right + slack || event.clientY < box.top - slack || event.clientY > box.bottom + slack) {
        endHold();
        held = false;
      }
    });
    toggle.addEventListener("pointerleave", () => { endHold(); held = false; });
    toggle.addEventListener("pointercancel", () => { endHold(); held = false; });
    // A long press on touch otherwise raises the image context menu.
    toggle.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  toggle.addEventListener("click", () => {
    // The click that ends a completed hold already opened the search.
    if (held) { held = false; return; }
    setOpen(!isOpen());
    elements.promptEl.blur();
    toggle.blur();
    options.onComposerBlurred?.();
  });
  elements.promptEl.addEventListener("focus", () => setOpen(false));
  document.addEventListener("pointerdown", (event) => {
    if (!root.contains(event.target as Node)) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen()) {
      setOpen(false);
      toggle.focus();
    }
  });

  root.append(menu, toggle);
  elements.formEl.append(root);
  renderActions();

  return {
    setExtensionActions(value) {
      extensionActions = normalizeExtensionActions(value);
      renderActions();
    },
    setShortcutHints(hints) {
      shortcutHints = hints;
      renderActions();
    },
    setExtensionShortcutHints(hints) {
      if (JSON.stringify(hints) === JSON.stringify(extensionShortcutHints)) return;
      extensionShortcutHints = hints;
      renderActions();
    },
  };
}
