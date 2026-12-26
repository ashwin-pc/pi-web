import { afterEach, describe, expect, it, vi } from "vitest";
import suggestedReplyExtension from "../examples/pi-web-extensions/suggested-reply.js";

// Keep these tests focused on the example, not the SDK's branch projection.
vi.mock("@earendil-works/pi-coding-agent", () => ({
  buildSessionContext: (branch: unknown[]) => ({ messages: branch }),
}));

function harness(slots = ["composer-suggestion"]) {
  const handlers = new Map<string, Function>();
  let messages: any[] = [{ role: "assistant", content: [{ type: "text", text: "Shall I add tests?" }], stopReason: "stop" }];
  let leaf = "leaf-1";
  let answer = '{"label":"Add tests","prompt":"Yes, please add tests."}';
  const values: Record<string, unknown> = { suggestReply: false };
  const helper: Record<string, unknown> = { model: "" };
  const model = { provider: "session", id: "model" };
  const streamSimple = vi.fn(() => ({ result: async () => ({ content: [{ type: "text", text: answer }], stopReason: "stop" }) }));
  const web = {
    capabilities: { slots },
    contribute: vi.fn(), update: vi.fn(),
    registerSettings: vi.fn(async (_schema: any) => {}),
    getSettings: vi.fn(async (id: string) => ({ values: id === "helper.model" ? helper : values })),
  };
  const ctx = {
    ui: { web }, model,
    sessionManager: { getLeafId: () => leaf, getBranch: () => messages },
    modelRegistry: { find: vi.fn(), streamSimple },
  };
  suggestedReplyExtension({ on: (event: string, handler: Function) => handlers.set(event, handler) } as any);
  return {
    ctx, web, values, helper, model, streamSimple,
    setMessages: (next: any[]) => { messages = next; },
    setLeaf: (next: string) => { leaf = next; },
    setAnswer: (next: string) => { answer = next; },
    start: () => handlers.get("session_start")!({}, ctx),
    stop: () => handlers.get("session_shutdown")!({}, ctx),
    changeSettings: (next: Record<string, unknown>) => {
      Object.assign(values, next);
      return (web.registerSettings.mock.calls[0][0] as any).onChange(values, { sessionId: "session" });
    },
    pull: () => web.contribute.mock.calls.find((call) => call[1])![1].render({ action: "suggest" }),
  };
}

afterEach(() => vi.useRealTimers());

