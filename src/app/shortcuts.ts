export type ShortcutScope = string;

export type ShortcutContext = {
  /** Absent when the action is run from the command palette. */
  event?: KeyboardEvent;
  activeScopes: ShortcutScope[];
  scope: ShortcutScope;
};

export type Shortcut = {
  id: string;
  /** Omit for an action that is only reachable from the command palette. */
  key?: string;
  /** Shown in shortcut help and the command palette. Entries without one are hidden. */
  description?: string;
  /** Heading the action is listed under. */
  group?: string;
  /** Short qualifier shown beside the keys, such as "in composer". */
  note?: string;
  scope?: ShortcutScope;
  scopes?: ShortcutScope[];
  mod?: boolean;
  /**
   * "any" accepts the key with or without Shift, for a character such as "?"
   * that needs Shift on some keyboard layouts and not on others.
   */
  shift?: boolean | "any";
  alt?: boolean;
  allowInEditable?: boolean;
  /** Stay active while a modal dialog, the folder picker or fullscreen owns the screen. */
  allowInOverlay?: boolean;
  repeat?: boolean;
  /** Set false to keep a described shortcut out of the command palette. */
  palette?: boolean;
  /**
   * Return false to leave the action out of shortcut help and the command
   * palette, for a feature that is not installed (as opposed to one that
   * merely cannot run right now).
   */
  listed?: () => boolean;
  when?: (context: ShortcutContext) => boolean;
  run: (event: KeyboardEvent | undefined, context: ShortcutContext) => void | Promise<void>;
};

/** A help-only row for a key the app handles elsewhere (for example Escape). */
export type ShortcutReference = {
  description: string;
  group: string;
  keys: string[];
  note?: string;
};

export function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  const editable = target.closest("input, textarea, select, [contenteditable]");
  if (!editable) return false;
  if (editable instanceof HTMLInputElement) {
    const type = editable.type.toLowerCase();
    return !["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"].includes(type);
  }
  return true;
}

/** A shortcut made of one printable character and no modifier, such as "." or "g". */
export function isSingleKeyShortcut(shortcut: Pick<Shortcut, "key" | "mod" | "alt">) {
  return Boolean(shortcut.key) && shortcut.key!.length === 1 && !shortcut.mod && !shortcut.alt;
}

export function matchesShortcut(
  shortcut: Pick<Shortcut, "key" | "mod" | "shift" | "alt">,
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
) {
  if (!shortcut.key || event.key.toLowerCase() !== shortcut.key.toLowerCase()) return false;
  if (Boolean(shortcut.mod) !== (event.metaKey || event.ctrlKey)) return false;
  if (Boolean(shortcut.alt) !== event.altKey) return false;
  if (shortcut.shift !== "any" && Boolean(shortcut.shift) !== event.shiftKey) return false;
  return true;
}

function shortcutScopes(shortcut: Shortcut) {
  return shortcut.scopes || [shortcut.scope || "global"];
}

function activeShortcutScopes(scopes: ShortcutScope[] = []) {
  const result = scopes.filter(Boolean);
  if (!result.includes("global")) result.push("global");
  return result;
}

export type ShortcutEnvironment = {
  getScopes?: (event?: KeyboardEvent) => ShortcutScope[];
  /** True while a modal surface owns the screen; see `Shortcut.allowInOverlay`. */
  isOverlayOpen?: () => boolean;
  /** Lets the user turn off shortcuts that are a single character. */
  singleKeysEnabled?: () => boolean;
  onError?: (error: unknown) => void;
};

/**
 * How a key that an extension declared is matched.
 * - A chord works while typing; a single key does not.
 * - A character that is not a letter accepts either Shift state, alone or in a
 *   chord, because the character already says whether Shift was needed to type
 *   it ("!" is Shift+1 on a US keyboard; a digit needs Shift on AZERTY).
 * - A letter or a function key matches the declared Shift state exactly:
 *   Shift+N is not the "n" key.
 */
export function contributedShortcutBinding(shortcut: { key: string; mod?: boolean; shift?: boolean }): Pick<Shortcut, "key" | "mod" | "shift" | "allowInEditable"> {
  const symbol = [...shortcut.key].length === 1 && shortcut.key.toLowerCase() === shortcut.key.toUpperCase();
  return {
    key: shortcut.key,
    ...(shortcut.mod ? { mod: true } : {}),
    ...(symbol ? { shift: "any" as const } : shortcut.shift ? { shift: true } : {}),
    allowInEditable: Boolean(shortcut.mod),
  };
}

/** Whether an action can run right now, ignoring which key was pressed. */
export function shortcutAvailability(shortcut: Shortcut, environment: ShortcutEnvironment, event?: KeyboardEvent): ShortcutContext | undefined {
  if (!shortcut.allowInOverlay && environment.isOverlayOpen?.()) return undefined;
  const activeScopes = activeShortcutScopes(environment.getScopes?.(event));
  const scope = activeScopes.find((candidate) => shortcutScopes(shortcut).includes(candidate));
  if (!scope) return undefined;
  const context = { event, activeScopes, scope };
  if (shortcut.when && !shortcut.when(context)) return undefined;
  return context;
}

