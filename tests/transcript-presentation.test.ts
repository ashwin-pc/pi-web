import { describe, expect, it } from "vitest";
import { assistantParts, messagePresentation, presentationMessage, retryableAssistantErrorGroup, retryErrorGroupBody, transcriptRuntimeState } from "../server/shared/transcriptPresentation.js";
import { markStoppedMessage, simplifyMessage } from "../server/session/projection.js";
import { customMessageReportData } from "../src/messages/customMessageReports.js";
const error = (text = "429 Rate limited") => presentationMessage({ role: "assistant", errorMessage: text, stopReason: "error" });
const settled = { streaming: false, retrying: false, settled: true };
describe("trusted canonical transcript presentation", () => {
  it("preserves source ordering/keys and full tool arguments in the trusted plan", () => {
    const message = presentationMessage({ role: "assistant", entryId: "a", content: [{ type: "thinking", thinking: "Inspect" }, { type: "text", text: "Before" }, { type: "toolCall", id: "call", name: "read", arguments: { path: "/private/full-main-path" } }, { type: "text", text: "After" }] });
    expect(assistantParts(message)).toEqual([{ kind: "thinking", text: "Inspect", sourceIndex: 0 }, { kind: "text", key: "part:1", text: "Before" }, { kind: "tool", sourceIndex: 2, call: { kind: "tool", id: "call", toolName: "read", args: { path: "/private/full-main-path" }, startedAt: undefined } }, { kind: "text", key: "part:3", text: "After" }]);
  });
  it.each(["user", "system", "unknown", "future-role"])("retains %s errors as safe prose", role => {
    expect(messagePresentation(presentationMessage({ role, text: "Visible failure", isError: true }))).toEqual({ kind: "prose", role: role === "user" ? "user" : "system", text: "Visible failure", extraClass: "error" });
  });
  it.each(["user", "system"])("matches actual canonical %s error projection", role => {
    const raw = { role, content: [{ type: "text", text: "Visible failure" }], errorMessage: "Provider failure" };
    expect(messagePresentation(presentationMessage(raw))).toEqual(messagePresentation(simplifyMessage(raw)!));
  });
  it("classifies compaction and branch summaries without losing the compaction meaning", () => {
    expect(messagePresentation(presentationMessage({ role: "compactionSummary", summary: "Context", tokensBefore: 1000 }))).toMatchObject({ kind: "prose", extraClass: "compaction", text: "Context compacted from 1,000 tokens.\n\nContext" });
    expect(messagePresentation(presentationMessage({ role: "branchSummary", text: "Branch" }))).toMatchObject({ kind: "prose", extraClass: "" });
  });
  it("normalizes custom reports once for main and preview, including refs-only/error and hidden reports", () => {
    const details = { secret: "not presentation", presentation: { kind: "expandable-report", label: "Orchestrator", preview: "Worker failed", tone: "danger" }, workers: [{ sessionId: "worker", name: "Scout", status: "error" }] };
    const source = presentationMessage({ role: "custom", customType: "orchestrator", content: "Worker report", details });
    const plan = messagePresentation(source); expect(plan).toMatchObject({ kind: "custom", report: { label: "Orchestrator", tone: "danger", refs: [{ sessionId: "worker", name: "Scout", status: "error" }] } });
    if (plan.kind === "custom") expect(plan.report).toEqual(customMessageReportData({ ...source, text: "Worker report" }));
    expect(messagePresentation(presentationMessage({ role: "custom", details, content: "", customType: "orchestrator" }))).toMatchObject({ kind: "custom", report: { refs: [{ sessionId: "worker" }] } });
    expect(messagePresentation(presentationMessage({ role: "custom", display: false, content: "hidden" }))).toEqual({ kind: "hidden" });
  });
  it.each(["aborted", "length", "error", "stop", "toolUse"])("matches the actual canonical DTO projection for assistant stop reason %s", stopReason => {
    const raw = { role: "assistant", content: [{ type: "text", text: "Partial response" }], stopReason };
    expect(messagePresentation(presentationMessage(raw))).toEqual(messagePresentation(simplifyMessage(raw)!));
  });
  it.each(["", "Kept"])("separates explicit Stop from an identical unexpected abort (%j)", text => {
    const content = text ? [{ type: "text", text }] : [];
    const raw = { role: "assistant", content, stopReason: "aborted", errorMessage: "503 Unavailable" };
    markStoppedMessage(raw);
    const stopped = simplifyMessage(raw)!;
    expect(stopped.raw).toEqual(raw);
    expect(messagePresentation(stopped)).toEqual({ kind: "assistant", parts: content.length ? [{ kind: "text", text: "Kept", key: "part:0" }] : [] });
    expect(retryableAssistantErrorGroup([stopped], 0)).toHaveLength(0);
    expect(transcriptRuntimeState([stopped], { ...settled, aborted: true })).toEqual({});
    const unexpected = simplifyMessage({ ...raw })!;
    expect(messagePresentation(unexpected).kind).toBe("runtime-error");
    expect(transcriptRuntimeState([unexpected], settled).incomplete?.reason).toBe("aborted");
  });
  it("preserves canonical assistant error normalization and aggregates retries before retention", () => {
    expect(messagePresentation(error())).toMatchObject({ kind: "runtime-error", title: "assistant error", subtitle: "Throttling error (429)" });
    const messages = [presentationMessage({ role: "user", text: "Request" }), error(), error("503 Unavailable"), error()];
    const group = retryableAssistantErrorGroup(messages, 1); expect(group).toHaveLength(3); expect(retryErrorGroupBody(group)).toContain("Earlier transient errors");
    expect(transcriptRuntimeState(messages, settled)).toMatchObject({ terminalFailure: { attempts: 3, text: "Throttling error (429)" } });
    for (const context of [{ ...settled, streaming: true }, { ...settled, retrying: true }, { ...settled, settled: false }]) expect(transcriptRuntimeState(messages, context)).toEqual({});
    expect(transcriptRuntimeState([...messages, presentationMessage({ role: "assistant", content: "Recovered" })], settled)).toEqual({});
  });
  it("evaluates paired tool-result incompletion and abort using source context, not clipped tails", () => {
    const result = presentationMessage({ role: "toolResult", toolName: "read", toolCallId: "call", content: "Done" });
    const call = (after: boolean) => presentationMessage({ role: "assistant", content: [{ type: "toolCall", id: "call", name: "read" }, ...(after ? [{ type: "text", text: "Final response" }] : [])] });
    expect(transcriptRuntimeState([call(false), result], settled)).toMatchObject({ incomplete: { reason: "toolResult" } });
    expect(transcriptRuntimeState([call(true), result], settled)).toEqual({});
    expect(transcriptRuntimeState([presentationMessage({ role: "assistant", content: "Partial", stopReason: "aborted" })], settled)).toMatchObject({ incomplete: { reason: "aborted" } });
  });
});
