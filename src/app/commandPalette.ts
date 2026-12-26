import { focusIfKeyboardFriendly } from "./focus.js";
import { iconElement } from "./icons.js";
import { keycaps } from "./shortcutHelp.js";
import { matchScore } from "./shortcuts.js";

export type PaletteItem = {
  id: string;
  title: string;
  group: string;
  /** Secondary text, such as a session's folder. */
  detail?: string;
  /** Text the search also matches but the row does not show, such as a session's first message. */
  keywords?: string;
  /** Key combinations that run the same action without the palette. */
  bindings?: string[][];
  /** Listed for discovery but cannot run in the current state. */
  disabled?: boolean;
  run: () => void;
};

/**
 * Where to open the palette instead of the centre of the screen, in viewport
 * pixels. `top` and `height` describe the search field's row, so the field
 * can take the place of the control that opened it.
 */
export type PalettePlacement = { top: number; left: number; width: number; height: number };

export type CommandPaletteController = {
  isOpen: () => boolean;
  /** `typing` says a hardware keyboard opened it, so the field takes focus even on touch screens. */
  open: (typing?: boolean) => void;
  close: () => void;
  toggle: (typing?: boolean) => void;
};

const maxResults = 60;

/**
 * Order palette items for a query. With no query: actions in their given
 * order, available ones first. With a query: best match first, across actions
 * and the extra items (sessions) that only appear while searching.
 */
