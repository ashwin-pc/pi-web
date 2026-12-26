import { describe, expect, it } from "vitest";
import { normalizeBarActionResult, normalizeBarMenu, readBarActionAnswer, readBarMenu } from "../server/shared/barActions.js";

const checks = (name = "Header action") => ({
  name,
  budget: 20,
  text: (value: unknown, limit: number) => typeof value === "string" && value ? value.slice(0, limit) : undefined,
  key: (value: unknown) => typeof value === "string" && /^[a-z.-]+$/.test(value) ? value : undefined,
  panelExists: (key: string) => key === "notes",
});

describe("bar action results", () => {
  it("checks what a handler answered a click with", () => {
    expect(normalizeBarActionResult({ markdown: "# Done" }, checks())).toEqual({ markdown: "# Done" });
    expect(normalizeBarActionResult({ markdown: "x".repeat(50) }, checks())).toEqual({ markdown: "x".repeat(20) });
    expect(normalizeBarActionResult({ effects: [{ type: "open-panel", key: "notes" }] }, checks())).toEqual({ effects: [{ type: "open-panel", key: "notes" }] });
    // Both effects, in a fixed order, and nothing else carried through.
    expect(normalizeBarActionResult({ markdown: "ok", extra: 1, effects: [{ type: "open-command-palette", extra: 1 }, { type: "run-shell" }, { type: "open-panel", key: "notes" }] }, checks()))
      .toEqual({ markdown: "ok", effects: [{ type: "open-panel", key: "notes" }, { type: "open-command-palette" }] });
  });

  it("refuses an answer that shows and opens nothing, or opens a panel that is not there", () => {
    for (const empty of [undefined, null, {}, { markdown: "" }, { effects: [] }, { effects: [{ type: "run-shell" }] }, "text"]) {
      expect(() => normalizeBarActionResult(empty, checks())).toThrow("Header action returned no result");
    }
    expect(() => normalizeBarActionResult({ effects: [{ type: "open-panel", key: "nope" }] }, checks("Title bar item"))).toThrow('Title bar item returned unknown panel "nope"');
  });

  it("reads an answer back in the browser, leaving out anything malformed", () => {
    expect(readBarActionAnswer({ ok: true, label: "Recap", markdown: "# Done", effects: [{ type: "open-panel", key: "notes" }, { type: "open-command-palette" }] }))
      .toEqual({ label: "Recap", markdown: "# Done", panel: "notes", palette: true });
    expect(readBarActionAnswer({ label: 3, markdown: "", effects: [{ type: "open-panel" }, "x"] })).toEqual({ palette: false });
    expect(readBarActionAnswer(undefined)).toEqual({ palette: false });
  });

  it("checks a menu, text or HTML answer, and allows nothing after a pick or an action", () => {
    expect(normalizeBarActionResult({ menu: [{ label: "main", value: "main", checked: true }] }, checks())).toEqual({ menu: [{ label: "main", value: "main", checked: true }] });
    expect(normalizeBarActionResult({ html: "<p>hi</p>" }, checks())).toEqual({ html: "<p>hi</p>" });
    // One thing at a time.
    expect(() => normalizeBarActionResult({ markdown: "text", html: "<p>html</p>" }, checks())).toThrow("more than one of markdown, menu and html");
    expect(() => normalizeBarActionResult({ menu: [] }, checks("Title bar item"))).toThrow("Title bar item menu has no entries");
    // Answering a pick or an action, nothing is fine; a click still has to show something.
    expect(normalizeBarActionResult(undefined, checks(), true)).toEqual({});
    expect(() => normalizeBarActionResult(undefined, checks(), false)).toThrow("returned no result");
    expect(readBarActionAnswer({ label: "Model", menu: [{ label: "Fast", value: "fast" }], html: "<p>x</p>" }))
      .toEqual({ label: "Model", menu: [{ label: "Fast", value: "fast" }], html: "<p>x</p>", palette: false });
  });

  it("checks the menu a handler answers with", () => {
    const menu = (value: unknown) => normalizeBarMenu(value, "Header action");
    expect(menu(undefined)).toBeUndefined();
    expect(menu([
      { label: " main\n", value: "main", checked: true, extra: 1 },
      { label: "dev", value: "dev", checked: false, icon: "git-branch" },
      { label: "archived", value: "old", disabled: true },
    ])).toEqual([
      { label: "main", value: "main", checked: true },
      { label: "dev", value: "dev", icon: "git-branch", checked: false },
      { label: "archived", value: "old", disabled: true },
    ]);
    expect(menu(Array.from({ length: 80 }, (_, index) => ({ label: `Branch ${index}`, value: String(index) })))).toHaveLength(50);
    expect(() => menu("main")).toThrow("must be a list");
    expect(() => menu([])).toThrow("has no entries");
    expect(() => menu([{ value: "x" }])).toThrow("needs a label");
    expect(() => menu([{ label: "main" }])).toThrow('entry "main" needs a value');
    expect(() => menu([{ label: "main", value: "main", icon: "no-such-icon" }])).toThrow('unknown icon "no-such-icon"');
    // A value is handed back exactly as given, so one too long is refused rather than shortened.
    expect(menu([{ label: "x".repeat(200), value: "v".repeat(500) }])).toEqual([{ label: "x".repeat(80), value: "v".repeat(500) }]);
    expect(() => menu([{ label: "main", value: "v".repeat(501) }])).toThrow("value longer than 500 characters");
    // The browser re-reads it and drops what it cannot use.
    expect(readBarMenu([{ label: "main", value: "main", checked: true, icon: "no-such-icon" }, { label: "no value" }, "dev"]))
      .toEqual([{ label: "main", value: "main", checked: true }]);
    expect(readBarMenu([{ label: "no value" }])).toBeUndefined();
  });

});
