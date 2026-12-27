import { afterEach, describe, expect, it, vi } from "vitest";
import { createHelperModel, HELPER_DEFAULT_MAX_TOKENS, HELPER_MAX_PROMPT_LENGTH, HELPER_MAX_SYSTEM_LENGTH, HELPER_FORCED_THINKING_ROOM, HELPER_MAX_TOKENS, reasoningPlan } from "../server/extensions/helperModel.js";

const small = { provider: "acme", id: "small" };
const sessionModel = { provider: "session", id: "large" };
const session = { model: sessionModel };
const text = (value: string) => ({ content: [{ type: "thinking", thinking: "private" }, { type: "text", text: value }], stopReason: "stop" });

function harness(options: { chosen?: { provider: string; id: string }; offered?: boolean; timeoutMs?: number } = {}) {
  let answer: any = text("  An answer.  ");
  const stream = vi.fn((_model: unknown, _context: any, _options: any) => ({ result: async () => answer }));
  // The list Preferences shows for this session.
  const offered = vi.fn((_session: unknown, model: { provider: string; id: string }) => options.offered === false ? undefined : { ...model, registered: true });
  const chosen = vi.fn(() => options.chosen);
  const helper = createHelperModel({ chosen, offered, own: (value) => (value as { model?: typeof sessionModel } | undefined)?.model, stream, timeoutMs: options.timeoutMs });
  return { helper, stream, offered, chosen, setAnswer: (next: any) => { answer = next; } };
}

afterEach(() => vi.useRealTimers());

