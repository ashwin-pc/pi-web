import { describe, expect, it, vi } from "vitest";
import { ACTIVITY_ACTION_CALL_LIMIT, findToolCalls, placeCallNotes, runActivityAction, type ActivityActionSpec } from "../server/extensions/activityAction.js";
import { TOOL_ACTION_MARKDOWN_LIMIT } from "../server/extensions/toolAction.js";

const message = (value: Record<string, unknown>) => ({ type: "message", message: value });
const call = (id: string, name: string, args: unknown = {}) => ({ type: "toolCall", id, name, arguments: args });
const branch = [
  message({ role: "user", content: "Make it live." }),
  message({ role: "assistant", content: [call("fetch", "bash", { command: "git fetch" }), call("read", "read", { path: "README.md" })] }),
  message({ role: "toolResult", toolCallId: "fetch", isError: false }),
  message({ role: "toolResult", toolCallId: "read", isError: true }),
  message({ role: "assistant", content: [call("build", "bash", { command: "npm run build" })] }),
];
const fetched = { toolCallId: "fetch", toolName: "bash", args: { command: "git fetch" }, state: "success" };
const read = { toolCallId: "read", toolName: "read", args: { path: "README.md" }, state: "error" };
const building = { toolCallId: "build", toolName: "bash", args: { command: "npm run build" }, state: "running" };

describe("activity action: finding the run's calls in the session", () => {
  it("reads each named call from the branch, in the order given", () => {
    expect(findToolCalls(branch, ["fetch", "read", "build"])).toEqual([fetched, read, building]);
    expect(findToolCalls(branch, ["build", "fetch"])).toEqual([building, fetched]);
  });

  it("refuses a list it cannot use, and a call the session does not hold", () => {
    for (const ids of [undefined, null, "fetch", {}, [], ["fetch", "fetch"], ["fetch", 7], ["fetch", " read"], ["fetch", ""], Array.from({ length: ACTIVITY_ACTION_CALL_LIMIT + 1 }, (_, index) => `call-${index}`)]) {
      expect(findToolCalls(branch, ids)).toBeUndefined();
    }
    expect(() => findToolCalls(branch, ["fetch", "forged"])).toThrow("Tool call not found in this session");
    expect(() => findToolCalls(undefined, ["fetch"])).toThrow("Tool call not found in this session");
  });
});

describe("activity action: notes on the run's calls", () => {
  const calls = [fetched, read, building] as any;
  const notes = (items: unknown, target: unknown = { calls: true }) => placeCallNotes({ target, items }, calls);

  it("keeps one line per call of the run, in the run's order", () => {
    expect(notes([
      { toolCallId: "build", note: " Builds\nthe app. " },
      { toolCallId: "fetch", note: "Downloads the latest commits." },
      { toolCallId: "fetch", note: "A second note for the same call." },
      { toolCallId: "forged", note: "Not a call of this run." },
      { toolCallId: "read", note: " \n" }, { toolCallId: 7, note: "x" }, { note: "No call." }, null, "fetch",
    ])).toEqual({ calls: [{ toolCallId: "fetch", note: "Downloads the latest commits." }, { toolCallId: "build", note: "Buildsthe app." }] });
    expect(notes([{ toolCallId: "read", note: "n".repeat(400) }])!.calls[0].note).toHaveLength(300);
  });

  it("ignores a target it does not know, and a list with nothing it can place", () => {
    const items = [{ toolCallId: "fetch", note: "Downloads." }];
    for (const target of [null, "calls", {}, { calls: false }, { calls: "true" }, { arg: "command" }]) expect(notes(items, target)).toBeUndefined();
    for (const raw of [undefined, null, "notes", {}, { target: { calls: true } }, { target: { calls: true }, items: "fetch" }, { target: { calls: true }, items: [] }, { target: { calls: true }, items: [{ toolCallId: "forged", note: "x" }] }]) {
      expect(placeCallNotes(raw, calls)).toBeUndefined();
    }
  });
});

describe("activity action: running it", () => {
  const action = (render: ActivityActionSpec["render"], extra: Partial<ActivityActionSpec> = {}) => ({
    key: "fixture", source: { slot: "activity-action", kind: "rendered", title: "Explain this", render, ...extra } as ActivityActionSpec,
  });

  it("passes the session's record of each call, and bounds the answer", async () => {
    const render = vi.fn(async () => ({ markdown: "x".repeat(TOOL_ACTION_MARKDOWN_LIMIT + 10), annotations: { target: { calls: true as const }, items: [{ toolCallId: "read", note: "Reads the introduction." }] } }));
    const signal = new AbortController().signal;
    // The browser names calls by id only; anything else it sends is not looked at.
    const result = await runActivityAction(action(render, { label: " Explain\n " }), branch, { toolCallIds: ["fetch", "read"], calls: [{ toolCallId: "fetch", args: { command: "forged" } }] }, signal);
    expect(render).toHaveBeenCalledWith({ context: { calls: [fetched, read] }, signal });
    expect(result.label).toBe("Explain");
    expect(result.markdown).toHaveLength(TOOL_ACTION_MARKDOWN_LIMIT);
    expect(result.annotations).toEqual({ calls: [{ toolCallId: "read", note: "Reads the introduction." }] });
    // Notes alone are an answer; Markdown alone has no notes field.
    await expect(runActivityAction(action(() => ({ annotations: { target: { calls: true }, items: [{ toolCallId: "build", note: "Builds." }] } })), branch, { toolCallIds: ["build"] }))
      .resolves.toEqual({ label: "Explain this", markdown: "", annotations: { calls: [{ toolCallId: "build", note: "Builds." }] } });
    await expect(runActivityAction(action(() => ({ markdown: "ok\u0000 \n" })), branch, { toolCallIds: ["build"] })).resolves.toEqual({ label: "Explain this", markdown: "ok" });
  });

  it("refuses calls it cannot name or find before calling the handler, and treats an empty answer as a failure", async () => {
    const render = vi.fn(() => ({ markdown: "never" }));
    for (const context of [undefined, null, "fetch", {}, { toolCallIds: [] }, { toolCallIds: "fetch" }, { toolCallId: "fetch" }]) {
      await expect(runActivityAction(action(render), branch, context)).rejects.toMatchObject({ message: "Invalid tool calls", status: 400 });
    }
    await expect(runActivityAction(action(render), branch, { toolCallIds: ["fetch", "missing"] })).rejects.toMatchObject({ message: "Tool call not found in this session", status: 404 });
    expect(render).not.toHaveBeenCalled();
    for (const empty of [undefined, {}, { markdown: " \n" }, { annotations: { target: { calls: true }, items: [{ toolCallId: "forged", note: "x" }] } }]) {
      await expect(runActivityAction(action(() => empty as never), branch, { toolCallIds: ["fetch"] })).rejects.toThrow("Activity action returned no result");
    }
    await expect(runActivityAction(action(() => { throw new Error("model unavailable"); }), branch, { toolCallIds: ["fetch"] })).rejects.toThrow("model unavailable");
  });
});
