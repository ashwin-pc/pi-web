import { describe, expect, it } from "vitest";
import { contributionShortcutId, normalizeContributionShortcuts, readContributionShortcuts } from "../server/shared/contributionShortcuts.js";

describe("extension-declared shortcuts", () => {
  it("accepts one shortcut or a short list, and stores keys in one form", () => {
    expect(normalizeContributionShortcuts(undefined)).toEqual([]);
    expect(normalizeContributionShortcuts({ key: "N" })).toEqual([{ key: "n" }]);
    expect(normalizeContributionShortcuts([{ key: "," }, { key: ",", mod: true }, { key: "n", mod: true, shift: true }, { key: "f6" }]))
      .toEqual([{ key: "," }, { key: ",", mod: true }, { key: "n", mod: true, shift: true }, { key: "F6" }]);
    expect(normalizeContributionShortcuts([{ key: "<", mod: true }, { key: "F6", mod: true, shift: true }]))
      .toEqual([{ key: "<", mod: true }, { key: "F6", mod: true, shift: true }]);
    // false is the same as absent, and a repeated combination is declared once.
    expect(normalizeContributionShortcuts([{ key: "n", mod: false, shift: false }, { key: "N" }])).toEqual([{ key: "n" }]);
  });

  it("rejects keys that cannot be a shortcut, so the author hears about it at registration", () => {
    for (const bad of [
      "n", [["n"]], { key: 1 }, { key: "" }, { key: "Enter" }, { key: "Escape" }, { key: " " }, { key: "ab" }, { key: "F13" },
      { key: "n", mod: "yes" }, { key: "n", shift: true },
      // Shift+, types "<", so "," with shift could never match; declare "<" instead.
      { key: ",", mod: true, shift: true }, { key: "1", mod: true, shift: true },
      [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }, { key: "e" }],
    ]) expect(() => normalizeContributionShortcuts(bad), JSON.stringify(bad)).toThrow(TypeError);
  });

  it("reads a published value without throwing", () => {
    expect(readContributionShortcuts([{ key: "n" }])).toEqual([{ key: "n" }]);
    expect(readContributionShortcuts({ key: "Enter" })).toEqual([]);
    expect(readContributionShortcuts("nonsense")).toEqual([]);
  });

  it("identifies a key combination the same way for core and extension shortcuts", () => {
    expect(contributionShortcutId({ key: "G" })).toBe(contributionShortcutId({ key: "g" }));
    expect(contributionShortcutId({ key: "k", mod: true })).toBe("mod+k");
    expect(contributionShortcutId({ key: "O", mod: true, shift: true })).toBe("mod+shift+o");
    // "?" accepts either Shift state in core; it is still the "?" key.
    expect(contributionShortcutId({ key: "?", shift: "any" })).toBe("?");
    expect(contributionShortcutId({ key: "n" })).not.toBe(contributionShortcutId({ key: "n", mod: true }));
  });
});
