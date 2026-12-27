import { afterEach, describe, expect, it, vi } from "vitest";
import { createHelperModel, HELPER_DEFAULT_MAX_TOKENS, HELPER_MAX_PROMPT_LENGTH, HELPER_MAX_SYSTEM_LENGTH, HELPER_MAX_TOKENS } from "../server/extensions/helperModel.js";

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
