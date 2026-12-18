import { focusIfKeyboardFriendly } from "./focus.js";
import { iconElement } from "./icons.js";
import {
  matchScore, shortcutHelpRows, shortcutKeys, shortcutLabel,
  type Shortcut, type ShortcutHelpRow, type ShortcutReference,
} from "./shortcuts.js";

export type ShortcutHelpController = {
  isOpen: () => boolean;
  /** `typing` says a hardware keyboard opened it, so the filter takes focus even on touch screens. */
  toggle: (typing?: boolean) => void;
  close: () => void;
};

export type SingleKeyPreference = {
  enabled: () => boolean;
  set: (enabled: boolean) => void;
};

const singleKeyStorageKey = "pi-web-single-key-shortcuts";

/** Single-character shortcuts are on unless the user turned them off here. */
export function createSingleKeyPreference(): SingleKeyPreference {
  let enabled = true;
  try { enabled = localStorage.getItem(singleKeyStorageKey) !== "off"; } catch { /* storage unavailable */ }
  return {
    enabled: () => enabled,
    set(next) {
      enabled = next;
      try {
        if (next) localStorage.removeItem(singleKeyStorageKey);
        else localStorage.setItem(singleKeyStorageKey, "off");
      } catch { /* storage unavailable */ }
    },
  };
}

/** Keycaps for one key combination. */
export function keycaps(keys: string[]) {
  const group = document.createElement("span");
  group.className = "shortcutKeys";
  for (const key of keys) {
    const keycap = document.createElement("kbd");
    keycap.textContent = key;
    group.append(keycap);
  }
  return group;
}

/**
 * Put a shortcut in a control's tooltip and announce it to assistive tech.
 * The hint survives later title changes; `only` limits it to matching titles.
 */
export function attachShortcutHint(
  element: HTMLElement | null | undefined,
  shortcut: Pick<Shortcut, "key" | "mod" | "shift" | "alt"> | undefined,
  only?: (title: string) => boolean,
) {
  if (!element || !shortcut?.key) return;
  const suffix = ` (${shortcutLabel(shortcut)})`;
  const apply = () => {
    const title = element.getAttribute("title");
    if (!title || title.endsWith(suffix) || (only && !only(title))) return;
    element.setAttribute("title", `${title}${suffix}`);
  };
  apply();
  new MutationObserver(apply).observe(element, { attributes: true, attributeFilter: ["title"] });
  const aria = [shortcut.mod ? "Control" : "", shortcut.alt ? "Alt" : "", shortcut.shift === true ? "Shift" : "", shortcut.key].filter(Boolean).join("+");
  element.setAttribute("aria-keyshortcuts", aria);
}

function isSingleKeyRow(row: ShortcutHelpRow) {
  return row.bindings.every((binding) => binding.keys.length === 1 && binding.keys[0].length === 1);
}

