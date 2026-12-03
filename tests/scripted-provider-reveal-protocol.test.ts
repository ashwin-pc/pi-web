import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { inputForRequest, maximumRequests, requestOrdinalForScenario, plans } from "./fixtures/scriptedProviderControl.js";
import { assertRevealContext } from "./fixtures/scripted-model-provider.js";
import { revealPlans, revealFinal, revealChunk, isRevealScenario, revealMappedEvents, assertRevealMappedEvents } from "./fixtures/scriptedProviderReveal.js";

// ROOTLESS protocol/source-contract data, not SDK/browser/native animation evidence.
const profiles = ["revealFade", "revealRapid", "revealDuplicate", "revealReference"] as const;
const context = (content: unknown) => [{ role: "user", content, timestamp: 1 }] as TranscriptContext["messages"];
describe("finite automatic reveal protocol ROOTLESS", () => {
  it.each(profiles)("%s has one exact input/callback/text block and immutable automatic chunks", scenario => {
    const plan = revealPlans[scenario];
    expect(inputForRequest(scenario, 1)).toBe(plan.input);
    expect(plans[scenario].final).toBe(revealFinal(scenario));
    expect(maximumRequests(scenario)).toBe(1);
    expect(() => inputForRequest(scenario, 2)).toThrow();
    expect(() => requestOrdinalForScenario(scenario, 3)).toThrow();
    expect(Object.isFrozen(plan)).toBe(true); expect(Object.isFrozen(plan.chunks)).toBe(true); expect(Object.isFrozen(plan.waits)).toBe(true);
    expect(plan.chunks.map((_, index) => revealChunk(scenario, index).text).join("")).toBe(revealFinal(scenario));
    expect(() => assertRevealContext(context(plan.input), scenario, 1)).not.toThrow();
    expect(() => assertRevealContext(context([{ type: "text", text: plan.input }]), scenario, 1)).not.toThrow();
  });
  it("exact literal chunks match pinned original mock source without importing its lifecycle", () => {
    const source = readFileSync(new URL("../server/mock.ts", import.meta.url), "utf8");
    const markers = { revealFade: "withStreamingReveal", revealRapid: "withStreamingRevealRapid", revealDuplicate: "withStreamingRevealDuplicate", revealReference: "withStreamingRevealReference" } as const;
    for (const scenario of profiles) {
      const start = source.indexOf(`} else if (${markers[scenario]}) {`);
      const end = source.indexOf("} else if (", start + 1);
      expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start);
      const section = source.slice(start, end);
      expect(section).toContain(`const chunks = [${revealPlans[scenario].chunks.map(value => JSON.stringify(value)).join(", ")}];`);
      expect(section).toContain("waitForMockRun(420)");
      if (scenario !== "revealFade") expect(section).toContain("waitForMockRun(120)");
    }
  });
  it("preserves every420ms fade wait and exact120/420 append/finalization waits, not350ms stretching", () => {
    expect(revealPlans.revealFade.chunks).toEqual(["Hello ", "**bold", "** world", "\n\nFinal tail."]);
    expect(revealPlans.revealFade.waits).toEqual([420, 420, 420, 420]);
    expect(revealPlans.revealRapid.chunks).toEqual(["Rapid", " update"]);
    expect(revealPlans.revealDuplicate.chunks).toEqual(["Hello", " more\n\nHello"]);
    expect(revealPlans.revealReference.chunks).toEqual(["[link][guide] **steady** tail", "\n\n[guide]: https://example.com"]);
    for (const scenario of profiles) {
      expect(revealPlans[scenario].waits.length).toBe(revealPlans[scenario].chunks.length);
      expect(revealChunk(scenario, revealPlans[scenario].chunks.length - 1).wait).toBe(420);
      if (scenario !== "revealFade") expect(revealPlans[scenario].waits).toEqual([120, 420]);
    }
  });
  it("rejects arbitrary chunk/profile access instead of exposing a timer/payload service", () => {
    for (const scenario of profiles) for (const index of [-1, 0.5, NaN, revealPlans[scenario].chunks.length]) expect(() => revealChunk(scenario, index)).toThrow();
    for (const name of ["streamFollow", "revealSplit", "reveal", "", "REVEALRAPID"]) {
      expect(isRevealScenario(name)).toBe(false);
      expect(() => revealFinal(name as never)).toThrow(); expect(() => revealChunk(name as never, 0)).toThrow();
    }
  });
  it("refuses missing/foreign/extra/image/tool context, aliases and additional callbacks", () => {
    for (const scenario of profiles) {
      const input = revealPlans[scenario].input;
      for (const value of [[], [{ role: "user", content: `${input} `, timestamp: 1 }], [...context(input), ...context(input)],
        [{ role: "user", content: [{ type: "text", text: input }, { type: "image", data: "synthetic", mimeType: "image/png" }], timestamp: 1 }],
        [...context(input), { role: "toolResult", toolName: "read", content: "synthetic", timestamp: 1 }]]) {
        expect(() => assertRevealContext(value as TranscriptContext["messages"], scenario, 1)).toThrow();
      }
      expect(() => assertRevealContext(context(input), scenario, 2)).toThrow();
    }
    expect(() => assertRevealContext(context("streaming reveal rapid"), "plain", 1)).toThrow();
  });
  it("mapped protocol requires exact real start/text0/deltas/end/assistant-stop order, no fabricated final-only substitute", () => {
    for (const scenario of profiles) {
      const expected = [
        { type: "message_start", role: "assistant" }, { type: "text_start", contentIndex: 0 },
        ...revealPlans[scenario].chunks.map(delta => ({ type: "text_delta", contentIndex: 0, delta })),
        { type: "text_end", contentIndex: 0, content: revealFinal(scenario) },
        { type: "message_end", role: "assistant", content: [{ type: "text", text: revealFinal(scenario) }], stopReason: "stop" },
      ];
      expect(revealMappedEvents(scenario)).toEqual(expected);
      expect(() => assertRevealMappedEvents(scenario, expected)).not.toThrow();
      for (const bad of [expected.slice(1), expected.slice(0, -1), [...expected, expected[0]], [...expected].reverse(),
        [...expected.slice(0, 2), { type: "text_delta", contentIndex: 2, delta: revealFinal(scenario) }, ...expected.slice(-2)]]) {
        expect(() => assertRevealMappedEvents(scenario, bad)).toThrow();
      }
    }
  });
  it("does not change old stream-follow/quote/read/queue bounds or create extra scenario aliases", () => {
    expect(maximumRequests("streamFollow")).toBe(2); expect(maximumRequests("quotePairs")).toBe(3);
    expect(maximumRequests("markdownCorePaced")).toBe(3); expect(maximumRequests("queueThree")).toBe(4);
    expect(Object.keys(revealPlans)).toEqual(profiles);
  });
});
