import { describe, expect, it, vi } from "vitest";
import { rankPaletteItems, type PaletteItem } from "../src/app/commandPalette.js";
import {
  contributedShortcutBinding, isSingleKeyShortcut, matchesShortcut, matchScore, runShortcut, shortcutAvailability, shortcutHelpRows, shortcutKeys, shortcutLabel,
  type Shortcut,
} from "../src/app/shortcuts.js";

function key(key: string, modifiers: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) {
  return { key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...modifiers };
}

describe("shortcut matching", () => {
  it("matches letters without regard to case, but only with the declared modifiers", () => {
    const pin = { key: "p", mod: true, shift: true };
    expect(matchesShortcut(pin, key("P", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(matchesShortcut(pin, key("P", { metaKey: true, shiftKey: true }))).toBe(true);
    expect(matchesShortcut(pin, key("p", { ctrlKey: true }))).toBe(false);
    expect(matchesShortcut(pin, key("P", { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
  });

  it("keeps a bare letter apart from its shifted and modified forms", () => {
    const overview = { key: "o" };
    expect(matchesShortcut(overview, key("o"))).toBe(true);
    expect(matchesShortcut(overview, key("O", { shiftKey: true }))).toBe(false);
    expect(matchesShortcut(overview, key("o", { ctrlKey: true }))).toBe(false);
  });

  it("matches a digit or a symbol in either Shift state, since layouts differ on which need Shift", () => {
    // "?" is Shift+/ on a US keyboard and unshifted on others.
    expect(matchesShortcut({ key: "?" }, key("?", { shiftKey: true }))).toBe(true);
    expect(matchesShortcut({ key: "?" }, key("?"))).toBe(true);
    // "." and the digits need Shift on French AZERTY.
    expect(matchesShortcut({ key: "." }, key("."))).toBe(true);
    expect(matchesShortcut({ key: "." }, key(".", { shiftKey: true }))).toBe(true);
    expect(matchesShortcut({ key: "2" }, key("2", { shiftKey: true }))).toBe(true);
    // Shift on the same layout types another character, which is another key.
    expect(matchesShortcut({ key: "." }, key(">", { shiftKey: true }))).toBe(false);
    expect(matchesShortcut({ key: "2" }, key("@", { shiftKey: true }))).toBe(false);
    // The other modifiers still count.
    expect(matchesShortcut({ key: ",", mod: true }, key(",", { metaKey: true }))).toBe(true);
    expect(matchesShortcut({ key: "," }, key(",", { metaKey: true }))).toBe(false);
    expect(matchesShortcut({ key: "." }, key(".", { altKey: true }))).toBe(false);
    // In a chord too: "<" is Ctrl+Shift+, on a US keyboard.
    expect(matchesShortcut({ key: "<", mod: true }, key("<", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(matchesShortcut({ key: "<", mod: true }, key(",", { ctrlKey: true }))).toBe(false);
  });

  it("matches a named key with the declared Shift state exactly", () => {
    expect(matchesShortcut({ key: "ArrowLeft", mod: true, shift: true }, key("ArrowLeft", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(matchesShortcut({ key: "ArrowLeft", mod: true, shift: true }, key("ArrowLeft", { ctrlKey: true }))).toBe(false);
    expect(matchesShortcut({ key: "Escape" }, key("Escape", { shiftKey: true }))).toBe(false);
    expect(matchesShortcut({ key: "F2" }, key("F2", { shiftKey: true }))).toBe(false);
  });

  it("never matches an action that has no key", () => {
    expect(matchesShortcut({}, key("Enter"))).toBe(false);
  });

  it("recognises single-character shortcuts, which the user can turn off", () => {
    expect(isSingleKeyShortcut({ key: "." })).toBe(true);
    expect(isSingleKeyShortcut({ key: "g" })).toBe(true);
    expect(isSingleKeyShortcut({ key: ",", mod: true })).toBe(false);
    expect(isSingleKeyShortcut({ key: "F2" })).toBe(false);
    expect(isSingleKeyShortcut({ key: "Escape" })).toBe(false);
    expect(isSingleKeyShortcut({})).toBe(false);
  });
});

describe("keys declared by extensions", () => {
  it("lets a chord work while typing and keeps a single key out of text fields", () => {
    expect(contributedShortcutBinding({ key: "n" })).toEqual({ key: "n", allowInEditable: false });
    expect(contributedShortcutBinding({ key: "n", mod: true, shift: true })).toEqual({ key: "n", mod: true, shift: true, allowInEditable: true });
  });

  it("matches a declared symbol like one of pi-web's own, and a declared letter exactly", () => {
    // "!" is Shift+1 on a US keyboard; the declaration cannot say so, and need not.
    const bang = contributedShortcutBinding({ key: "!" });
    expect(matchesShortcut(bang, key("!", { shiftKey: true }))).toBe(true);
    expect(matchesShortcut(bang, key("!"))).toBe(true);
    expect(matchesShortcut(bang, key("!", { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(shortcutKeys(bang, false)).toEqual(["!"]);
    const less = contributedShortcutBinding({ key: "<", mod: true });
    expect(matchesShortcut(less, key("<", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(shortcutKeys(less, false)).toEqual(["Ctrl", "<"]);
    // For a letter, Shift is a modifier and must be declared.
    expect(matchesShortcut(contributedShortcutBinding({ key: "n" }), key("N", { shiftKey: true }))).toBe(false);
    expect(matchesShortcut(contributedShortcutBinding({ key: "n", mod: true }), key("N", { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(matchesShortcut(contributedShortcutBinding({ key: "n", mod: true, shift: true }), key("N", { ctrlKey: true, shiftKey: true }))).toBe(true);
  });
});

describe("shortcut labels", () => {
  it("names keys for each platform", () => {
    const newSession = { key: "o", mod: true, shift: true };
    expect(shortcutKeys(newSession, true)).toEqual(["⌘", "⇧", "O"]);
    expect(shortcutKeys(newSession, false)).toEqual(["Ctrl", "Shift", "O"]);
    expect(shortcutLabel(newSession, true)).toBe("⌘⇧O");
    expect(shortcutLabel(newSession, false)).toBe("Ctrl+Shift+O");
    expect(shortcutKeys({ key: "ArrowLeft", mod: true, shift: true }, false)).toEqual(["Ctrl", "Shift", "←"]);
    expect(shortcutKeys({ key: "Escape" }, false)).toEqual(["Esc"]);
    expect(shortcutKeys({ key: "F2" }, false)).toEqual(["F2"]);
    expect(shortcutKeys({ key: "?" }, false)).toEqual(["?"]);
    expect(shortcutKeys({}, false)).toEqual([]);
  });
});

describe("shortcut help rows", () => {
  const run = () => undefined;

  it("lists one row per action with every key that runs it, and skips hidden or keyless entries", () => {
    const rows = shortcutHelpRows([
      { id: "stop.composer", key: "Escape", description: "Stop response", group: "Composer", note: "in composer", run },
      { id: "hidden", key: "1", run },
      { id: "stop", key: ".", mod: true, description: "Stop response", group: "Composer", run },
      { id: "palette-only", description: "Copy session link", group: "Sessions", run },
      { id: "git", key: "g", description: "Git", run },
    ], [{ description: "Close panel or dialog", group: "App", keys: ["Esc"] }], false);
    expect(rows).toEqual([
      { description: "Stop response", group: "Composer", bindings: [{ keys: ["Esc"], note: "in composer" }, { keys: ["Ctrl", "."] }] },
      { description: "Git", group: "General", bindings: [{ keys: ["G"] }] },
      { description: "Close panel or dialog", group: "App", bindings: [{ keys: ["Esc"] }] },
    ]);
  });

  it("does not repeat a key registered twice for the same action", () => {
    const rows = shortcutHelpRows([
      { id: "a", key: ",", description: "Dictate", group: "Composer", run },
      { id: "b", key: ",", description: "Dictate", group: "Composer", run },
    ], [], false);
    expect(rows[0].bindings).toEqual([{ keys: [","] }]);
  });
});

describe("shortcut availability", () => {
  const shortcut = (overrides: Partial<Shortcut> = {}): Shortcut => ({ id: "test", key: "g", run: vi.fn(), ...overrides });

  it("requires an active scope and a passing condition", () => {
    expect(shortcutAvailability(shortcut(), {})).toMatchObject({ scope: "global" });
    expect(shortcutAvailability(shortcut({ scope: "composer" }), {})).toBeUndefined();
    expect(shortcutAvailability(shortcut({ scope: "composer" }), { getScopes: () => ["composer"] })).toMatchObject({ scope: "composer" });
    expect(shortcutAvailability(shortcut({ when: () => false }), {})).toBeUndefined();
  });

  it("is blocked by a modal surface unless the shortcut opts in", () => {
    const environment = { isOverlayOpen: () => true };
    expect(shortcutAvailability(shortcut(), environment)).toBeUndefined();
    expect(shortcutAvailability(shortcut({ allowInOverlay: true }), environment)).toBeDefined();
  });

  it("runs an available action without a keyboard event and reports an unavailable one", () => {
    const available = shortcut();
    expect(runShortcut(available, {})).toBe(true);
    expect(available.run).toHaveBeenCalledWith(undefined, expect.objectContaining({ scope: "global" }));
    const unavailable = shortcut({ when: () => false });
    expect(runShortcut(unavailable, {})).toBe(false);
    expect(unavailable.run).not.toHaveBeenCalled();
  });

  it("routes a failed action to the error handler", async () => {
    const onError = vi.fn();
    const failure = new Error("nope");
    runShortcut(shortcut({ run: () => Promise.reject(failure) }), { onError });
    await Promise.resolve();
    await Promise.resolve();
    expect(onError).toHaveBeenCalledWith(failure);
  });
});

describe("search ranking", () => {
  it("requires every word and prefers matches at the start of the text or of a word", () => {
    expect(matchScore("New session", "")).toBeGreaterThan(0);
    expect(matchScore("New session", "git")).toBe(0);
    expect(matchScore("New session in another folder", "new folder")).toBeGreaterThan(0);
    expect(matchScore("New session in another folder", "new zebra")).toBe(0);
    expect(matchScore("Git", "git")).toBeGreaterThan(matchScore("Digital notes", "git"));
    expect(matchScore("Toggle sessions drawer", "sess")).toBeGreaterThan(matchScore("Reassess", "sess"));
  });

  const item = (id: string, title: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({ id, title, group: "Sessions", run: () => undefined, ...extra });

  it("with no query, lists actions in order with unavailable ones last and no sessions", () => {
    const actions = [item("a", "Rename session", { disabled: true }), item("b", "New session"), item("c", "Git")];
    expect(rankPaletteItems(actions, [item("s", "Fix the drawer")], "").map(({ id }) => id)).toEqual(["b", "c", "a"]);
  });

  it("with a query, ranks actions and sessions together, title matches first and unavailable last", () => {
    const actions = [
      item("drawer", "Toggle sessions drawer"),
      item("rename", "Rename session", { disabled: true }),
      item("git", "Git", { group: "Panels" }),
    ];
    const sessions = [item("s1", "Session drawer polish", { group: "Go to session", detail: "pi-web" })];
    expect(rankPaletteItems(actions, sessions, "session").map(({ id }) => id)).toEqual(["s1", "drawer", "rename"]);
    // A group or folder match finds the item, but ranks below a title match.
    expect(rankPaletteItems(actions, sessions, "pi-web").map(({ id }) => id)).toEqual(["s1"]);
    expect(rankPaletteItems(actions, sessions, "panels").map(({ id }) => id)).toEqual(["git"]);
    expect(rankPaletteItems(actions, sessions, "zzz")).toEqual([]);
    // Keywords are searched but not shown: a session is found by words its 80-character title cut off.
    const cut = [item("s2", "Compare the two layouts and tell me which one…", { group: "Go to session", keywords: "Compare the two layouts and tell me which one reads better on a foldable" })];
    expect(rankPaletteItems(actions, cut, "foldable").map(({ id }) => id)).toEqual(["s2"]);
  });
});
