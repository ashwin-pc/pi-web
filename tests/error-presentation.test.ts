import { describe, expect, it } from "vitest";
import type { MessageDto } from "../server/session/dto.js";
import { normalizeErrorPresentation } from "../src/errors/errorPresentation.js";
import { errorRowPresentation } from "../src/tools/toolCards.js";
import { externalOwnsFinalAssistantError, transcriptRuntimeState, type TerminalFailurePresentationOwner } from "../src/messages/messageList.js";
import { terminalFailureDetails, terminalFailurePresentation } from "../src/realtime/realtime.js";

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

// Pure PRODUCTION selection/detail helpers used by the actual render paths.
// These are not DOM refresh tests or SDK history/callback evidence.
describe("single generic terminal-error presentation ownership", () => {
  const failure = { role: "assistant", entryId: "last", isError: true, text: "Service unavailable (503)", raw: { role: "assistant", stopReason: "error", errorMessage: "503 overloaded" } };
  const observer = () => undefined;
  function owned(messages: any[], index = messages.length - 1, owner?: TerminalFailurePresentationOwner, consumer?: typeof observer, unsettled = false) {
    return externalOwnsFinalAssistantError(messages, index, transcriptRuntimeState(messages, unsettled), owner, consumer);
  }

  it("keeps the raw fallback by default, including a no-op observation callback", () => {
    expect(owned([failure])).toBe(false);
    expect(owned([failure], 0, undefined, observer)).toBe(false);
    expect(owned([failure], 0, "transcript", observer)).toBe(false);
  });

  it("requires BOTH explicit external ownership and an available consumer", () => {
    expect(owned([failure], 0, "external")).toBe(false);
    expect(owned([failure], 0, "external", observer)).toBe(true);
    expect(transcriptRuntimeState([failure]).terminalFailure).not.toHaveProperty("attempts");
  });

  it("selects only the same final assistant, never earlier identical error text", () => {
    const messages = [{ ...failure, entryId: "earlier" }, { role: "user", text: "next" }, failure];
    expect(owned(messages, 0, "external", observer)).toBe(false);
    expect(owned(messages, 1, "external", observer)).toBe(false);
    expect(owned(messages, 2, "external", observer)).toBe(true);
    expect(messages).toHaveLength(3); // selection does not edit history/IDs
    expect(messages[0]).toHaveProperty("entryId", "earlier");
  });

  it("owns the final visible error through hidden bookkeeping without reindexing history", () => {
    const hidden = { role: "custom", display: false, entryId: "hidden", text: "bookkeeping" };
    const messages = [{ ...failure, entryId: "earlier" }, { role: "user", text: "next" }, failure, hidden];
    expect(owned(messages, 0, "external", observer)).toBe(false);
    expect(owned(messages, 1, "external", observer)).toBe(false);
    expect(owned(messages, 2, "external", observer)).toBe(true);
    expect(owned(messages, 3, "external", observer)).toBe(false);
    expect(owned([failure, { role: "user", text: "visible continuation" }, hidden], 0, "external", observer)).toBe(false);
    expect(messages.map(message => "entryId" in message ? message.entryId : undefined)).toEqual(["earlier", undefined, "last", "hidden"]);
  });
  it("keeps ordinary prose/thinking/tool presentations and nonterminal errors", () => {
    for (const next of [
      { role: "assistant", isError: false, raw: { stopReason: "stop", content: [{ type: "text", text: "success" }] } },
      { role: "assistant", isError: false, raw: { stopReason: "stop", content: [{ type: "thinking", thinking: "thought" }] } },
      { role: "user", text: "new request" },
      { role: "custom", text: "continuation" },
      { role: "toolResult", isError: true, toolName: "read", toolCallId: "t" },
    ]) {
      const messages = [failure, next];
      expect(owned(messages, 0, "external", observer)).toBe(false);
      expect(owned(messages, 1, "external", observer)).toBe(false);
    }
    // Without the existing isError-only row, there is no raw error card to own.
    expect(owned([{ ...failure, isError: false }], 0, "external", observer)).toBe(false);
  });

  it("does not hide streaming/retrying errors or replace incomplete priority", () => {
    // main passes streaming OR retrying as the existing unsettled flag.
    expect(owned([failure], 0, "external", observer, true)).toBe(false);
    expect(owned([{ ...failure, raw: { ...failure.raw, stopReason: "aborted" } }], 0, "external", observer)).toBe(false);
    expect(owned([failure, { role: "toolResult", toolName: "read", toolCallId: "t", isError: true }], 1, "external", observer)).toBe(false);
    expect(owned([], -1, "external", observer)).toBe(false);
  });

  it.each([undefined, "", " \n\t "])("owns optional/blank final reasons without new counts (%j)", errorMessage => {
    const message = { ...failure, raw: { role: "assistant", stopReason: "error", ...(errorMessage === undefined ? {} : { errorMessage }) } };
    expect(owned([message], 0, "external", observer)).toBe(true);
    expect(transcriptRuntimeState([message]).terminalFailure).not.toHaveProperty("attempts");
  });

  it("does not suppress malformed error candidates or change counted terminal grouping", () => {
    for (const errorMessage of [null, 7, { message: "bad" }]) {
      expect(owned([{ ...failure, raw: { role: "assistant", stopReason: "error", errorMessage } }], 0, "external", observer)).toBe(false);
    }
    const messages = [{ ...failure, entryId: "first" }, failure];
    expect(transcriptRuntimeState(messages).terminalFailure?.attempts).toBe(2);
    expect(owned(messages, 1, "external", observer)).toBe(false); // existing grouped renderer owns suppression
    expect(owned([{ ...failure, role: "user" }], 0, "external", observer)).toBe(false);
  });
});

