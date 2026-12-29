import { describe, expect, it, vi } from "vitest";
import { findToolCall, locateAnnotations, normalizeToolActionTools, runToolAction, TOOL_ACTION_MARKDOWN_LIMIT, TOOL_ANNOTATION_LIMIT, type ToolActionSpec } from "../server/extensions/toolAction.js";

const message = (value: Record<string, unknown>) => ({ type: "message", message: value });
const call = (id: string, name: string, args: unknown = {}) => ({ type: "toolCall", id, name, arguments: args });
const branch = [
  message({ role: "user", content: "Is the tree clean?" }),
  message({ role: "assistant", content: [{ type: "text", text: "Checking." }, call("done", "bash", { command: "git status" }), call("failed", "read", { path: "missing.ts" })] }),
  message({ role: "toolResult", toolCallId: "done", isError: false }),
  message({ role: "toolResult", toolCallId: "failed", isError: true }),
  { type: "compaction", summary: "earlier work" },
  message({ role: "assistant", content: [call("live", "bash", { command: "npm test" }), { type: "toolCall", id: "legacy", toolName: "edit", arguments: ["not", "an", "object"] }] }),
];

describe("tool action: finding the call in the session", () => {
  it("reads the tool, the arguments and the state from the branch", () => {
    expect(findToolCall(branch, "done")).toEqual({ toolCallId: "done", toolName: "bash", args: { command: "git status" }, state: "success" });
    expect(findToolCall(branch, "failed")).toEqual({ toolCallId: "failed", toolName: "read", args: { path: "missing.ts" }, state: "error" });
    // No result on the branch yet: the call is still running.
    expect(findToolCall(branch, "live")).toEqual({ toolCallId: "live", toolName: "bash", args: { command: "npm test" }, state: "running" });
    expect(findToolCall(branch, "legacy")).toEqual({ toolCallId: "legacy", toolName: "edit", args: {}, state: "running" });
  });

  it("finds nothing for an unknown or malformed id, or without a branch", () => {
    for (const id of ["missing", "", " done", "do\nne", "x".repeat(201), 7, undefined, null]) expect(findToolCall(branch, id)).toBeUndefined();
    for (const value of [undefined, null, "branch", {}, [null, {}, message({ role: "assistant", content: "text" })]]) expect(findToolCall(value, "done")).toBeUndefined();
    expect(findToolCall([message({ role: "assistant", content: [{ type: "toolCall", id: "unnamed" }] })], "unnamed")).toBeUndefined();
  });
});

describe("tool action: which tools it is offered on", () => {
  it("accepts a list of tool names, and no filter at all", () => {
    expect(normalizeToolActionTools(undefined)).toEqual([]);
    expect(normalizeToolActionTools({})).toEqual([]);
    expect(normalizeToolActionTools({ tools: ["bash", "read", "bash"] })).toEqual(["bash", "read"]);
  });

  it("rejects a filter that could never match as written", () => {
    for (const match of [{ tools: [] }, { tools: "bash" }, { tools: ["bash", 7] }, { tools: [" bash"] }, { tools: ["x".repeat(201)] }, { tools: Array.from({ length: 51 }, (_, index) => `tool-${index}`) }, "bash", null]) {
      expect(() => normalizeToolActionTools(match)).toThrow(/match\.tools/);
    }
  });
});

describe("tool action: notes on quotes from an argument", () => {
  const args = { command: "gh pr checks 7 2>&1 | sort | uniq -c; gh pr checks 7 2>&1 | rg fail", path: "a.ts", edits: [{ oldText: "sort" }], count: 7 };
  const notes = (items: unknown, arg: unknown = "command") => locateAnnotations({ target: { arg }, items }, args);

  it("finds each quote in the argument, in order, and gives its position", () => {
    expect(notes([
      { quote: "gh pr checks 7 2>&1", note: "Lists the checks." },
      { quote: " sort ", note: " Sorts\nthem. " },
      { quote: "uniq -c", note: "Counts each." },
      // The same quote again is the next occurrence, not the first.
      { quote: "gh pr checks 7 2>&1", note: "Lists them again." },
    ])).toEqual({ arg: "command", items: [
      { start: 0, end: 19, note: "Lists the checks." },
      { start: 22, end: 26, note: "Sortsthem." },
      { start: 29, end: 36, note: "Counts each." },
      { start: 38, end: 57, note: "Lists them again." },
    ] });
    for (const item of notes([{ quote: "rg fail", note: "x" }])!.items) expect(args.command.slice(item.start, item.end)).toBe("rg fail");
  });

  it("leaves out a quote that is not there, is out of order, or has no note", () => {
    expect(notes([
      { quote: "uniq -c", note: "Counts each." },
      { quote: "sort", note: "Out of order: it stands before the quote above." },
      { quote: "gh pr checks 8", note: "Reworded: not in the command." },
      { quote: "rg fail", note: " \n" }, { quote: "  ", note: "No quote." }, { quote: 7, note: "x" }, null, "rg fail",
      { quote: "rg fail", note: "Keeps the failures." },
    ])).toEqual({ arg: "command", items: [{ start: 29, end: 36, note: "Counts each." }, { start: 60, end: 67, note: "Keeps the failures." }] });
  });

  it("bounds the notes: 200 of them, each one line of at most 300 characters", () => {
    const many = { text: "ab ".repeat(TOOL_ANNOTATION_LIMIT + 50) };
    const located = locateAnnotations({ target: { arg: "text" }, items: Array.from({ length: TOOL_ANNOTATION_LIMIT + 50 }, () => ({ quote: "ab", note: "n".repeat(400) })) }, many)!;
    expect(located.items).toHaveLength(TOOL_ANNOTATION_LIMIT);
    expect(located.items[0].note).toHaveLength(300);
    expect(located.items[TOOL_ANNOTATION_LIMIT - 1]).toMatchObject({ start: (TOOL_ANNOTATION_LIMIT - 1) * 3 });
  });

  it("marks only an argument of the call whose value is text, and ignores any other target", () => {
    const items = [{ quote: "sort", note: "Sorts." }];
    // A list or a number is not text; `edits` is shown as JSON, where a quote may not stand as written.
    for (const arg of ["edits", "count", "missing", "constructor", "toString", "", " command", 7, null]) expect(notes(items, arg)).toBeUndefined();
    for (const raw of [undefined, null, "notes", {}, { target: "command", items }, { target: {}, items }, { target: { output: true }, items }, { target: { arg: "command" } }, { target: { arg: "command" }, items: "sort" }, { target: { arg: "command" }, items: [] }]) {
      expect(locateAnnotations(raw, args)).toBeUndefined();
    }
  });
});