export function createShortcutHelp(source: Shortcut[] | (() => Shortcut[]), options: {
  references?: ShortcutReference[];
  singleKeys?: SingleKeyPreference;
  /** Opens the command palette; shown as a footer action. */
  openPalette?: () => void;
  paletteShortcut?: Pick<Shortcut, "key" | "mod" | "shift" | "alt">;
} = {}): ShortcutHelpController {
  const dialog = document.createElement("dialog");
  dialog.className = "shortcutHelp";
  dialog.setAttribute("aria-labelledby", "shortcutHelpTitle");

  const header = document.createElement("header");
  const title = document.createElement("h2");
  title.id = "shortcutHelpTitle";
  title.textContent = "Keyboard shortcuts";
  const filter = document.createElement("input");
  filter.type = "search";
  filter.className = "shortcutHelpFilter";
  filter.placeholder = "Filter";
  filter.autocomplete = "off";
  filter.setAttribute("aria-label", "Filter shortcuts");
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "shortcutHelpClose";
  closeButton.title = "Close keyboard shortcuts";
  closeButton.setAttribute("aria-label", closeButton.title);
  closeButton.append(iconElement("x"));
  header.append(title, filter, closeButton);

  const list = document.createElement("div");
  list.className = "shortcutHelpList";
  // Columns live one level down: a height-limited scroller cannot also balance columns.
  const columns = document.createElement("div");
  columns.className = "shortcutHelpColumns";
  list.append(columns);
  const empty = document.createElement("p");
  empty.className = "shortcutHelpEmpty";
  empty.textContent = "No shortcut matches.";
  empty.hidden = true;

  const groups = new Map<string, { section: HTMLElement; rows: Array<{ row: ShortcutHelpRow; element: HTMLElement }> }>();
  /** Rebuilt each time help opens: extensions add and remove shortcuts with their contributions. */
  function renderRows() {
    groups.clear();
    columns.replaceChildren();
    const rows = shortcutHelpRows(typeof source === "function" ? source() : source, options.references);
    for (const row of rows) {
      let group = groups.get(row.group);
      if (!group) {
        const section = document.createElement("section");
        section.className = "shortcutHelpGroup";
        const heading = document.createElement("h3");
        heading.textContent = row.group;
        section.append(heading);
        columns.append(section);
        group = { section, rows: [] };
        groups.set(row.group, group);
      }
      const element = document.createElement("div");
      element.className = "shortcutHelpRow";
      element.classList.toggle("singleKey", isSingleKeyRow(row));
      const label = document.createElement("span");
      label.className = "shortcutHelpLabel";
      label.textContent = row.description;
      const keys = document.createElement("span");
      keys.className = "shortcutHelpKeys";
      keys.setAttribute("aria-label", row.bindings.map((binding) => `${binding.keys.join(" plus ")}${binding.note ? ` ${binding.note}` : ""}`).join(", or "));
      row.bindings.forEach((binding, index) => {
        if (index) {
          const or = document.createElement("span");
          or.className = "shortcutHelpOr";
          or.textContent = "or";
          keys.append(or);
        }
        keys.append(keycaps(binding.keys));
        if (binding.note) {
          const note = document.createElement("span");
          note.className = "shortcutHelpNote";
          note.textContent = binding.note;
          keys.append(note);
        }
      });
      element.append(label, keys);
      group.section.append(element);
      group.rows.push({ row, element });
    }
  }

  const footer = document.createElement("footer");
  if (options.singleKeys) {
    const toggle = document.createElement("label");
    toggle.className = "shortcutHelpToggle";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = options.singleKeys.enabled();
    const text = document.createElement("span");
    text.textContent = "Single-key shortcuts";
    toggle.title = "Shortcuts that are one character, such as . or G. They only act while you are not typing in a field.";
    toggle.append(checkbox, text);
    const sync = () => dialog.classList.toggle("singleKeysOff", !options.singleKeys!.enabled());
    checkbox.addEventListener("change", () => { options.singleKeys!.set(checkbox.checked); sync(); });
    sync();
    footer.append(toggle);
  }
  if (options.openPalette) {
    const palette = document.createElement("button");
    palette.type = "button";
    palette.className = "shortcutHelpPalette";
    palette.append(iconElement("search"));
    const text = document.createElement("span");
    text.textContent = "Search actions";
    palette.append(text);
    if (options.paletteShortcut) palette.append(keycaps(shortcutKeys(options.paletteShortcut)));
    palette.addEventListener("click", () => {
      close();
      options.openPalette!();
    });
    footer.append(palette);
  }

  list.append(empty);
  dialog.append(header, list);
  if (footer.childElementCount) dialog.append(footer);
  document.body.append(dialog);

  function applyFilter() {
    const query = filter.value.trim();
    let visible = 0;
    for (const [name, group] of groups) {
      let groupVisible = 0;
      for (const { row, element } of group.rows) {
        const keyText = row.bindings.map((binding) => binding.keys.join(" ")).join(" ");
        const match = !query || matchScore(`${row.description} ${name}`, query) > 0 || keyText.toLowerCase().includes(query.toLowerCase());
        element.hidden = !match;
        if (match) groupVisible += 1;
      }
      group.section.hidden = groupVisible === 0;
      visible += groupVisible;
    }
    empty.hidden = visible > 0;
  }
  filter.addEventListener("input", applyFilter);

  let restoreFocus: HTMLElement | null = null;
  const restore = () => {
    const target = restoreFocus;
    restoreFocus = null;
    if (target?.isConnected) target.focus();
  };
  // Restore focus at once on an explicit close, so whatever opens next (the
  // command palette) sees where the user really was.
  const close = () => {
    if (!dialog.open) return;
    dialog.close();
    restore();
  };
  const open = (typing = false) => {
    restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    filter.value = "";
    renderRows();
    applyFilter();
    dialog.showModal();
    list.scrollTop = 0;
    // Do not summon an on-screen keyboard just to read the list.
    if (typing) filter.focus();
    else if (!focusIfKeyboardFriendly(filter)) closeButton.focus();
  };

  closeButton.addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  // Escape closes the dialog natively; give focus back once the browser has settled.
  dialog.addEventListener("close", () => requestAnimationFrame(restore));

  return {
    isOpen: () => dialog.open,
    toggle: (typing) => dialog.open ? close() : open(typing),
    close,
  };
}