/**
 * `shortcuts` may be a function, read on every key press, so that keys declared
 * by extensions can come and go with their contributions.
 */
export function initKeyboardShortcuts(source: Shortcut[] | (() => Shortcut[]), environment: ShortcutEnvironment = {}) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const shortcuts = typeof source === "function" ? source() : source;

    const inEditable = isEditableTarget(event.target);
    const overlayOpen = Boolean(environment.isOverlayOpen?.());
    const activeScopes = activeShortcutScopes(environment.getScopes?.(event));
    for (const scope of activeScopes) {
      for (const shortcut of shortcuts) {
        if (!shortcutScopes(shortcut).includes(scope)) continue;
        if (!matchesShortcut(shortcut, event)) continue;
        if (event.repeat && !shortcut.repeat) continue;
        if (inEditable && !shortcut.allowInEditable) continue;
        if (overlayOpen && !shortcut.allowInOverlay) continue;
        if (isSingleKeyShortcut(shortcut) && environment.singleKeysEnabled?.() === false) continue;

        const context = { event, activeScopes, scope };
        if (shortcut.when && !shortcut.when(context)) continue;

        event.preventDefault();
        void Promise.resolve(shortcut.run(event, context)).catch((error) => environment.onError?.(error));
        return;
      }
    }
  };

  document.addEventListener("keydown", onKeyDown);
  return () => document.removeEventListener("keydown", onKeyDown);
}

/** Run an action from the command palette. Returns false if it is not available. */
export function runShortcut(shortcut: Shortcut, environment: ShortcutEnvironment = {}) {
  const context = shortcutAvailability(shortcut, environment);
  if (!context) return false;
  void Promise.resolve(shortcut.run(undefined, context)).catch((error) => environment.onError?.(error));
  return true;
}

const namedKeys: Record<string, string> = {
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  enter: "Enter",
  escape: "Esc",
  " ": "Space",
};

export function usesCommandKey(platform = typeof navigator === "undefined" ? "" : navigator.platform) {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/** The keycaps for one shortcut, in the order they are pressed. */
export function shortcutKeys(shortcut: Pick<Shortcut, "key" | "mod" | "shift" | "alt">, mac = usesCommandKey()) {
  if (!shortcut.key) return [];
  const keys: string[] = [];
  if (shortcut.mod) keys.push(mac ? "⌘" : "Ctrl");
  if (shortcut.alt) keys.push(mac ? "⌥" : "Alt");
  if (shortcut.shift === true) keys.push(mac ? "⇧" : "Shift");
  keys.push(namedKeys[shortcut.key.toLowerCase()] || (shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key));
  return keys;
}

/** Compact text for tooltips: "⌘⇧O" on a Mac, "Ctrl+Shift+O" elsewhere. */
export function shortcutLabel(shortcut: Pick<Shortcut, "key" | "mod" | "shift" | "alt">, mac = usesCommandKey()) {
  return shortcutKeys(shortcut, mac).join(mac ? "" : "+");
}

export type ShortcutHelpRow = {
  description: string;
  group: string;
  /** Alternative key combinations that run the same action. */
  bindings: Array<{ keys: string[]; note?: string }>;
};

export const defaultShortcutGroup = "General";

/**
 * Rows for shortcut help: one per action, in first-seen order, with every key
 * that runs it. Shortcuts that share a description and group are one action.
 */
export function shortcutHelpRows(shortcuts: Shortcut[], references: ShortcutReference[] = [], mac = usesCommandKey()): ShortcutHelpRow[] {
  const rows = new Map<string, ShortcutHelpRow>();
  const add = (description: string, group: string, keys: string[], note?: string) => {
    const id = `${group}\n${description}`;
    const row = rows.get(id) || { description, group, bindings: [] };
    rows.set(id, row);
    if (!row.bindings.some((binding) => binding.keys.join(" ") === keys.join(" "))) row.bindings.push({ keys, ...(note ? { note } : {}) });
  };
  for (const shortcut of shortcuts) {
    if (!shortcut.description || !shortcut.key || shortcut.listed?.() === false) continue;
    add(shortcut.description, shortcut.group || defaultShortcutGroup, shortcutKeys(shortcut, mac), shortcut.note);
  }
  for (const reference of references) add(reference.description, reference.group, reference.keys, reference.note);
  return [...rows.values()];
}

/**
 * Rank `text` against a typed query. Every query word must appear; a word that
 * starts the text or one of its words ranks above one found mid-word.
 * Returns 0 for no match.
 */
export function matchScore(text: string, query: string) {
  const haystack = text.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  let score = 0;
  for (const word of words) {
    const index = haystack.indexOf(word);
    if (index < 0) return 0;
    if (index === 0) score += 4;
    else if (/[\s\-_/.:([]/.test(haystack[index - 1])) score += 2;
    else score += 1;
  }
  return score + (haystack === query.trim().toLowerCase() ? 4 : 0);
}
