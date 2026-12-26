import { describe, expect, it } from "vitest";
import { normalizeBarActionResult, readBarActionAnswer } from "../server/shared/barActions.js";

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
});