describe("tool action: running it", () => {
  const action = (render: ToolActionSpec["render"], tools: string[] = [], extra: Partial<ToolActionSpec> = {}) => ({
    key: "fixture", tools, source: { slot: "tool-action", kind: "rendered", title: "Explain this", render, ...extra } as ToolActionSpec,
  });

  it("passes the session's record of the call and bounds the answer", async () => {
    const render = vi.fn(async () => ({ markdown: `${"x".repeat(TOOL_ACTION_MARKDOWN_LIMIT + 10)}` }));
    const signal = new AbortController().signal;
    const result = await runToolAction(action(render, ["bash"], { label: " Explain\n " }), branch, { toolCallId: "done", args: { command: "forged" } }, signal);
    expect(result.label).toBe("Explain");
    expect(result.markdown).toHaveLength(TOOL_ACTION_MARKDOWN_LIMIT);
    expect(render).toHaveBeenCalledWith({ context: { toolCallId: "done", toolName: "bash", args: { command: "git status" }, state: "success" }, signal });
    await expect(runToolAction(action(() => ({ markdown: "ok\u0000 \n" })), branch, { toolCallId: "live" })).resolves.toEqual({ label: "Explain this", markdown: "ok" });
    expect((await runToolAction(action(() => ({ markdown: "ok" }), [], { title: " " }), branch, { toolCallId: "live" })).label).toBe("fixture");
  });

  it("refuses a call it cannot name, cannot find, or does not match, before calling the handler", async () => {
    const render = vi.fn(() => ({ markdown: "never" }));
    for (const context of [undefined, null, "done", {}, { toolCallId: "" }, { toolCallId: 7 }]) {
      await expect(runToolAction(action(render), branch, context)).rejects.toMatchObject({ message: "Invalid tool call", status: 400 });
    }
    await expect(runToolAction(action(render), branch, { toolCallId: "missing" })).rejects.toMatchObject({ message: "Tool call not found in this session", status: 404 });
    await expect(runToolAction(action(render), undefined, { toolCallId: "done" })).rejects.toMatchObject({ status: 404 });
    await expect(runToolAction(action(render, ["read"]), branch, { toolCallId: "done" })).rejects.toMatchObject({ message: "Tool action does not match this tool", status: 400 });
    expect(render).not.toHaveBeenCalled();
  });

  it("returns the notes it could place with the Markdown, or on their own", async () => {
    const annotations = { target: { arg: "command" }, items: [{ quote: "status", note: "Shows the tree." }, { quote: "forged", note: "Not in the session's command." }] };
    await expect(runToolAction(action(() => ({ markdown: "Checks the tree.", annotations })), branch, { toolCallId: "done", args: { command: "forged" } }))
      .resolves.toEqual({ label: "Explain this", markdown: "Checks the tree.", annotations: { arg: "command", items: [{ start: 4, end: 10, note: "Shows the tree." }] } });
    await expect(runToolAction(action(() => ({ annotations })), branch, { toolCallId: "done" }))
      .resolves.toEqual({ label: "Explain this", markdown: "", annotations: { arg: "command", items: [{ start: 4, end: 10, note: "Shows the tree." }] } });
    // Notes that cannot be placed are dropped without failing the answer; alone, they are no answer.
    const lost = { target: { arg: "path" }, items: annotations.items };
    await expect(runToolAction(action(() => ({ markdown: "Checks the tree.", annotations: lost })), branch, { toolCallId: "done" })).resolves.toEqual({ label: "Explain this", markdown: "Checks the tree." });
    await expect(runToolAction(action(() => ({ annotations: lost })), branch, { toolCallId: "done" })).rejects.toThrow("Tool action returned no result");
  });

  it("treats an empty answer as a failure, and lets a handler's error through", async () => {
    for (const empty of [undefined, {}, { markdown: "  \n" }, { markdown: 7 }]) {
      await expect(runToolAction(action(() => empty as never), branch, { toolCallId: "done" })).rejects.toThrow("Tool action returned no result");
    }
    await expect(runToolAction(action(() => { throw new Error("model unavailable"); }), branch, { toolCallId: "done" })).rejects.toThrow("model unavailable");
  });
});
