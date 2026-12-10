import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { inputForRequest, maximumRequests, requestOrdinalForScenario, plans, isClosedCommandScenario, PROVIDER, MODEL, API } from "./fixtures/scriptedProviderControl.js";
import { assertRevealContext } from "./fixtures/scripted-model-provider.js";
import { revealPlans, revealFinal, revealChunk, isRevealScenario, revealMappedEvents, assertRevealMappedEvents, controlledRevealScenarios, controlledRevealScenario, isControlledRevealScenario, assertControlledRevealPhase, assertControlledRevealLifecycle, assertControlledRevealMessages, assertControlledRevealTree } from "./fixtures/scriptedProviderReveal.js";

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
    expect(Object.keys(revealPlans)).toEqual([...profiles, ...Object.values(controlledRevealScenarios)]);
  });
});

// ROOTLESS finite protocol negatives only: not an SDK run, real tree, WS capture or browser proof.
describe("finite controlled reveal protocol ROOTLESS", () => {
  const identity = { provider: PROVIDER, model: MODEL, api: API };
  const ready = { input: true, request: true, context: true, prefix: true, continuation: false, modelReleased: false, done: false, error: false, aborted: false };
  const nativeLifecycle = (): Record<string, unknown>[] => [
    { type: "agent_start" }, { type: "message_start", message: { role: "user", timestamp: "123" } },
    { type: "message_end", message: { role: "user", timestamp: 123, content: [{ type: "text", text: "streaming reveal fixture" }] } },
    { type: "agent_end", willRetry: false, aborted: false }, { type: "agent_settled" },
  ];
  it("positively correlates public user-start refs with exact user-end content, without inventing start content", () => {
    for (const scenario of Object.values(controlledRevealScenarios)) expect(() => assertControlledRevealLifecycle(scenario, nativeLifecycle())).not.toThrow();
    expect(() => assertControlledRevealLifecycle("revealFade", nativeLifecycle())).toThrow();
  });
  it("refuses wrong roles, foreign timestamps, missing or fabricated user content", () => {
    for (const start of [{ role: "assistant", timestamp: "123" }, { role: "user" }, { role: "user", timestamp: "124" },
      { role: "user", timestamp: "123", content: [{ type: "text", text: "streaming reveal fixture" }] }]) {
      const events = nativeLifecycle(); events[1]!.message = start;
      expect(() => assertControlledRevealLifecycle("revealSplitAcute", events)).toThrow();
    }
    for (const end of [{ role: "user", timestamp: 123 }, { role: "user", timestamp: "123", content: [] },
      { role: "user", timestamp: 0, content: [] }, { role: "assistant", timestamp: 123, content: [] },
      { role: "user", timestamp: 123, content: [{ type: "text", text: "foreign" }] }]) {
      const events = nativeLifecycle(); events[2]!.message = end;
      expect(() => assertControlledRevealLifecycle("revealSplitAcute", events)).toThrow();
    }
  });
  it("keeps the five-envelope cap, unique native lifecycle, cancellation and settlement order strict", () => {
    const events = nativeLifecycle();
    for (const bad of [events.slice(1), [...events, events[0]], [...events].reverse(), [...events.slice(0, 3), events[0], events[4]],
      [...events.slice(0, 3), { type: "agent_end", willRetry: true, aborted: false }, events[4]],
      [...events.slice(0, 3), { type: "agent_end", willRetry: false, aborted: true }, events[4]]]) {
      expect(() => assertControlledRevealLifecycle("revealSplitAcute", bad)).toThrow();
    }
  });
  it.each(Object.values(controlledRevealScenarios))("%s is closed, one genuine input/callback, with no automatic schedule", scenario => {
    const plan = revealPlans[scenario];
    expect(isControlledRevealScenario(scenario)).toBe(true); expect(isRevealScenario(scenario)).toBe(true); expect(isClosedCommandScenario(scenario)).toBe(true);
    expect(inputForRequest(scenario, 1)).toBe("streaming reveal fixture"); expect(maximumRequests(scenario)).toBe(1);
    expect(Object.isFrozen(plan)).toBe(true); expect(Object.isFrozen(plan.chunks)).toBe(true); expect(Object.hasOwn(plan, "waits")).toBe(false);
    expect(plan.chunks.length).toBe(2); expect(plans[scenario].final).toBe(revealFinal(scenario)); expect(revealMappedEvents(scenario).length).toBe(6);
    expect(() => inputForRequest(scenario, 2)).toThrow(); expect(() => requestOrdinalForScenario(scenario, 2)).toThrow(); expect(() => revealChunk(scenario, 0)).toThrow();
    expect(() => assertRevealContext(context(plan.input), scenario, 1)).not.toThrow(); expect(() => assertRevealContext(context(plan.input), scenario, 2)).toThrow();
    expect(() => assertRevealContext([...context(plan.input), ...context(plan.input)], scenario, 1)).toThrow();
    expect(() => assertRevealContext([{ role: "system", content: "invented system" }, ...context(plan.input)] as never, scenario, 1)).toThrow();
    expect(() => assertRevealMappedEvents(scenario, revealMappedEvents(scenario))).not.toThrow();
    const mapped = revealMappedEvents(scenario);
    for (const bad of [mapped.slice(1), mapped.slice(0, -1), [...mapped].reverse(), [...mapped, mapped[0]],
      [...mapped.slice(0, 2), { type: "text_delta", contentIndex: 0, delta: revealFinal(scenario) }, ...mapped.slice(-2)]]) expect(() => assertRevealMappedEvents(scenario, bad)).toThrow();
  });
  it("retains exact UTF16 halves, ZWJs, combining accent and Markdown split without normalization", () => {
    const acute = revealPlans.revealSplitAcute.chunks; const surrogate = revealPlans.revealSplitSurrogate.chunks; const family = revealPlans.revealSplitFamily.chunks;
    expect(acute.map(text => text.charCodeAt(0))).toEqual([0x65, 0x301]); expect(revealFinal("revealSplitAcute")).not.toBe("é");
    expect(surrogate.map(text => text.length)).toEqual([1, 1]); expect(surrogate.map(text => text.charCodeAt(0))).toEqual([0xd83d, 0xde00]);
    expect(JSON.stringify(surrogate)).toBe('["\\ud83d","\\ude00"]'); expect(JSON.parse(JSON.stringify(surrogate))).toEqual(surrogate); expect(revealFinal("revealSplitSurrogate")).toBe("😀");
    expect(Array.from(family[0]!).map(text => text.codePointAt(0))).toEqual([0x1f468]);
    expect(Array.from(family[1]!).map(text => text.codePointAt(0))).toEqual([0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466]);
    expect(revealPlans.revealSettledSelection.chunks).toEqual(["Hello **bold", "** world"]); expect(revealFinal("revealSettledSelection")).toBe("Hello **bold** world");
    expect(Object.keys(controlledRevealScenarios)).toEqual(["acute", "family", "surrogate", "selection"]);
    expect(controlledRevealScenario("surrogate")).toBe("revealSplitSurrogate"); expect(() => controlledRevealScenario("foreign" as never)).toThrow();
  });
  it("requires actual first/continuation publication and rejects early, duplicate, foreign and retired phases", () => {
    for (const scenario of Object.values(controlledRevealScenarios)) {
      expect(() => assertControlledRevealPhase(scenario, 1, "model", ready)).not.toThrow();
      const continued = { ...ready, continuation: true, modelReleased: true };
      expect(() => assertControlledRevealPhase(scenario, 1, "finish", continued)).not.toThrow();
      // A release after prefix publication can arrive just before the provider enters waitGate.
      expect(() => assertControlledRevealPhase(scenario, 1, "model", { ...ready, modelReleased: true }, "wait")).not.toThrow();
      expect(() => assertControlledRevealPhase(scenario, 1, "model", { ...ready, modelReleased: true })).toThrow();
      for (const flag of ["input", "request", "context", "prefix"] as const) expect(() => assertControlledRevealPhase(scenario, 1, "model", { ...ready, [flag]: false })).toThrow();
      for (const flag of ["done", "error", "aborted"] as const) for (const phase of ["model", "finish"] as const) expect(() => assertControlledRevealPhase(scenario, 1, phase, { ...continued, [flag]: true })).toThrow();
      for (const ordinal of [0, 2, -1, NaN]) expect(() => assertControlledRevealPhase(scenario, ordinal, "model", ready)).toThrow();
      for (const phase of ["tool", "continuation", "", null]) expect(() => assertControlledRevealPhase(scenario, 1, phase, ready)).toThrow();
      expect(() => assertControlledRevealPhase(scenario, 1, "finish", ready)).toThrow();
      expect(() => assertControlledRevealPhase(scenario, 1, "finish", { ...continued, continuation: false })).toThrow();
      expect(() => assertControlledRevealPhase(scenario, 1, "finish", { ...continued, modelReleased: false })).toThrow();
      expect(() => assertControlledRevealPhase(scenario, 1, "model", continued)).toThrow();
    }
    expect(() => assertControlledRevealPhase("revealFade", 1, "model", ready)).toThrow();
  });
  it("requires positive user, source/model/API, native linked tree identities and exact final bytes", () => {
    for (const scenario of Object.values(controlledRevealScenarios)) {
      const user = { role: "user", content: [{ type: "text", text: revealPlans[scenario].input }] };
      const assistant = { role: "assistant", ...identity, stopReason: "stop", content: [{ type: "text", text: revealFinal(scenario) }] };
      expect(() => assertControlledRevealMessages([user, assistant], scenario, identity)).not.toThrow();
      for (const bad of [[assistant], [user], [assistant, user], [user, user, assistant], [user, { ...assistant, api: "foreign" }], [user, { ...assistant, provider: "foreign" }], [user, { ...assistant, model: "foreign" }],
        [user, { ...assistant, stopReason: "aborted" }], [user, { ...assistant, errorMessage: "unexpected" }], [user, { ...assistant, content: [{ type: "text", text: `${revealFinal(scenario)} ` }] }],
        [{ ...user, content: "streaming reveal fixture" }, assistant], [{ role: "system", content: "invented" }, user, assistant], [user, { role: "toolResult" }, assistant]]) expect(() => assertControlledRevealMessages(bad, scenario, identity)).toThrow();
      const rows = [{ role: "user", entryId: "user-entry", parentEntryId: "model-entry" }, { role: "assistant", entryId: "assistant-entry", parentEntryId: "user-entry" }];
      const nodes = [{ id: "model-entry", type: "model_change", parentId: null, isOnActivePath: true, isCurrentLeaf: false },
        { id: "user-entry", type: "message", role: "user", parentId: "model-entry", isOnActivePath: true, isCurrentLeaf: false },
        { id: "assistant-entry", type: "message", role: "assistant", parentId: "user-entry", isOnActivePath: true, isCurrentLeaf: true }];
      const tree = { sessionId: "actual-session", leafId: "assistant-entry", nodes };
      expect(() => assertControlledRevealTree("actual-session", rows, tree)).not.toThrow();
      for (const bad of [{ ...tree, sessionId: "foreign" }, { ...tree, leafId: "user-entry" }, { ...tree, nodes: [...nodes, nodes[2]] },
        { ...tree, nodes: nodes.map(node => node.role === "assistant" ? { ...node, parentId: "model-entry" } : node) },
        { ...tree, nodes: nodes.map(node => node.role === "assistant" ? { ...node, isOnActivePath: false } : node) },
        { ...tree, nodes: nodes.map(node => node.role === "user" ? { ...node, parentId: "missing" } : node) },
        { ...tree, nodes: nodes.map(node => node.role === "user" ? { ...node, parentId: "assistant-entry" } : node) },
        { ...tree, nodes: [...nodes, { id: "hidden", type: "custom_message" }] }]) expect(() => assertControlledRevealTree("actual-session", rows, bad)).toThrow();
    }
  });
});
