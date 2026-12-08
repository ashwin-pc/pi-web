import { describe, expect, it } from "vitest";
import { normalizeErrorPresentation } from "../src/errors/errorPresentation.js";
import { errorRowPresentation } from "../src/tools/toolCards.js";
import { transcriptRuntimeState } from "../src/messages/messageList.js";

// Synthetic frontend transcript inputs, not SDK lifecycle/history evidence.
describe("settled transcript recovery", () => {
  const failed = { role: "assistant", entryId: "final-error", raw: { role: "assistant", stopReason: "error", errorMessage: "503 overloaded" } };

  it("reconstructs a generic final failure without inventing an attempt count", () => {
    const result = transcriptRuntimeState([{ role: "user", content: "hello" }, failed]);
    expect(result.terminalFailure).toMatchObject({ raw: "503 overloaded" });
    expect(result.terminalFailure).not.toHaveProperty("attempts");
    expect(result.incomplete).toBeUndefined();
  });

  it.each([undefined, "", " \n\t "])("recovers with an optional or blank error reason (%j)", (errorMessage) => {
    const raw = { role: "assistant", stopReason: "error", ...(errorMessage === undefined ? {} : { errorMessage }) };
    const result = transcriptRuntimeState([{ role: "assistant", raw }]);
    expect(result.terminalFailure).toEqual({ text: "Assistant error", body: "", raw: "" });
    expect(result.terminalFailure).not.toHaveProperty("attempts");
    expect(result.incomplete).toBeUndefined();
  });

  it("does not classify an unsettled transcript", () => {
    expect(transcriptRuntimeState([failed], true)).toEqual({});
  });

  it("clears failure after success, a new user, or a branch without that failure", () => {
    expect(transcriptRuntimeState([failed, { role: "assistant", raw: { stopReason: "stop", content: [] } }])).toEqual({});
    expect(transcriptRuntimeState([failed, { role: "user", content: "next" }])).toEqual({});
    expect(transcriptRuntimeState([])).toEqual({});
  });

  it("keeps aborted assistants and trailing tool results incomplete", () => {
    expect(transcriptRuntimeState([{ ...failed, raw: { ...failed.raw, stopReason: "aborted" } }])).toMatchObject({ incomplete: { reason: "aborted" } });
    expect(transcriptRuntimeState([failed, { role: "toolResult", toolName: "read", toolCallId: "t" }])).toMatchObject({ incomplete: { reason: "toolResult" } });
  });

  it("rejects non-assistant, malformed, historical, and non-error candidates", () => {
    expect(transcriptRuntimeState([{ role: "user", stopReason: "error", errorMessage: "failed" }])).toEqual({});
    expect(transcriptRuntimeState([{ role: "assistant", stopReason: "error", errorMessage: { message: "failed" } }])).toEqual({});
    expect(transcriptRuntimeState([{ role: "assistant", stopReason: "error", errorMessage: 7 }])).toEqual({});
    expect(transcriptRuntimeState([{ role: "assistant", raw: { stopReason: "error", errorMessage: null } }])).toEqual({});
    expect(transcriptRuntimeState([{ ...failed, raw: { ...failed.raw, stopReason: "stop" } }])).toEqual({});
    expect(transcriptRuntimeState([failed, { role: "custom", content: "branch continuation" }])).toEqual({});
  });

  it("preserves existing visible retry-group counts", () => {
    expect(transcriptRuntimeState([failed, { ...failed, entryId: "last" }])).toMatchObject({ terminalFailure: { attempts: 2 } });
  });
});

describe("normalizeErrorPresentation", () => {
  it("prefers structured details errors while preserving the original result", () => {
    const result = { ok: false, details: { error: { type: "QuotaError", code: 429, message: "quota exhausted", suggestion: "Try another account", technical: { requestId: "r1" } } }, content: [{ type: "text", text: "raw" }] };
    const presentation = normalizeErrorPresentation(result);
    expect(presentation).toMatchObject({ message: "quota exhausted", type: "QuotaError", code: "429", suggestion: "Try another account", original: result });
    expect(presentation.technicalDetails).toContain('"requestId"');
    expect(presentation.technicalDetails).toContain('"content"');
  });

  it("maps structured message and suggestion to row title and subtitle", () => {
    expect(errorRowPresentation({ details: { error: { type: "RuntimeError", message: "Could not read file", suggestion: "Check permissions" } } })).toMatchObject({
      title: "Could not read file",
      subtitle: "Check permissions",
    });
    expect(errorRowPresentation("RuntimeError: failed")).toMatchObject({ title: "failed", subtitle: "RuntimeError" });
  });

  it("handles live results and persisted tool-result wrappers", () => {
    expect(normalizeErrorPresentation({ ok: false, error: "permission denied" })).toMatchObject({ message: "permission denied" });
    const history = { role: "toolResult", isError: true, content: [{ type: "text", text: "history failure" }], raw: { id: "entry-1" } };
    expect(normalizeErrorPresentation(history)).toMatchObject({ message: "history failure", original: history });
    expect(normalizeErrorPresentation(history).technicalDetails).toContain('"entry-1"');

    const rawHistory = { role: "toolResult", isError: true, raw: { content: [{ type: "text", text: "raw history failure" }] } };
    expect(normalizeErrorPresentation(rawHistory)).toMatchObject({ message: "raw history failure", original: rawHistory });
  });

  it("separates only conventional exception prefixes", () => {
    expect(normalizeErrorPresentation("TypeError: invalid input")).toMatchObject({ type: "TypeError", message: "invalid input" });
    expect(normalizeErrorPresentation("remote: invalid input")).toMatchObject({ message: "remote: invalid input" });
  });

  it("tolerates thrown errors and unknown values", () => {
    expect(normalizeErrorPresentation(new RangeError("outside range"))).toMatchObject({ type: "RangeError", message: "outside range" });
    expect(normalizeErrorPresentation(17)).toMatchObject({ message: "17", technicalDetails: "17" });
  });
});
