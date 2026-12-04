import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { API, MODEL, PROVIDER, plans, maximumRequests, inputForRequest, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { visualInputs, visualQueuedInputs, visualInitialDelay, isVisualScenario, assertVisualContext, assertVisualRegistry, type VisualScenario, type VisualRegistry } from "./fixtures/scriptedProviderVisual.js";
import { isFinalOnlyPresentationScenario, assertAutomaticThinkingContext } from "./fixtures/scripted-model-provider.js";

// Rootless validators only: data below are negative/positive unit fixtures, never SDK receipts.
const identity = { provider: PROVIDER, model: MODEL, api: API, extensionPath: "/fixture/provider.ts" };
const context = (value: unknown[]) => value as TranscriptContext["messages"];
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const assistant = (scenario: VisualScenario) => ({ role: "assistant", ...identity, stopReason: "stop", content: [{ type: "text", text: plans[scenario].final }] });
function registry(): VisualRegistry {
  const root = { version: 1 as const, nonce: "nonce", sessionId: "11111111-1111-4111-8111-111111111111", reason: "startup", cwd: "/owned/workspace", previousSessionFile: null, sessionFile: "/owned/agent/sessions/root.jsonl", observedName: null, ...identity };
  return { plan: { version: 1, nonce: "nonce", scenario: "visualMermaid", rootId: root.sessionId, cwd: root.cwd, sessionRoot: "/owned/agent/sessions" }, root,
    created: { ...root, sessionId: "22222222-2222-4222-8222-222222222222", reason: "new", previousSessionFile: root.sessionFile, sessionFile: "/owned/agent/sessions/new.jsonl" } };
}
describe("finite visual contracts ROOTLESS", () => {
  it.each(Object.keys(visualInputs) as VisualScenario[])("%s has its exact own literal and closed commands", scenario => {
    expect(isVisualScenario(scenario)).toBe(true); expect(isClosedCommandScenario(scenario)).toBe(true);
    expect(inputForRequest(scenario, 1)).toBe(visualInputs[scenario]);
    expect(() => inputForRequest(scenario, 2)).toThrow();
    expect(() => assertVisualContext(context([user(visualInputs[scenario])]), scenario, 1, plans[scenario].final, identity, 0)).not.toThrow();
    for (const text of ["please return mermaid", "Compare this with the alternate approach.", "Which branch preserves the mobile draft?", " " + visualInputs[scenario]]) {
      expect(() => assertVisualContext(context([user(text)]), scenario, 1, plans[scenario].final, identity, 0)).toThrow();
    }
  });
  it("preserves complete-message delivery for original presentation branches, not streaming profiles", () => {
    for (const scenario of ["visualMermaid", "visualQuote", "visualQueue", "imageArtifact", "reportArtifact", "longReportArtifact", "htmlArtifact"] as const) expect(isFinalOnlyPresentationScenario(scenario)).toBe(true);
    for (const scenario of ["stream", "sanitizedPaced", "collapsePaced", "revealRapid", "markdownAdjacent", "thinkingCard", "thinkingCardAutomatic", "tool"] as const) expect(isFinalOnlyPresentationScenario(scenario)).toBe(false);
    const automatic = plans.thinkingCardAutomatic;
    expect(automatic).toEqual({ ...plans.thinkingCard, automaticMilliseconds: 800 });
    expect(Object.hasOwn(plans.thinkingCard, "automaticMilliseconds")).toBe(false);
    expect(maximumRequests("thinkingCardAutomatic")).toBe(1);
    expect(isClosedCommandScenario("thinkingCardAutomatic")).toBe(true);
    expect(() => assertAutomaticThinkingContext(context([user(automatic.input)]), 1)).not.toThrow();
    for (const messages of [[], [user(automatic.input), user(automatic.input)], [user("different")], [{ ...user(automatic.input), content: [...user(automatic.input).content, { type: "image", data: "forbidden", mimeType: "image/png" }] }]]) {
      expect(() => assertAutomaticThinkingContext(context(messages), 1)).toThrow();
    }
    expect(() => assertAutomaticThinkingContext(context([user(automatic.input)]), 2)).toThrow();
  });

  it("reuses exact canonical final bytes but does not alias the visual prompt", () => {
    expect(plans.visualMermaid.final).toBe(plans.mermaidValid.final);
    expect(plans.visualQuote.final).toBe(plans.markdown.final);
    expect(maximumRequests("visualQuote")).toBe(1); expect(maximumRequests("visualQueue")).toBe(3);
    expect(visualInitialDelay).toBe(2500);
    expect(isVisualScenario("__proto__")).toBe(false);
  });
  it("admits natural early-steering and ordinary steering lineages without forcing callback count", () => {
    const initial = user(visualInputs.visualQueue); const steer = user(visualQueuedInputs[0]!); const follow = user(visualQueuedInputs[1]!); const response = assistant("visualQueue");
    const check = (items: unknown[], request: number, admitted = 2) => assertVisualContext(context(items), "visualQueue", request, plans.visualQueue.final, identity, admitted);
    expect(() => check([initial, steer], 1)).not.toThrow();
    expect(() => check([initial, steer, response, follow], 2)).not.toThrow();
    expect(() => check([initial, response, steer], 2)).not.toThrow();
    expect(() => check([initial, response, steer, response, follow], 3)).not.toThrow();
    for (const items of [[initial, follow], [initial, steer, follow], [initial, steer, response, steer], [initial, { ...response, provider: "anthropic" }, steer]]) expect(() => check(items, 2)).toThrow();
    expect(() => check([initial, steer], 1, 0)).toThrow();
    expect(() => check([initial], 4)).toThrow();
    expect(() => check([initial], 1, 3)).toThrow();
  });
  it("joins exactly one authentic empty unnamed New with distinct startup/session-file lineage", () => {
    const value = registry(); expect(() => assertVisualRegistry(value, identity)).not.toThrow();
    expect(() => assertVisualRegistry({ plan: value.plan, root: value.root }, identity)).not.toThrow();
    for (const patch of [{ reason: "startup" }, { observedName: "Launch research workspace" }, { provider: "anthropic" }, { api: "foreign" }, { previousSessionFile: null }, { sessionFile: value.root.sessionFile }, { sessionId: value.root.sessionId }, { cwd: "/foreign" }]) {
      expect(() => assertVisualRegistry({ ...value, created: { ...value.created!, ...patch } }, identity)).toThrow();
    }
  });
});
