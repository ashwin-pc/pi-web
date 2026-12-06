import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, inputForRequest, maximumRequests, requestOrdinalForScenario, isClosedCommandScenario, type Binding } from "./fixtures/scriptedProviderControl.js";
import { benchmarkTrial, benchmarkStressBlocks, benchmarkWidths, streamingMarkdownFixtureBlocks, markdownResponse, markdownResponseChunks, markdownResponseDelay, markdownBoundaryDelay, markdownRead, markdownToolCallId, markdownFrameBound, markdownFrameBounds } from "./fixtures/scriptedProviderMarkdown.js";
import { assertMarkdownContext } from "./fixtures/scripted-model-provider.js";

// ROOTLESS data/protocol fixtures only; these are NOT SDK runtime receipts.
const session = "11111111-1111-4111-8111-111111111111";
const identity = { provider: PROVIDER, model: MODEL, api: API };
function context(request: number): TranscriptContext["messages"] {
  const plan = benchmarkTrial(request);
  return [
    { role: "user", content: [{ type: "text", text: plan.input }], timestamp: 1 },
    ...(plan.block === 1 ? [
      { role: "assistant", ...identity, stopReason: "toolUse", content: [{ type: "text", text: markdownResponse("markdownBenchmark", plan.first) }, { type: "toolCall", id: markdownToolCallId(session), name: "read", arguments: { path: markdownRead.path } }] },
      { role: "toolResult", toolName: "read", toolCallId: markdownToolCallId(session), isError: false, content: [{ type: "text", text: markdownRead.contents }] },
    ] : []),
  ] as TranscriptContext["messages"];
}