describe("generic recovery diagnostic retention", () => {
  const explanation = "The model request failed.\nRetry the failed model request from the last good context without adding a new user message, or switch models if this provider remains rate-limited or overloaded.";

  it("retains the classifier's distinct diagnostic body exactly once, not the whole assistant object", () => {
    const raw = '{"error":{"message":"provider unavailable","requestId":"r1"}}';
    const state = transcriptRuntimeState([{ role: "assistant", isError: true, raw: { stopReason: "error", errorMessage: raw } }]);
    const failure = state.terminalFailure!;
    expect(failure.body).toBe(raw);
    const details = terminalFailureDetails(failure);
    expect(details).toEqual({ technicalDetails: raw, explanation });
    expect(details.technicalDetails.split(raw)).toHaveLength(2);
    expect(details.technicalDetails).not.toContain('"stopReason"');
  });

  it("does not repeat an identical reason or alter generic explanatory copy", () => {
    expect(terminalFailureDetails({ text: "Assistant error", body: "" })).toEqual({ technicalDetails: explanation });
    expect(terminalFailureDetails({ text: "503 overloaded", body: "503 overloaded" })).toEqual({ technicalDetails: explanation });
    const state = transcriptRuntimeState([{ role: "assistant", raw: { stopReason: "error", errorMessage: "503 overloaded" } }]);
    expect(terminalFailureDetails(state.terminalFailure!)).toEqual({ technicalDetails: explanation });
  });

  it("does not consume the existing diagnostic allowance with the recovery explanation", () => {
    const body = "diagnostic ".repeat(200);
    const details = terminalFailureDetails({ text: "failed", body });
    expect(details.technicalDetails).toBe(body.trim());
    expect(details.explanation).toBe(explanation);
    expect(details.technicalDetails).not.toContain(explanation);
  });

  it("preserves existing counted wording/diagnostics policy for every existing count source", () => {
    for (const count of [{ attempts: 2 }, { attempt: 2 }, { maxAttempts: 2 }]) {
      expect(terminalFailureDetails({ text: "failed", body: "previous live detail", ...count })).toEqual({ technicalDetails: "The model request failed after pi exhausted automatic retries.\nRetry the failed model request from the last good context without adding a new user message, or switch models if this provider remains rate-limited or overloaded." });
    }
  });
});

// Pure selection tests for the SAME policy consumed by addTerminalFailureCard.
// Browser density, actual DOM height/disclosure, and SDK provenance remain separate gates.
describe("single-owner typed provider card selection", () => {
  const raw = 'Codex error: {"type":"error","error":{"type":"quota_policy","message":"Provider diagnostic"},"status_code":429}';
  const message = { role: "assistant", entryId: "provider-error", isError: true, raw: { role: "assistant", stopReason: "error", errorMessage: raw } } satisfies MessageDto;

  it("retains one external owner with provider header/body and no forced expansion", () => {
    const state = transcriptRuntimeState([message]);
    expect(externalOwnsFinalAssistantError([message], 0, state, "external", () => undefined)).toBe(true);
    expect(state.terminalFailure).not.toHaveProperty("attempts");
    expect(terminalFailurePresentation(state.terminalFailure!)).toEqual({
      title: "assistant error", subtitle: "Error: Provider diagnostic", technicalDetails: raw, expand: false,
    });
  });

  it("keeps distinct generic structured diagnostics in expanded recovery exactly once", () => {
    const generic = '{"error":{"message":"provider unavailable","requestId":"r1"}}';
    const state = transcriptRuntimeState([{ ...message, raw: { ...message.raw, errorMessage: generic } }]);
    const result = terminalFailurePresentation(state.terminalFailure!);
    expect(result).toMatchObject({ title: "response failed", technicalDetails: generic, expand: true });
    expect(result.explanation).toContain("The model request failed.");
    expect(result.technicalDetails.split(generic)).toHaveLength(2);
    expect(result.explanation).not.toContain(generic);
  });

  it.each([undefined, "", "  ", "plain failure", "503 overloaded"])("keeps optional/plain/status recovery generic (%j)", errorMessage => {
    const state = transcriptRuntimeState([{ ...message, raw: { ...message.raw, ...(errorMessage === undefined ? { errorMessage: undefined } : { errorMessage }) } }]);
    expect(terminalFailurePresentation(state.terminalFailure!)).toMatchObject({ title: "response failed", expand: true });
  });

  it("keeps counted recovery copy/expansion even with a typed raw diagnostic", () => {
    const info = transcriptRuntimeState([message]).terminalFailure!;
    for (const count of [{ attempts: 3 }, { maxAttempts: 3 }, { attempt: 3 }]) {
      const result = terminalFailurePresentation({ ...info, ...count });
      expect(result).toMatchObject({ title: "response failed", expand: true });
      expect(result.subtitle).toContain("failed after 3 attempts");
      expect(result.technicalDetails).toContain("exhausted automatic retries");
    }
  });

  it("does not change incomplete precedence, final-row ownership or runtime/history inputs", () => {
    const aborted = { ...message, raw: { ...message.raw, stopReason: "aborted" } };
    const state = transcriptRuntimeState([aborted]);
    expect(state.incomplete).toBeDefined();
    expect(externalOwnsFinalAssistantError([aborted], 0, state, "external", () => undefined)).toBe(false);
    const messages = [message, { role: "user", text: "next" }] satisfies readonly MessageDto[];
    expect(externalOwnsFinalAssistantError(messages, 0, transcriptRuntimeState(messages), "external", () => undefined)).toBe(false);
    expect(message.raw.errorMessage).toBe(raw);
    expect(message.entryId).toBe("provider-error");
  });
});