export function rankPaletteItems(actions: PaletteItem[], searchOnly: PaletteItem[], query: string): PaletteItem[] {
  const trimmed = query.trim();
  if (!trimmed) return [...actions.filter((item) => !item.disabled), ...actions.filter((item) => item.disabled)];
  return [...actions, ...searchOnly]
    .map((item, index) => {
      const score = Math.max(matchScore(item.title, trimmed) * 2, matchScore(`${item.title} ${item.group} ${item.detail || ""} ${item.keywords || ""}`, trimmed));
      return { item, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => Number(Boolean(a.item.disabled)) - Number(Boolean(b.item.disabled)) || b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

export function createCommandPalette(options: {
  /** Actions, read each time the palette opens (before it takes focus). */
  getActions: () => PaletteItem[];
  /** Items that appear only while searching, such as sessions. */
  getSearchItems?: () => PaletteItem[];
  /** One quiet line under the results on touch screens, to teach a faster way in. */
  touchHint?: string;
  /** Bring the search-only items up to date; they are re-read when it settles. */
  refreshSearchItems?: () => Promise<unknown>;
  /**
   * Read on each open, and again when the window resizes while it is open
   * (`reposition` true: the palette itself now covers its anchor). A
   * placement anchors the palette there; undefined centres it.
   */
  placement?: (reposition?: boolean) => PalettePlacement | undefined;
  /** Told when the palette opens and closes, for example to mirror `aria-expanded`. */
  onOpenChange?: (open: boolean) => void;
}): CommandPaletteController {
  const dialog = document.createElement("dialog");
  dialog.className = "commandPalette";
  dialog.setAttribute("aria-label", "Search actions and sessions");

  const field = document.createElement("label");
  field.className = "commandPaletteField";
  field.append(iconElement("search"));
  const input = document.createElement("input");
  input.type = "text";
  input.className = "commandPaletteInput";
  input.placeholder = "Search actions and sessions";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "Search actions and sessions");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "commandPaletteList");
  input.setAttribute("aria-autocomplete", "list");
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "commandPaletteClose";
  closeButton.title = "Close";
  closeButton.setAttribute("aria-label", "Close search");
  closeButton.append(iconElement("x"));
  field.append(input, closeButton);

  const list = document.createElement("div");
  list.className = "commandPaletteList";
  list.id = "commandPaletteList";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Results");

  dialog.append(field, list);
  if (options.touchHint) {
    const hint = document.createElement("p");
    hint.className = "commandPaletteHint";
    hint.textContent = options.touchHint;
    dialog.append(hint);
  }
  document.body.append(dialog);

  let actions: PaletteItem[] = [];
  let searchItems: PaletteItem[] = [];
  let results: PaletteItem[] = [];
  let selected = 0;
  /** The user moved the highlight themselves, so a background refresh must not move it back. */
  let userChoseRow = false;
  let restoreFocus: HTMLElement | null = null;
  let restoreSelection: Range[] = [];

  function select(index: number, scroll = true) {
    if (!results.length) return;
    selected = (index + results.length) % results.length;
    const optionsEls = list.querySelectorAll<HTMLElement>(".commandPaletteItem");
    optionsEls.forEach((element, position) => {
      const active = position === selected;
      element.classList.toggle("active", active);
      element.setAttribute("aria-selected", String(active));
      if (active) {
        input.setAttribute("aria-activedescendant", element.id);
        if (scroll) element.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function render(keepId?: string) {
    const query = input.value;
    results = rankPaletteItems(actions, searchItems, query).slice(0, maxResults);
    list.replaceChildren();
    input.removeAttribute("aria-activedescendant");
    if (!results.length) {
      const empty = document.createElement("p");
      empty.className = "commandPaletteEmpty";
      empty.textContent = "Nothing matches.";
      list.append(empty);
      return;
    }
    const grouped = !query.trim();
    let previousGroup = "";
    let shownUnavailable = false;
    results.forEach((item, index) => {
      if (grouped) {
        const heading = item.disabled ? "Not available right now" : item.group;
        if (item.disabled ? !shownUnavailable : heading !== previousGroup) {
          const element = document.createElement("div");
          element.className = "commandPaletteGroup";
          element.setAttribute("role", "presentation");
          element.textContent = heading;
          list.append(element);
        }
        if (item.disabled) shownUnavailable = true;
        previousGroup = heading;
      }
      const option = document.createElement("div");
      option.className = "commandPaletteItem";
      option.id = `commandPaletteItem-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      if (item.disabled) option.setAttribute("aria-disabled", "true");
      const title = document.createElement("span");
      title.className = "commandPaletteTitle";
      title.textContent = item.title;
      option.append(title);
      const detailText = grouped ? item.detail : [item.group, item.detail].filter(Boolean).join(" · ");
      if (detailText) {
        const detail = document.createElement("span");
        detail.className = "commandPaletteDetail";
        detail.textContent = detailText;
        option.append(detail);
      }
      if (item.bindings?.length) {
        const keys = document.createElement("span");
        keys.className = "commandPaletteKeys";
        // One combination keeps every row on a single line; help lists the rest.
        keys.append(keycaps(item.bindings[0]));
        option.append(keys);
      }
      option.addEventListener("pointermove", () => { if (selected !== index) { userChoseRow = true; select(index, false); } });
      option.addEventListener("click", () => run(index));
      list.append(option);
    });
    const kept = keepId ? results.findIndex((item) => item.id === keepId) : -1;
    select(Math.max(kept, 0));
    if (kept < 0) list.scrollTop = 0;
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  function run(index: number) {
    const item = results[index];
    if (!item || item.disabled) return;
    const target = restoreFocus;
    const ranges = restoreSelection;
    restoreFocus = null;
    restoreSelection = [];
    close();
    // Put focus and the text selection back first: several actions depend on
    // where the user was (for example "Comment on selected text"), and those
    // that move focus (such as "Focus composer") must have the last word.
    if (target?.isConnected) target.focus({ preventScroll: true });
    const selection = getSelection();
    if (selection && ranges.length && ranges.every((range) => range.startContainer.isConnected && range.endContainer.isConnected)) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
    item.run();
  }

  input.addEventListener("input", () => { userChoseRow = false; render(); });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") { event.preventDefault(); userChoseRow = true; select(selected + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); userChoseRow = true; select(selected - 1); }
    else if (event.key === "Home" && !input.value) { event.preventDefault(); userChoseRow = true; select(0); }
    else if (event.key === "End" && !input.value) { event.preventDefault(); userChoseRow = true; select(results.length - 1); }
    else if (event.key === "Enter") { event.preventDefault(); run(selected); }
  });
  closeButton.addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  dialog.addEventListener("close", () => {
    options.onOpenChange?.(false);
    const target = restoreFocus;
    restoreFocus = null;
    restoreSelection = [];
    if (target?.isConnected) target.focus({ preventScroll: true });
  });

  function place(placement: PalettePlacement | undefined) {
    dialog.classList.toggle("commandPalette--anchored", Boolean(placement));
    for (const [name, value] of Object.entries(placement || {})) dialog.style.setProperty(`--palette-${name}`, `${Math.round(value)}px`);
    if (!placement) for (const name of ["top", "left", "width", "height"]) dialog.style.removeProperty(`--palette-${name}`);
  }

  // The window can be resized, or its title bar switched off, while the
  // palette is open; keep it where it belongs instead of where it started.
  window.addEventListener("resize", () => {
    if (dialog.open && options.placement) place(options.placement(true));
  });

  function open(typing = false) {
    if (dialog.open) return;
    // Availability depends on focus and selection, so read it before taking focus.
    actions = options.getActions();
    searchItems = options.getSearchItems?.() || [];
    restoreFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const selection = getSelection();
    restoreSelection = selection && !selection.isCollapsed
      ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
      : [];
    input.value = "";
    userChoseRow = false;
    place(options.placement?.());
    dialog.showModal();
    options.onOpenChange?.(true);
    render();
    // On touch the list is the point; the keyboard appears when the field is tapped.
    if (typing) input.focus();
    else if (!focusIfKeyboardFriendly(input)) closeButton.focus();
    void options.refreshSearchItems?.().then(() => {
      if (!dialog.open) return;
      searchItems = options.getSearchItems?.() || [];
      // Newly arrived sessions re-rank the results: the best match stays
      // highlighted unless the user has already picked a row.
      if (input.value.trim()) render(userChoseRow ? results[selected]?.id : undefined);
    }, () => undefined);
  }

  return {
    isOpen: () => dialog.open,
    open,
    close,
    toggle: (typing) => dialog.open ? close() : open(typing),
  };
}