describe("helper model", () => {
  it("answers text for text with the model chosen in Preferences", async () => {
    const h = harness({ chosen: small });
    await expect(h.helper.complete(session, { prompt: "Explain this.", system: "Be brief." })).resolves.toEqual({ text: "An answer.", model: small });
    expect(h.offered).toHaveBeenCalledWith(session, small);
    const [model, context, options] = h.stream.mock.calls[0];
    expect(model).toMatchObject(small);
    expect(context).toEqual({ systemPrompt: "Be brief.", messages: [{ role: "user", content: "Explain this.", timestamp: expect.any(Number) }] });
    // No tools and no reasoning unless asked for.
    expect(options).toEqual({ maxTokens: HELPER_DEFAULT_MAX_TOKENS, signal: expect.any(AbortSignal) });
  });

  it("uses the session's own model when none is chosen, or the chosen one is no longer offered", async () => {
    const none = harness();
    await expect(none.helper.complete(session, { prompt: "Hi" })).resolves.toMatchObject({ model: sessionModel });
    expect(none.stream.mock.calls[0][0]).toBe(sessionModel);
    expect(none.stream.mock.calls[0][1]).toEqual({ messages: [expect.objectContaining({ content: "Hi" })] });
    expect(none.offered).not.toHaveBeenCalled();
    // Not offered covers a retired model and a provider that was signed out: Preferences would not list either.
    const gone = harness({ chosen: small, offered: false });
    await expect(gone.helper.complete(session, { prompt: "Hi" })).resolves.toMatchObject({ model: sessionModel });
    for (const without of [undefined, null, {}, { model: { provider: "only" } }]) {
      await expect(harness().helper.complete(without, { prompt: "Hi" })).rejects.toThrow("No model is available. Choose a Helper model in Preferences.");
    }
  });

  it("passes reasoning only when asked, and caps the answer length", async () => {
    const h = harness({ chosen: small });
    await h.helper.complete(session, { prompt: "Hi", reasoning: "off", maxTokens: 50 });
    expect(h.stream.mock.calls[0][2]).toEqual({ maxTokens: 50, signal: expect.any(AbortSignal) });
    await h.helper.complete(session, { prompt: "Hi", reasoning: "high", maxTokens: 100_000 });
    expect(h.stream.mock.calls[1][2]).toEqual({ maxTokens: HELPER_MAX_TOKENS, signal: expect.any(AbortSignal), reasoning: "high" });
  });

  it("asks a model that cannot stop thinking for its lowest level, and gives that thinking room of its own", async () => {
    // Pi marks a level a model does not have with null. This one has no "off".
    const alwaysThinks = { provider: "session", id: "thinker", reasoning: true, maxTokens: 128_000, thinkingLevelMap: { off: null, xhigh: "xhigh" } };
    const h = harness();
    await h.helper.complete({ model: alwaysThinks }, { prompt: "Hi", maxTokens: 700 });
    // The caller's 700 is still the limit on the answer; the thinking is not taken out of it.
    expect(h.stream.mock.calls[0][2]).toEqual({ maxTokens: 700 + HELPER_FORCED_THINKING_ROOM.minimal, signal: expect.any(AbortSignal), reasoning: "minimal" });
    // Never more than the model itself allows.
    await h.helper.complete({ model: { ...alwaysThinks, maxTokens: 2_000 } }, { prompt: "Hi", maxTokens: 700 });
    expect(h.stream.mock.calls[1][2].maxTokens).toBe(2_000);
    // A level the caller names is the caller's choice: it is passed on with the caller's limit, as before.
    // Pi's providers add room for a thinking budget themselves, so adding it here would count it twice.
    await h.helper.complete({ model: alwaysThinks }, { prompt: "Hi", maxTokens: 700, reasoning: "high" });
    expect(h.stream.mock.calls[2][2]).toEqual({ maxTokens: 700, signal: expect.any(AbortSignal), reasoning: "high" });
  });

  it("plans reasoning from what the model can do", () => {
    const thinker = (thinkingLevelMap?: Record<string, unknown> | null) => ({ reasoning: true, thinkingLevelMap });
    // A model that can stop thinking, or does not think, is asked for nothing and given no room.
    for (const model of [thinker(), thinker({}), thinker({ off: "none" }), { reasoning: false, thinkingLevelMap: { off: null } }, {}, undefined, null, "model"]) {
      expect(reasoningPlan(model, "off")).toEqual({ room: 0 });
    }
    expect(reasoningPlan(thinker({ off: null }), "off")).toEqual({ reasoning: "minimal", room: 2_000 });
    // The lowest level the model has, when it lacks the lower ones; the room grows with it.
    expect(reasoningPlan(thinker({ off: null, minimal: null }), "off")).toEqual({ reasoning: "low", room: 4_000 });
    expect(reasoningPlan(thinker({ off: null, minimal: null, low: null }), "off")).toEqual({ reasoning: "medium", room: 8_000 });
    expect(reasoningPlan(thinker({ off: null, minimal: null, low: null, medium: null }), "off")).toEqual({ reasoning: "high", room: 16_000 });
    // A named level is passed on untouched, whatever the model.
    for (const model of [thinker(), thinker({ off: null }), { reasoning: false }, undefined]) {
      expect(reasoningPlan(model, "low")).toEqual({ reasoning: "low", room: 0 });
      expect(reasoningPlan(model, "high")).toEqual({ reasoning: "high", room: 0 });
    }
  });

  it("refuses a request it cannot run, before calling a model", async () => {
    const h = harness({ chosen: small });
    const bad: Array<[unknown, RegExp]> = [
      [undefined, /needs a prompt/], [{}, /needs a prompt/], [{ prompt: "  " }, /needs a prompt/], [{ prompt: 7 }, /needs a prompt/],
      [{ prompt: "x".repeat(HELPER_MAX_PROMPT_LENGTH + 1) }, /longer than/],
      [{ prompt: "Hi", system: 7 }, /system/], [{ prompt: "Hi", system: "x".repeat(HELPER_MAX_SYSTEM_LENGTH + 1) }, /system/],
      [{ prompt: "Hi", maxTokens: 0 }, /maxTokens/], [{ prompt: "Hi", maxTokens: 1.5 }, /maxTokens/],
      [{ prompt: "Hi", reasoning: "max" }, /reasoning/], [{ prompt: "Hi", signal: {} }, /signal/],
    ];
    for (const [request, message] of bad) await expect(h.helper.complete(session, request as never)).rejects.toThrow(message);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("turns every failure into a sentence a user can read", async () => {
    const h = harness({ chosen: small });
    h.setAnswer({ content: [], stopReason: "error", errorMessage: " Rate limited " });
    await expect(h.helper.complete(session, { prompt: "Hi" })).rejects.toThrow("Rate limited");
    h.setAnswer({ content: [], stopReason: "aborted" });
    await expect(h.helper.complete(session, { prompt: "Hi" })).rejects.toThrow("The helper model did not answer.");
    h.setAnswer({ content: [{ type: "thinking", thinking: "private" }], stopReason: "stop" });
    await expect(h.helper.complete(session, { prompt: "Hi" })).rejects.toThrow("The helper model returned no text.");
    // Out of room is said as such, so the user knows a longer limit or another model would help.
    h.setAnswer({ content: [{ type: "thinking", thinking: "" }], stopReason: "length" });
    await expect(h.helper.complete(session, { prompt: "Hi" })).rejects.toThrow("The helper model reached its length limit before writing an answer.");
    // A cut-off answer is still an answer.
    h.setAnswer({ content: [{ type: "text", text: "Half an ans" }], stopReason: "length" });
    await expect(h.helper.complete(session, { prompt: "Hi" })).resolves.toMatchObject({ text: "Half an ans" });
    h.stream.mockImplementationOnce(() => ({ result: async () => { throw new Error("socket hang up"); } }));
    await expect(h.helper.complete(session, { prompt: "Hi" })).rejects.toThrow("socket hang up");
  });

  it("stops on the caller's signal and after its own time limit, even when the provider ignores both", async () => {
    const h = harness({ chosen: small });
    h.stream.mockImplementation(() => ({ result: () => new Promise(() => {}) }));
    const caller = new AbortController();
    const pending = h.helper.complete(session, { prompt: "Hi", signal: caller.signal });
    const cancelled = expect(pending).rejects.toThrow("The request was cancelled.");
    await vi.waitFor(() => expect(h.stream).toHaveBeenCalledTimes(1));
    caller.abort();
    await cancelled;
    expect(h.stream.mock.calls[0][2].signal.aborted).toBe(true);
    // A caller that had already given up costs nothing: no model is looked up or called.
    const calls = h.stream.mock.calls.length;
    h.chosen.mockClear();
    const already = new AbortController(); already.abort();
    await expect(h.helper.complete(session, { prompt: "Hi", signal: already.signal })).rejects.toThrow("The request was cancelled.");
    expect(h.stream).toHaveBeenCalledTimes(calls);
    expect(h.chosen).not.toHaveBeenCalled();

    vi.useFakeTimers();
    const slow = h.helper.complete(session, { prompt: "Hi" });
    const timedOut = expect(slow).rejects.toThrow("The helper model did not answer in 30 seconds.");
    await vi.advanceTimersByTimeAsync(30_000);
    await timedOut;
    expect(h.stream.mock.calls.at(-1)![2].signal.aborted).toBe(true);
  });
});