describe("opt-in SDK Markdown benchmark finite protocol ROOTLESS", () => {
  it("retains default6 and explicit2 repeat semantics without clamping", () => {
    for (const repeats of [2, 6]) {
      const trials = Array.from({ length: repeats * 2 }, (_, index) => benchmarkTrial(index * 2 + 1));
      expect(trials).toHaveLength(repeats * 2);
      expect(trials.map(item => item.bursty)).toEqual(Array.from({ length: repeats * 2 }, (_, index) => Math.floor(index / 2) % 2 === 1));
      expect(trials.map(item => item.first)).toEqual(Array.from({ length: repeats * 2 }, (_, index) => index * 2 + 1));
      expect(trials.at(-1)!.first + 1).toBe(repeats * 4);
    }
    expect(maximumRequests("markdownBenchmark")).toBe(64);
    expect(isClosedCommandScenario("markdownBenchmark")).toBe(true);
    for (let request = 1; request <= 64; request++) {
      expect(requestOrdinalForScenario("markdownBenchmark", request)).toBe(request);
      expect(inputForRequest("markdownBenchmark", request)).toBe(benchmarkTrial(request).input);
    }
    for (const request of [0, -1, 65, NaN, 1.5]) {
      expect(() => benchmarkTrial(request)).toThrow();
      expect(() => inputForRequest("markdownBenchmark", request)).toThrow();
      expect(() => requestOrdinalForScenario("markdownBenchmark", request)).toThrow();
    }
  });
  it("copies exact canonical stress source without importing mock runtime", () => {
    const original = readFileSync(new URL("../server/mock.ts", import.meta.url), "utf8");
    const current = readFileSync(new URL("./fixtures/scriptedProviderMarkdown.ts", import.meta.url), "utf8");
    const stressInitializer = (source: string) => {
      const start = source.indexOf("  const prose = Array.from({ length: 320 }");
      const end = source.indexOf("] as const", start);
      if (start < 0 || end < start) throw new Error("Exact stress initializer missing");
      return source.slice(start, end + "] as const".length);
    };
    expect(stressInitializer(current)).toBe(stressInitializer(original));
    expect(benchmarkStressBlocks[0].match(/Stress paragraph \d+ carries/g)).toHaveLength(320);
    expect(benchmarkStressBlocks[1].match(/const benchmarkValue\d+ =/g)).toHaveLength(900);
    expect(benchmarkStressBlocks[1].match(/\| Row \d+ \|/g)).toHaveLength(420);
    expect(benchmarkWidths).toEqual([97, 211, 53, 389, 144, 610]);
    // Numeric constants independently calculated with authorized Python stdlib
    // literal arithmetic only (NOT project/SDK/browser execution). All data ASCII.
    expect(streamingMarkdownFixtureBlocks.map(text => text.length)).toEqual([4825, 1658]);
    expect(benchmarkStressBlocks.map(text => text.length)).toEqual([67145, 54235]);
    expect(benchmarkStressBlocks.map(text => Buffer.byteLength(text))).toEqual([67145, 54235]);
    expect(benchmarkStressBlocks.map(text => Buffer.byteLength(JSON.stringify(text)))).toEqual([67860, 55598]);
    for (const text of benchmarkStressBlocks) {
      expect(Buffer.byteLength(text)).toBeLessThan(128 * 1024);
      expect(Buffer.byteLength(JSON.stringify(text))).toBeLessThan(128 * 1024);
    }
  });
  it("preserves the original128KiB conflict evidence and applies only the approved benchmark allowance", () => {
    // Production projection.ts carries BOTH text and raw.content; hostEvents.ts
    // broadcasts that complete DTO on message_end. This minimal payload omits
    // the real envelope/usage/tool IDs, so its size is a strict lower bound.
    const minimalCommitted = { text: benchmarkStressBlocks[0], raw: { content: [{ type: "text", text: benchmarkStressBlocks[0] }] } };
    expect(Buffer.byteLength(JSON.stringify(minimalCommitted))).toBe(135773);
    expect(JSON.stringify(minimalCommitted).length).toBe(135773);
    expect(Buffer.byteLength(JSON.stringify(minimalCommitted))).toBeGreaterThan(128 * 1024);
    const minimalContainer = JSON.stringify({ type: "committed_message", message: minimalCommitted });
    expect(minimalContainer.length).toBe(135812);
    expect(Buffer.byteLength(minimalContainer)).toBe(135812);
    const benchmark: Binding = Object.freeze({ version: 1, nonce: "rootless-benchmark", sessionId: session, scenario: "markdownBenchmark", name: "rootless benchmark" });
    expect(Object.isFrozen(markdownFrameBounds)).toBe(true);
    expect(markdownFrameBounds).toEqual({ ordinary: 131072, benchmark: 262144 });
    expect(markdownFrameBound(benchmark)).toBe(262144);
    expect(minimalContainer.length > markdownFrameBound(benchmark)).toBe(false);
    expect(Buffer.byteLength(minimalContainer) > markdownFrameBound(benchmark)).toBe(false);
    for (const scenario of ["markdownCorePaced", "markdownCoreBursty", "apiEventApproved", "stream", "websiteStory", "retryErrors"] as const) {
      // A foreign/ordinary binding with a misleading benchmark name is STILL
      // strict: only actual closed scenario equality can select the allowance.
      const ordinary: Binding = { ...benchmark, nonce: "foreign-ordinary", scenario, name: "markdownBenchmark?streamBaseline=0&frameBound=262144" };
      expect(markdownFrameBound(ordinary)).toBe(131072);
      expect(minimalContainer.length > markdownFrameBound(ordinary)).toBe(true);
      expect(Buffer.byteLength(minimalContainer) > markdownFrameBound(ordinary)).toBe(true);
    }
    for (const scenario of ["markdownBenchmark ", "markdownBenchmarkForeign", "MARKDOWNBENCHMARK", undefined]) {
      // Negative rootless boundary data, never a real SDK Binding or grant.
      const foreign = { ...benchmark, scenario } as unknown as Binding;
      expect(markdownFrameBound(foreign)).toBe(131072);
    }
    // Source arithmetic/data only: actual native metadata remains unmeasured.
    // No native acceptance/performance claim; above the new bound fails closed.
  });
  it("keeps both finite ceilings inclusive and rejects boundary+1 in each actual metric", () => {
    const benchmark: Binding = { version: 1, nonce: "rootless", sessionId: session, scenario: "markdownBenchmark", name: "rootless" };
    for (const binding of [benchmark, { ...benchmark, scenario: "markdownCorePaced" } as Binding]) {
      const maximum = markdownFrameBound(binding); const at = "x".repeat(maximum); const over = at + "x";
      expect(at.length > maximum).toBe(false);
      expect(Buffer.byteLength(at) > maximum).toBe(false);
      expect(over.length > maximum).toBe(true);
      expect(Buffer.byteLength(over) > maximum).toBe(true);
      // The byte guard is independent: non-ASCII metadata can exceed bytes
      // while remaining below the decoded UTF16-unit guard.
      const byteAt = "é".repeat(maximum / 2); const byteOver = byteAt + "x";
      expect(byteAt.length).toBe(maximum / 2);
      expect(Buffer.byteLength(byteAt)).toBe(maximum);
      expect(byteOver.length > maximum).toBe(false);
      expect(Buffer.byteLength(byteOver)).toBe(maximum + 1);
      expect(Buffer.byteLength(byteOver) > maximum).toBe(true);
    }
  });
  it("keeps exact chunk widths,4ms paced and12ms every24 bursty,40/12 native read boundary", () => {
    for (const request of [1, 2, 5, 6, 23, 24, 63, 64]) {
      const plan = benchmarkTrial(request); const chunks = markdownResponseChunks("markdownBenchmark", request);
      const text = markdownResponse("markdownBenchmark", request);
      expect(text).toBe((plan.bursty ? benchmarkStressBlocks : streamingMarkdownFixtureBlocks)[plan.block]);
      expect(chunks.join("")).toBe(text);
      let offset = 0;
      for (const [index, chunk] of chunks.entries()) {
        if (plan.bursty) expect(chunk).toBe(text.slice(offset, offset + benchmarkWidths[index % benchmarkWidths.length]!));
        expect(markdownResponseDelay("markdownBenchmark", request, index)).toBe(plan.bursty ? (index + 1) % 24 === 0 ? 12 : 0 : 4);
        offset += chunk.length;
      }
      expect(markdownBoundaryDelay("markdownBenchmark", request)).toBe(plan.bursty ? 12 : 40);
      for (const index of [-1, NaN, 0.5, chunks.length]) expect(() => markdownResponseDelay("markdownBenchmark", request, index)).toThrow();
    }
  });
  it("requires unseeded context and only a genuine read-result continuation per trial", () => {
    for (const request of [1, 2, 5, 6, 23, 24, 63, 64]) {
      expect(() => assertMarkdownContext(context(request), request, "markdownBenchmark", session)).not.toThrow();
      const turns = context(request);
      expect(() => assertMarkdownContext([...context(1), ...turns], request, "markdownBenchmark", session)).toThrow();
      const changed = JSON.parse(JSON.stringify(turns)) as TranscriptContext["messages"];
      changed[0] = { role: "user", content: [{ type: "text", text: benchmarkTrial(request).input + " " }], timestamp: 1 };
      expect(() => assertMarkdownContext(changed, request, "markdownBenchmark", session)).toThrow();
      if (request % 2 === 0) {
        const withoutResult = turns.slice(0, -1);
        expect(() => assertMarkdownContext(withoutResult, request, "markdownBenchmark", session)).toThrow();
      }
    }
  });
});
