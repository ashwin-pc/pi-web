import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { estimateTokens, findCutPoint, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { normalizeContext, type TranscriptContext, type AssistantMessage } from "@earendil-works/pi-ai";
import { compactionPlans, isCompactionScenario, summaryReadIndexes, summaryReadPath, summaryReadText, summaryReadCallId, summaryReadIndex, summaryReadMarker, assertSummaryReadCall, assertSummaryReadResult, summaryOrdinal, summaryInput, summaryOutput, assertSummaryProof, matchesSummaryContext, assertSummaryRoutingHistory, nativeSummarySystem, nativeTurnPrefixInstructions, nativeBranchInstructions, fixtureEstimatedUsage, type SummaryProof } from "./fixtures/scriptedProviderCompaction.js";
import { inputForRequest, maximumRequests, requestOrdinalForScenario, isClosedCommandScenario, API, MODEL, PROVIDER } from "./fixtures/scriptedProviderControl.js";
import { sdkRetrySettings } from "./fixtures/scriptedProviderRetry.js";
import { branchMessages } from "../server/session/referenceTools.js";
import { simplifyMessage } from "../server/session/projection.js";

// ROOTLESS protocol/data tests. Synthetic values below are schema examples, NOT SDK sessions, actual entries, callbacks or migration evidence.
const sid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const identity = { api: API, model: MODEL, provider: PROVIDER };
const assistant = (content: AssistantMessage["content"]): AssistantMessage => ({ role: "assistant", content, ...identity, stopReason: "stop", timestamp: 1,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
describe("approved finite native compaction/branch summary protocol ROOTLESS", () => {
  it.each(Object.keys(compactionPlans))("%s stays in the canonical closed scenario/ordinal surface", value => {
    if (!isCompactionScenario(value)) throw new Error("Invalid unit scenario");
    expect(isClosedCommandScenario(value)).toBe(true); expect(maximumRequests(value)).toBe(compactionPlans[value].callbacks);
    expect(inputForRequest(value, 1)).toBe(summaryInput(value, 1)); expect(Object.isFrozen(compactionPlans[value])).toBe(true);
    for (const bad of [0, -1, 1.5, NaN, compactionPlans[value].callbacks + 1]) {
      expect(() => summaryOrdinal(value, bad)).toThrow(); expect(() => requestOrdinalForScenario(value, bad)).toThrow();
    }
    expect(summaryOutput(value, compactionPlans[value].callbacks)).toBe("Mock compacted context summary.");
  });
  it("eight separate owned reads fit the unchanged per-file limit and exceed retention with actual content estimates", () => {
    let estimated = 0;
    for (const index of summaryReadIndexes) {
      const text = summaryReadText(index); expect(Buffer.byteLength(text)).toBe(12288); expect(text.length).toBeLessThanOrEqual(16384);
      estimated += estimateTokens({ role: "toolResult", content: [{ type: "text", text }], toolCallId: summaryReadCallId(sid, index), toolName: "read", isError: false, timestamp: 1 });
      const call = summaryReadCallId(sid, index); const path = summaryReadPath(sid, index);
      expect(assertSummaryReadCall(sid, call, "read", { path })).toBe(index); expect(summaryReadIndex(sid, call)).toBe(index);
      expect(summaryReadMarker(index, "end")).toBe(`summary-read-${index}-end`);
      expect(() => assertSummaryReadCall(sid, call, "read", { path, offset: 1 })).toThrow();
      expect(() => assertSummaryReadCall(sid, call, "write", { path })).toThrow();
      expect(() => assertSummaryReadResult(index, { content: [{ type: "text", text }] }, false)).not.toThrow();
      expect(() => assertSummaryReadResult(index, { content: [{ type: "text", text: text.slice(1) }] }, false)).toThrow();
      expect(() => assertSummaryReadResult(index, { content: [{ type: "text", text }] }, true)).toThrow();
    }
    expect(estimated).toBeGreaterThan(20000); // Eligibility estimate, not a canned tokensBefore value.
    expect(() => summaryReadPath("foreign", 0)).toThrow(); expect(() => summaryReadText(8 as never)).toThrow(); expect(() => summaryReadMarker(1, "foreign" as never)).toThrow();
  });
  it("public SDK cut selection on shape-only data chooses one split prefix, with no preceding conversation", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "Can you add image attachments?" }], timestamp: 1 },
      { ...assistant(summaryReadIndexes.map(index => ({ type: "toolCall", id: summaryReadCallId(sid, index), name: "read", arguments: { path: summaryReadPath(sid, index) } }))), stopReason: "toolUse" },
      ...summaryReadIndexes.map(index => ({ role: "toolResult", content: [{ type: "text", text: summaryReadText(index) }], toolCallId: summaryReadCallId(sid, index), toolName: "read", isError: false, timestamp: 1 })),
      assistant([{ type: "text", text: summaryOutput("compactionSummary", 2) }]),
    ];
    const entries = messages.map((message, index) => ({ type: "message", id: `entry-${index}`, parentId: index ? `entry-${index - 1}` : null, timestamp: "1970-01-01T00:00:00.001Z", message })) as SessionEntry[];
    const cut = findCutPoint(entries, 0, entries.length, 20000);
    expect(cut.isSplitTurn).toBe(true); expect(cut.turnStartIndex).toBe(0); expect(cut.firstKeptEntryIndex).toBe(10);
  });
  it("validates exact native conversation fingerprint, instruction mode, schema and separately named owner", () => {
    const conversation = "[User]: branch B\n[Assistant]: evidence B";
    const proof: SummaryProof = { version: 1, nonce: "unit-nonce", ownerSessionId: sid, scenario: "branchSummaryRetry", source: "agent_end:public-session-projection", mode: "branch", fromId: "from", targetId: "target", tokensBefore: 42,
      conversationSha256: createHash("sha256").update(conversation).digest("hex"), conversationBytes: Buffer.byteLength(conversation), entryIds: ["user", "assistant"] };
    expect(() => assertSummaryProof(proof, "unit-nonce", sid, "branchSummaryRetry")).not.toThrow();
    for (const bad of [{ ...proof, nonce: "foreign" }, { ...proof, ownerSessionId: "foreign" }, { ...proof, source: "invented" }, { ...proof, mode: "turn-prefix" }, { ...proof, tokensBefore: 0 }, { ...proof, entryIds: ["same", "same"] }, { ...proof, extra: "unbounded" }]) expect(() => assertSummaryProof(bad, "unit-nonce", sid, "branchSummaryRetry")).toThrow();
    const context = (body: string, instructions: string): TranscriptContext => normalizeContext({ messages: [{ role: "system", content: nativeSummarySystem, timestamp: 0 }, { role: "user", content: [{ type: "text", text: `<conversation>\n${body}\n</conversation>\n\n${instructions}` }], timestamp: 1 }] });
    expect(matchesSummaryContext(context(conversation, nativeBranchInstructions), proof)).toBe(true);
    expect(matchesSummaryContext(context(conversation + " ", nativeBranchInstructions), proof)).toBe(false);
    expect(matchesSummaryContext(context(conversation, nativeBranchInstructions + " "), proof)).toBe(false);
    expect(matchesSummaryContext(context(conversation, nativeTurnPrefixInstructions), proof)).toBe(false);
    expect(matchesSummaryContext(normalizeContext({ messages: context(conversation, nativeBranchInstructions).messages.slice(1) }), proof)).toBe(false);
    const prefixProof: SummaryProof = { ...proof, scenario: "compactionSummary", mode: "turn-prefix", tokensBefore: 24576 };
    const prefixContext = normalizeContext({ messages: [{ role: "system", content: nativeSummarySystem, timestamp: 0 }, { role: "user", content: [{ type: "text", text: `# Conversation\n${conversation}\n\n# Instructions\n${nativeTurnPrefixInstructions}` }], timestamp: 1 }] });
    expect(matchesSummaryContext(prefixContext, prefixProof)).toBe(true);
    expect(matchesSummaryContext(context(conversation, nativeTurnPrefixInstructions), prefixProof)).toBe(false);
  });
  it("distinguishes raw branch message scope from SDK-projected summary history", () => {
    const entry = { type: "branch_summary", id: "summary-entry", parentId: "target", fromId: "from", summary: "Synthetic schema example", timestamp: "1970-01-01T00:00:00.001Z" };
    expect(branchMessages([entry])).toEqual([]); // That endpoint deliberately projects only stored message/custom-message entries.
    const projected = simplifyMessage({ role: "branchSummary", summary: entry.summary, fromId: entry.fromId, timestamp: 1 }, { entryId: entry.id, parentEntryId: entry.parentId });
    expect(projected?.raw).toEqual({ role: "branchSummary", summary: entry.summary, fromId: entry.fromId, timestamp: 1 });
    expect(projected?.entryId).toBe(entry.id); expect(projected?.parentEntryId).toBe(entry.parentId);
  });
  it("keeps native routing and owner IDs separate, allowing only errors-to-retry within one operation", () => {
    const route = "aaaaaaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee"; const started = { sessionId: route, outcome: "started" };
    const error = { sessionId: route, ownerSessionId: sid, outcome: "error" };
    expect(() => assertSummaryRoutingHistory(route, sid, [started])).not.toThrow();
    expect(() => assertSummaryRoutingHistory(route, sid, [error, error, started])).not.toThrow();
    for (const bad of [[], [started, started], [{ ...error, sessionId: "ffffffff-bbbb-7ccc-8ddd-eeeeeeeeeeee" }, started], [{ ...error, ownerSessionId: "ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee" }, started],
      ...["done", "aborted", "refused", "started"].map(outcome => [{ ...error, outcome }, started])]) expect(() => assertSummaryRoutingHistory(route, sid, bad)).toThrow();
    expect(() => assertSummaryRoutingHistory(sid, sid, [started])).toThrow();
  });
  it("derives fixture usage from public SDK estimates rather than choosing a UI count", () => {
    const context = normalizeContext({ messages: [{ role: "user", content: [{ type: "text", text: "actual fixture data" }], timestamp: 1 }] });
    const output = assistant([{ type: "text", text: "actual fixture reply" }]); const usage = fixtureEstimatedUsage(context, output);
    expect(usage.input).toBe(context.messages.reduce((sum, message) => sum + estimateTokens(message), 0)); expect(usage.output).toBe(estimateTokens(output));
    expect(usage.totalTokens).toBe(usage.input + usage.output); expect(usage.totalTokens).toBeGreaterThan(0);
  });
  it("scopes native retry policy without reopening Retry214 or changing standard retention/runtime settings", () => {
    expect(sdkRetrySettings("branchSummaryRetry")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 400, maxAgentDelayMs: 800, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("standard")).toEqual({ enabled: false, maxRetries: 0, provider: { maxRetries: 0 } });
    expect(sdkRetrySettings("retryErrors")).toEqual({ enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } });
  });
});
