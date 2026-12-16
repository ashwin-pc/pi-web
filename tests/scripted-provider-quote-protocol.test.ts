import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { assertQuotedContext } from "./fixtures/scripted-model-provider.js";
import {
  API,
  MODEL,
  PROVIDER,
  adjacentTextParts,
  assertQuoteInput,
  inputForRequest,
  isQuoteScenario,
  maximumRequests,
  plans,
  quoteAttachments,
  quoteInputText,
  quotePlans,
  quoteSelectionFromSnapshot,
  requestOrdinalForScenario,
  streamFollowSeed,
  type QuoteScenario,
  type QuoteSelection,
  type QuoteSource,
} from "./fixtures/scriptedProviderControl.js";

// Synthetic data for SAME pure production validators, not actual SDK IDs/history.
// No fixture(), files, processes, browser, SDK run or canonical-root allocations.
const sessionId = "12345678-1234-1234-1234-123456789abc";
function authorities(scenario: QuoteScenario) {
  const sources: QuoteSource[] = quotePlans[scenario].questions.map((_, index) => ({
    request: index + 1,
    entryId: index === 0 ? "synthetic-seed-entry" : "synthetic-second-entry",
  }));
  const selections: QuoteSelection[] = sources.map((source, index) => {
    const quote = index === 0 ? "Image attachment support" : "Mock response";
    return quoteSelectionFromSnapshot(scenario, index, sessionId, source.entryId, {
      sessionId,
      sourceMessageId: source.entryId,
      quote,
      bodyText: `🙂${quote}.`,
      startOffset: 2,
      endOffset: 2 + quote.length,
    });
  });
  return { sources, selections };
}
function assistant(text: string): AssistantMessage {
  return {
    role: "assistant",
    api: API,
    provider: PROVIDER,
    model: MODEL,
    timestamp: 1,
    stopReason: "stop",
    content: [{ type: "text", text }],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}
function messages(inputs: readonly string[]): TranscriptContext["messages"] {
  const result: TranscriptContext["messages"][number][] = [];
  for (const [index, text] of inputs.entries()) {
    result.push({ role: "user", content: text, timestamp: index + 1 });
    if (index < inputs.length - 1)
      result.push(assistant(index === 0 ? streamFollowSeed.final : "Mock response."));
  }
  return result;
}

describe("finite quote codec/source/context and adjacent data (rootless units)", () => {
  it.each(["quoteEditor", "quoteCollapsed", "quotePairs"] as const)(
    "%s uses exact v2 normalized quote objects and canonical instruction",
    (scenario) => {
      const { sources, selections } = authorities(scenario);
      const text = quoteInputText(scenario, sessionId, sources, selections);
      expect(() => assertQuoteInput(text, scenario, sessionId, sources, selections)).not.toThrow();
      expect(
        text.startsWith(`${quotePlans[scenario].instruction}\n\n~~~json pi-web-attachments-v2\n`),
      ).toBe(true);
      const attachments = quoteAttachments(scenario, sessionId, sources, selections);
      expect(attachments.map((item) => [item.id, item.label, item.question])).toEqual(
        quotePlans[scenario].questions.map((question, index) => [
          `quote-reply-${index + 1}`,
          `Excerpt ${index + 1}`,
          question,
        ]),
      );
      expect(attachments[0]?.source).toEqual({
        messageId: sources[0]!.entryId,
        startOffset: 2,
        endOffset: 26,
      });
      expect(quotePlans[scenario].wireMessage).toBe(
        scenario === "quotePairs" ? "Keep the answer concise." : "",
      );
    },
  );
  it("rejects wrong version/prefix/question/quote/source/offset/file/ref/extra objects and noncanonical fences", () => {
    const { sources, selections } = authorities("quoteEditor");
    const text = quoteInputText("quoteEditor", sessionId, sources, selections);
    const object = quoteAttachments("quoteEditor", sessionId, sources, selections)[0]!;
    for (const bad of [
      { ...object, type: "file" },
      { ...object, type: "reference" },
      { ...object, question: "arbitrary" },
      { ...object, quote: "other" },
      { ...object, id: "quote-reply-2" },
      { ...object, source: { ...object.source, messageId: "foreign-entry" } },
      { ...object, source: { ...object.source, startOffset: 1 } },
      { ...object, data: "forbidden" },
    ]) {
      const changed = `${quotePlans.quoteEditor.instruction}\n\n~~~json pi-web-attachments-v2\n${JSON.stringify({ version: 2, attachments: [bad] })}\n~~~`;
      expect(() =>
        assertQuoteInput(changed, "quoteEditor", sessionId, sources, selections),
      ).toThrow();
    }
    for (const changed of [
      text.replace('"version":2', '"version":1'),
      text.replace("submitted comments", "attached file"),
      `${text} `,
      text.replace("attachments-v2", "attachments-v1"),
    ])
      expect(() =>
        assertQuoteInput(changed, "quoteEditor", sessionId, sources, selections),
      ).toThrow();
  });
  it("source identity/session/range is independently fixed, not obtained from the submitted object", () => {
    const { sources, selections } = authorities("quotePairs");
    expect(() =>
      quoteAttachments(
        "quotePairs",
        sessionId,
        [sources[0]!, { ...sources[1]!, entryId: sources[0]!.entryId }],
        selections,
      ),
    ).toThrow();
    expect(() =>
      quoteAttachments(
        "quotePairs",
        sessionId,
        [{ ...sources[0]!, request: 2 }, sources[1]!],
        selections,
      ),
    ).toThrow();
    expect(() =>
      quoteAttachments("quotePairs", sessionId, sources, [
        { ...selections[0]!, sessionId: "foreign" },
        selections[1]!,
      ]),
    ).toThrow();
    expect(() =>
      quoteAttachments("quotePairs", sessionId, sources.slice(0, 1), selections),
    ).toThrow();
  });
  it("uses UTF16 code units over captured body text and rejects codepoint/foreign/noninteger observations", () => {
    const source = "synthetic-seed-entry";
    const quote = "Image attachment support";
    const snapshot = {
      sessionId,
      sourceMessageId: source,
      quote,
      bodyText: `🙂${quote}`,
      startOffset: 2,
      endOffset: 26,
    };
    expect(
      quoteSelectionFromSnapshot("quoteEditor", 0, sessionId, source, snapshot).startOffset,
    ).toBe(2);
    for (const bad of [
      { ...snapshot, startOffset: 1, endOffset: 25 },
      { ...snapshot, sourceMessageId: "foreign" },
      { ...snapshot, endOffset: 26.5 },
      { ...snapshot, bodyText: "not the selected source" },
    ])
      expect(() => quoteSelectionFromSnapshot("quoteEditor", 0, sessionId, source, bad)).toThrow();
  });
  it("validates every exact two-/three-turn quote context without a queue/tool/extra turn", () => {
    for (const scenario of ["quoteEditor", "quoteCollapsed", "quotePairs"] as const) {
      const { sources, selections } = authorities(scenario);
      const inputs = [
        streamFollowSeed.input,
        ...(scenario === "quotePairs" ? ["Create another response"] : []),
        quoteInputText(scenario, sessionId, sources, selections),
      ];
      for (let count = 1; count <= inputs.length; count++)
        expect(() =>
          assertQuotedContext(messages(inputs.slice(0, count)), scenario, inputs.slice(0, count)),
        ).not.toThrow();
    }
  });
  it("refuses missing/wrong completed seed and assistant model/API/terminal, substituted users and extra turns", () => {
    const { sources, selections } = authorities("quoteEditor");
    const inputs = [
      streamFollowSeed.input,
      quoteInputText("quoteEditor", sessionId, sources, selections),
    ];
    const valid = messages(inputs);
    const seed = assistant(streamFollowSeed.final);
    for (const bad of [
      { ...seed, stopReason: "aborted" as const },
      { ...seed, api: "wrong" },
      { ...seed, content: [{ type: "text" as const, text: "short replacement" }] },
    ])
      expect(() =>
        assertQuotedContext([valid[0]!, bad, valid[2]!], "quoteEditor", inputs),
      ).toThrow();
    expect(() => assertQuotedContext([valid[0]!, valid[2]!], "quoteEditor", inputs)).toThrow();
    expect(() => assertQuotedContext([...valid, valid[2]!], "quoteEditor", inputs)).toThrow();
    expect(() =>
      assertQuotedContext(
        [...valid.slice(0, 2), { role: "user", content: "arbitrary", timestamp: 2 }],
        "quoteEditor",
        inputs,
      ),
    ).toThrow();
  });
  it("keeps only quotePairs at three callbacks and existing/default/queue ordinal bounds intact", () => {
    expect(maximumRequests("quoteEditor")).toBe(2);
    expect(maximumRequests("quotePairs")).toBe(3);
    expect(maximumRequests("markdownAdjacent")).toBe(1);
    expect(maximumRequests("plain")).toBe(1);
    expect(maximumRequests("tool")).toBe(2);
    expect(maximumRequests("queueThree")).toBe(4);
    expect(requestOrdinalForScenario("quotePairs", 3)).toBe(3);
    expect(requestOrdinalForScenario("queueThree", 4)).toBe(4);
    for (const scenario of [
      "plain",
      "tool",
      "quoteEditor",
      "quoteCollapsed",
      "markdownAdjacent",
    ] as const)
      expect(() => requestOrdinalForScenario(scenario, 3)).toThrow();
    expect(() => requestOrdinalForScenario("quotePairs", 4)).toThrow();
    expect(isQuoteScenario("arbitrary")).toBe(false);
    expect(inputForRequest("quotePairs", 2)).toBe("Create another response");
    expect(() => inputForRequest("quoteEditor", 2)).toThrow(); // No generic serialized-input escape hatch.
  });
  it("adjacent has exactly two independent fixed text blocks and no synthetic tool/intermediate pacing", () => {
    expect(adjacentTextParts).toEqual([
      "## Adjacent block zero\n\nFirst independent buffer.",
      "## Adjacent block one\n\nSecond independent buffer.",
    ]);
    expect(Object.isFrozen(adjacentTextParts)).toBe(true);
    expect(plans.markdownAdjacent.final).toBe(adjacentTextParts.join("\n\n"));
  });
});
