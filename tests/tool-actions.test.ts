import { describe, expect, it } from "vitest";
import { maxToolActionsPerCard, parseToolActions, toolActionsFor } from "../src/tools/toolActions.js";
import { parseToolAnnotations } from "../src/tools/toolAnnotations.js";
import { maxActivityActionCalls, parseCallNotes } from "../src/messages/activityActions.js";

const entry = (key: string, extra: Record<string, unknown> = {}) => ({ version: 1, key, slot: "tool-action", kind: "rendered", title: `Title ${key}`, ...extra });

describe("tool actions", () => {
  it("shows an icon alone, an icon with a label, or a label, and never an empty button", () => {
    expect(parseToolActions([
      entry("icon", { icon: "sparkles" }),
      entry("both", { icon: "sparkles", label: " Explain " }),
      entry("label", { label: "Explain" }),
      entry("title"),
      entry("unknown-icon", { icon: "not-an-icon" }),
    ])).toEqual([
      { key: "icon", title: "Title icon", label: undefined, icon: "sparkles", tools: undefined },
      { key: "both", title: "Title both", label: "Explain", icon: "sparkles", tools: undefined },
      { key: "label", title: "Title label", label: "Explain", icon: undefined, tools: undefined },
      { key: "title", title: "Title title", label: "Title title", icon: undefined, tools: undefined },
      { key: "unknown-icon", title: "Title unknown-icon", label: "Title unknown-icon", icon: undefined, tools: undefined },
    ]);
  });

  it("ignores entries it cannot use", () => {
    expect(parseToolActions("nope")).toEqual([]);
    expect(parseToolActions([null, {}, entry(""), { ...entry("static"), kind: "static" }, { ...entry("no-title"), title: " " }]))
      .toEqual([{ key: "no-title", title: "no-title", label: "no-title", icon: undefined, tools: undefined }]);
  });

  it("matches by tool name, with no filter meaning every tool, and caps the buttons on one card", () => {
    const actions = parseToolActions([
      entry("bash-only", { match: { tools: ["bash"] } }),
      entry("every"),
      entry("read-or-bash", { match: { tools: ["read", "bash", 7] } }),
    ]);
    expect(toolActionsFor(actions, "bash").map((action) => action.key)).toEqual(["bash-only", "every", "read-or-bash"]);
    expect(toolActionsFor(actions, "read").map((action) => action.key)).toEqual(["every", "read-or-bash"]);
    expect(toolActionsFor(actions, "edit").map((action) => action.key)).toEqual(["every"]);
    const many = parseToolActions(Array.from({ length: 7 }, (_, index) => entry(`a${index}`)));
    expect(toolActionsFor(many, "bash").map((action) => action.key)).toEqual(["a0", "a1", "a2", "a3"]);
    expect(maxToolActionsPerCard).toBe(4);
  });

  it("keeps the positions of notes that are in order and do not overlap", () => {
    expect(parseToolAnnotations({ arg: "command", items: [
      { start: 0, end: 4, note: "one" },
      { start: 2, end: 6, note: "overlaps the one before" },
      { start: 4, end: 4, note: "empty" }, { start: 5, end: 9 }, { start: "5", end: 9, note: "not a number" }, { start: 5.5, end: 9, note: "not whole" }, null,
      { start: 4, end: 9, note: "two" },
    ] })).toEqual({ arg: "command", items: [{ start: 0, end: 4, note: "one" }, { start: 4, end: 9, note: "two" }] });
    for (const value of [undefined, null, "notes", {}, { arg: "command" }, { arg: "", items: [{ start: 0, end: 1, note: "x" }] }, { arg: "command", items: [] }, { arg: 7, items: [{ start: 0, end: 1, note: "x" }] }]) {
      expect(parseToolAnnotations(value)).toBeUndefined();
    }
    const many = { arg: "command", items: Array.from({ length: 250 }, (_, index) => ({ start: index * 2, end: index * 2 + 1, note: "n" })) };
    expect(parseToolAnnotations(many)!.items).toHaveLength(200);
  });

  it("keeps a run's notes that name a call and say something", () => {
    expect(parseCallNotes({ calls: [{ toolCallId: "a", note: "one" }, { toolCallId: "", note: "no call" }, { toolCallId: "b" }, { toolCallId: 7, note: "x" }, null, { toolCallId: "c", note: "two" }] }))
      .toEqual([{ toolCallId: "a", note: "one" }, { toolCallId: "c", note: "two" }]);
    for (const value of [undefined, null, "notes", {}, { calls: "a" }, { calls: [] }, { calls: [{ toolCallId: "a" }] }, { arg: "command", items: [{ start: 0, end: 1, note: "x" }] }]) expect(parseCallNotes(value)).toBeUndefined();
    expect(parseCallNotes({ calls: Array.from({ length: 250 }, (_, index) => ({ toolCallId: `c${index}`, note: "n" })) })).toHaveLength(maxActivityActionCalls);
  });
});