describe("Suggested reply example", () => {
  it("only registers on a capable host and withdraws on shutdown", async () => {
    const old = harness([]);
    await old.start();
    old.stop();
    expect(old.web.registerSettings).not.toHaveBeenCalled();
    expect(old.web.contribute).not.toHaveBeenCalled();
    const h = harness();
    await h.start();
    expect(h.web.registerSettings).toHaveBeenCalledWith(expect.objectContaining({
      id: "suggested-reply.settings", title: "Suggested reply", schemaVersion: 2,
      fields: [
        { key: "suggestReply", type: "toggle", default: false, label: "Suggest a reply when a session opens" },
      ],
    }));
    // The model moved to the shared setting; the toggle survives the upgrade.
    const own = h.web.registerSettings.mock.calls[0][0] as any;
    expect(own.migrate({ suggestReply: true, model: "custom:old" }, 1)).toEqual({ suggestReply: true });
    expect(own.migrate({ model: "custom:old" }, 1)).toEqual({ suggestReply: false });
    expect(h.web.registerSettings).toHaveBeenCalledWith({
      id: "helper.model", title: "Helper model", schemaVersion: 1,
      fields: [{
        key: "model", type: "select", optionsSource: "models", default: "",
        label: "Model for helper features",
        description: "Used by Suggested reply and Explain. Leave empty to use each session's own model.",
      }],
    });
    expect(h.web.contribute).toHaveBeenCalledWith("suggested-reply.chip", expect.objectContaining({ slot: "composer-suggestion", kind: "rendered", title: "Suggested reply" }));
    h.stop();
    expect(h.web.contribute).toHaveBeenLastCalledWith("suggested-reply.chip", undefined);
  });

  it("does no model work unless explicitly enabled", async () => {
    const h = harness(); await h.start();
    for (const value of [false, undefined, "true", 1]) {
      h.values.suggestReply = value;
      expect(await h.pull()).toEqual({ suggestions: [] });
    }
    expect(h.streamSimple).not.toHaveBeenCalled();
  });

  it.each([
    [], [{ role: "user", content: "Please help" }],
    [{ role: "assistant", content: [{ type: "thinking", thinking: "private" }], stopReason: "stop" }],
    [{ role: "assistant", content: "Question?", stopReason: "error" }],
    [{ role: "assistant", content: "Question?", stopReason: "aborted" }],
    [{ role: "toolResult", content: "tool output" }],
  ].map((messages) => ({ messages })))("does not call a model for an ineligible ending: $messages", async ({ messages }) => {
    const h = harness(); await h.start(); h.values.suggestReply = true; h.setMessages(messages as any[]);
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).not.toHaveBeenCalled();
  });

  it("caches only the current leaf, including concurrent pulls and no-chip results", async () => {
    const h = harness(); await h.start(); h.values.suggestReply = true;
    const expected = { suggestions: [{ label: "Add tests", prompt: "Yes, please add tests." }] };
    expect(await Promise.all([h.pull(), h.pull()])).toEqual([expected, expected]);
    expect(h.streamSimple).toHaveBeenCalledTimes(1);
    h.setLeaf("leaf-2"); h.setAnswer('{"none":true}');
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(2);
    h.setLeaf("leaf-1"); h.setAnswer('{"label":"Add tests","prompt":"Yes, please add tests."}');
    expect(await h.pull()).toEqual(expected);
    expect(h.streamSimple).toHaveBeenCalledTimes(3);
    h.values.suggestReply = false;
    expect(await h.pull()).toEqual({ suggestions: [] });
  });

  it("invalidates cached chips and empty results when settings change on the same leaf", async () => {
    const h = harness(); await h.start(); h.changeSettings({ suggestReply: true });
    await h.pull();
    h.changeSettings({ suggestReply: false });
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(1);
    h.setAnswer('{"none":true}');
    h.changeSettings({ suggestReply: true });
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(2);
    const selected = { provider: "custom", id: "new" };
    h.ctx.modelRegistry.find.mockReturnValue(selected);
    h.setAnswer('{"label":"Proceed","prompt":"Please proceed."}');
    // The shared model is read on every pull; no change notification is needed.
    h.helper.model = "custom:new";
    expect(await Promise.all([h.pull(), h.pull()])).toEqual([
      { suggestions: [{ label: "Proceed", prompt: "Please proceed." }] },
      { suggestions: [{ label: "Proceed", prompt: "Please proceed." }] },
    ]);
    expect(h.streamSimple).toHaveBeenCalledTimes(3);
    expect(h.streamSimple.mock.calls[2][0]).toBe(selected);
    expect(h.web.update).toHaveBeenCalledTimes(3);
  });

  it.each(["settings", "shutdown"])("ignores a settings read completed after %s", async (change) => {
    const h = harness(); await h.start(); h.values.suggestReply = true;
    let finish!: (result: any) => void;
    h.web.getSettings.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = h.pull();
    if (change === "shutdown") h.stop();
    else h.changeSettings({ suggestReply: true });
    finish({ values: { suggestReply: true } });
    expect(await pending).toEqual({ suggestions: [] });
    expect(h.streamSimple).not.toHaveBeenCalled();
  });

  it.each(["model", "toggle", "leaf"])("aborts stale work after a %s change without replacing the new cache", async (change) => {
    vi.useFakeTimers();
    const h = harness(); await h.start(); h.values.suggestReply = true;
    let finish!: (result: any) => void;
    h.streamSimple.mockReturnValueOnce({ result: () => new Promise((resolve) => { finish = resolve; }) } as any);
    const pending = h.pull();
    await vi.advanceTimersByTimeAsync(0);
    const signal = (h.streamSimple.mock.calls[0] as any)[2].signal;
    if (change === "leaf") h.setLeaf("new-leaf");
    else if (change === "model") h.changeSettings({ model: "custom:new" });
    else {
      h.changeSettings({ suggestReply: false });
      expect(await h.pull()).toEqual({ suggestions: [] });
      h.changeSettings({ suggestReply: true });
    }
    h.setAnswer('{"label":"New reply","prompt":"Use the new settings."}');
    const expected = { suggestions: [{ label: "New reply", prompt: "Use the new settings." }] };
    expect(await h.pull()).toEqual(expected);
    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({ suggestions: [] });
    finish({ content: [{ type: "text", text: '{"label":"Stale","prompt":"Old reply"}' }], stopReason: "stop" });
    await vi.advanceTimersByTimeAsync(0);
    expect(await h.pull()).toEqual(expected);
    expect(h.streamSimple).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends exactly the specified system prompt and six bounded text-only messages", async () => {
    const h = harness(); await h.start(); h.values.suggestReply = true;
    h.setMessages([
      { role: "user", content: "discarded" },
      { role: "assistant", content: [{ type: "thinking", thinking: "private" }, { type: "toolCall", name: "bash" }] },
      ...Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: `${i}${"x".repeat(2_010)}` }, { type: "image", data: "secret" }] })),
    ]);
    await h.pull();
    const [model, context, options] = h.streamSimple.mock.calls[0] as any;
    expect(model).toBe(h.model);
    expect(context.systemPrompt).toBe(`You suggest the next message a user could send to a coding agent.
You are given the end of their conversation.
If the agent's last message asks the user a question, offers to do something, or proposes options, write the reply the user would most plausibly send to move forward.
Never invent work the agent did not offer, and never suggest anything destructive that the agent did not propose.
If nothing is left hanging, answer exactly {"none":true}.
Otherwise answer with only this JSON and nothing else:
{"label":"<at most five words, imperative>","prompt":"<the full reply in the user's voice, one or two sentences>"}`);
    expect(context.messages).toEqual([{ role: "user", timestamp: expect.any(Number), content: Array.from({ length: 6 }, (_, i) => `${i % 2 ? "Agent" : "User"}: …${"x".repeat(2_000)}`).join("\n\n") }]);
    expect(options).toEqual({ maxTokens: 300, signal: expect.any(AbortSignal) });
  });

  it("uses a selected registry model, falling back for empty or missing models", async () => {
    const h = harness(); await h.start(); h.values.suggestReply = true;
    const selected = { provider: "custom", id: "model:version" };
    h.helper.model = "custom:model:version";
    h.ctx.modelRegistry.find.mockReturnValue(selected);
    await h.pull();
    expect(h.ctx.modelRegistry.find).toHaveBeenCalledWith("custom", "model:version");
    expect(h.streamSimple.mock.calls[0][0]).toBe(selected);
    h.setLeaf("next"); h.ctx.modelRegistry.find.mockReturnValue(undefined);
    await h.pull(); expect(h.streamSimple.mock.calls[1][0]).toBe(h.model);
    h.setLeaf("third"); h.helper.model = "";
    await h.pull(); expect(h.streamSimple.mock.calls[2][0]).toBe(h.model);
  });

  it.each(['{"none":true}', 'not JSON', '{}', '{"label":"Go"}', '{"label":1,"prompt":"Go"}', '{"label":"  ","prompt":"Go"}', '{"label":"Go","prompt":" "}'])
  ("treats invalid or empty output as no chip: %s", async (answer) => {
    const h = harness(); await h.start(); h.values.suggestReply = true; h.setAnswer(answer);
    expect(await h.pull()).toEqual({ suggestions: [] });
    await h.pull(); expect(h.streamSimple).toHaveBeenCalledTimes(1);
  });

  it("extracts JSON from surrounding text, folds labels, and bounds output", async () => {
    const h = harness(); await h.start(); h.values.suggestReply = true;
    h.setAnswer(`prefix\n${JSON.stringify({ label: ` Add\n\t${"x".repeat(60)}`, prompt: ` ${"p".repeat(700)} ` })}\nsuffix`);
    expect(await h.pull()).toEqual({ suggestions: [{ label: `Add ${"x".repeat(36)}`, prompt: "p".repeat(600) }] });
  });

  it("caches model failures as no chip", async () => {
    const h = harness(); await h.start(); h.values.suggestReply = true;
    h.streamSimple.mockImplementation(() => { throw new Error("provider failed"); });
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(1);
    h.changeSettings({ model: "custom:retry" });
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(2);
  });

  it("cancels outstanding work and timers on shutdown", async () => {
    vi.useFakeTimers();
    const h = harness(); await h.start(); h.values.suggestReply = true;
    h.streamSimple.mockReturnValue({ result: () => new Promise(() => {}) } as any);
    const pending = h.pull();
    await vi.advanceTimersByTimeAsync(0);
    const signal = (h.streamSimple.mock.calls[0] as any)[2].signal;
    h.stop();
    expect(await pending).toEqual({ suggestions: [] });
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts and returns no chip after 30 seconds even if the provider ignores abort", async () => {
    vi.useFakeTimers();
    const h = harness(); await h.start(); h.values.suggestReply = true;
    h.streamSimple.mockReturnValue({ result: () => new Promise(() => {}) } as any);
    const pending = h.pull();
    await vi.advanceTimersByTimeAsync(29_999);
    const signal = (h.streamSimple.mock.calls[0] as any)[2].signal;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ suggestions: [] });
    expect(signal.aborted).toBe(true);
    expect(await h.pull()).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    h.changeSettings({ model: "custom:retry" });
    const retry = h.pull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await retry).toEqual({ suggestions: [] });
    expect(h.streamSimple).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
