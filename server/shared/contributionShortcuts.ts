/**
 * Keyboard shortcuts that an extension declares for its own contribution.
 * The extension owns the choice of key; pi-web owns what the key does for that
 * kind of contribution (open the panel, start the capture) and where it may fire.
 */
export type ContributionShortcut = {
  /** One visible character, stored in lower case, or a function key "F1" to "F12". */
  key: string;
  /** Ctrl on Windows and Linux, Command on macOS. Needed for a key that works while typing. */
  mod?: true;
  /** Only together with `mod`, and only for a letter or a function key. */
  shift?: true;
};

export const maxContributionShortcuts = 4;

const functionKey = /^f([1-9]|1[0-2])$/i;

function normalizeOne(value: unknown): ContributionShortcut {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("A shortcut must be an object such as { key: \"n\" } or { key: \"n\", mod: true }");
  const raw = value as Record<string, unknown>;
  for (const name of ["mod", "shift"] as const) {
    if (raw[name] !== undefined && typeof raw[name] !== "boolean") throw new TypeError(`Shortcut ${name} must be a boolean`);
  }
  if (typeof raw.key !== "string") throw new TypeError("Shortcut key must be a string");
  const isFunctionKey = functionKey.test(raw.key);
  // One visible character: no whitespace, no control characters, no key names such as "Enter".
  const isCharacter = [...raw.key].length === 1 && !/[\s\u0000-\u001F\u007F-\u009F]/u.test(raw.key);
  if (!isFunctionKey && !isCharacter) throw new TypeError("Shortcut key must be one visible character or F1 to F12");
  if (raw.shift && !raw.mod) throw new TypeError("Shortcut shift needs mod; without mod, declare the character that Shift types");
  // Shift changes which symbol a key types ("," becomes "<"), so a symbol with
  // shift could never match. A letter or a function key stays the same key.
  const isLetter = isCharacter && raw.key.toLowerCase() !== raw.key.toUpperCase();
  if (raw.shift && !isFunctionKey && !isLetter) throw new TypeError("Shortcut shift is only for letters and F1 to F12; for a symbol, declare the character that Shift types");
  return {
    key: isFunctionKey ? raw.key.toUpperCase() : raw.key.toLowerCase(),
    ...(raw.mod ? { mod: true as const } : {}),
    ...(raw.shift ? { shift: true as const } : {}),
  };
}

/** Validate a declared `shortcut` (one or a short list). Throws TypeError on an unusable value. */
export function normalizeContributionShortcuts(value: unknown): ContributionShortcut[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  if (list.length > maxContributionShortcuts) throw new TypeError(`A contribution can declare at most ${maxContributionShortcuts} shortcuts`);
  const seen = new Set<string>();
  return list.map(normalizeOne).filter((shortcut) => {
    const id = contributionShortcutId(shortcut);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Identity of a key combination, for spotting two declarations of the same keys. */
export function contributionShortcutId(shortcut: { key?: string; mod?: boolean; shift?: boolean | "any"; alt?: boolean }) {
  return `${shortcut.mod ? "mod+" : ""}${shortcut.alt ? "alt+" : ""}${shortcut.shift === true ? "shift+" : ""}${(shortcut.key || "").toLowerCase()}`;
}

/** Read shortcuts from a published contribution without trusting its shape. */
export function readContributionShortcuts(value: unknown): ContributionShortcut[] {
  try { return normalizeContributionShortcuts(value); } catch { return []; }
}
