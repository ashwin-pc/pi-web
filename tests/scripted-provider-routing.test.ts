import { normalizeContext } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { assertRoutingContext, fixtureInputGuard } from "./fixtures/scripted-model-provider.js";
import { plans, TOOLS } from "./fixtures/scriptedProviderControl.js";
import { context, model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("finite routing history transport UNIT guards (not SDK lifecycle)", () => {
  it("completes root seed then admits only the exact held ordinal2 with retained seed context", async () => {
    const f = fixture("routingRoot");
    const seed = await f.stream(model, context("routingRoot"), { sessionId: f.id }).result();
    expect(seed.stopReason).toBe("stop");
    expect(f.control.has(f.id, 1, "prefix")).toBe(false);
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture routingRoot" };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const input = {
      type: "input" as const,
      source: "rpc" as const,
      text: plans.routingRoot.secondInput,
    };
    expect(fixtureInputGuard(pi, f.control, { ...input, text: "wrong" }, ctx)).toEqual({
      action: "handled",
    });
    expect(fixtureInputGuard(pi, f.control, input, ctx)).toEqual({ action: "continue" });
    const retained = normalizeContext({
      messages: [
        ...context("routingRoot").messages,
        seed,
        { role: "user", content: plans.routingRoot.secondInput, timestamp: 2 },
      ],
    });
    const controller = new AbortController();
    const stream = f.stream(model, retained, { sessionId: f.id, signal: controller.signal });
    await f.control.waitMarker(f.id, 2, "prefix");
    expect(f.control.has(f.id, 2, "context")).toBe(true);
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
    controller.abort();
    expect((await stream.result()).stopReason).toBe("aborted");
    expect(
      f.control.attempts().map((item) => ({ admitted: item.admitted, outcome: item.outcome })),
    ).toEqual([
      { admitted: 1, outcome: "done" },
      { admitted: 2, outcome: "aborted" },
    ]);
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
  });
  it("refuses root followup admission and lease before completed seed", () => {
    const f = fixture("routingRoot");
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture routingRoot" };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    expect(
      fixtureInputGuard(
        pi,
        f.control,
        { type: "input", source: "rpc", text: plans.routingRoot.secondInput },
        ctx,
      ),
    ).toEqual({ action: "handled" });
    const first = f.control.acquire(f.id);
    first.release();
    expect(() => f.control.acquire(f.id)).toThrow("Routing seed incomplete/unadmitted followup");
    expect(f.control.has(f.id, 2, "input")).toBe(false);
    expect(f.control.has(f.id, 2, "request")).toBe(false);
  });
  it("rejects absent, altered, unfinished or foreign retained root seed context", async () => {
    const f = fixture("routingRoot");
    const seed = await f.stream(model, context("routingRoot"), { sessionId: f.id }).result();
    const first = { role: "user" as const, content: plans.routingRoot.input, timestamp: 1 };
    const last = { role: "user" as const, content: plans.routingRoot.secondInput, timestamp: 2 };
    expect(() => assertRoutingContext([first, seed, last], 2)).not.toThrow();
    expect(() => assertRoutingContext([last], 2)).toThrow();
    expect(() =>
      assertRoutingContext([{ ...first, content: "wrong seed" }, seed, last], 2),
    ).toThrow();
    expect(() =>
      assertRoutingContext([first, { ...seed, stopReason: "aborted" }, last], 2),
    ).toThrow();
    expect(() => assertRoutingContext([first, { ...seed, model: "foreign" }, last], 2)).toThrow();
    expect(() =>
      assertRoutingContext(
        [first, { ...seed, content: [{ type: "text", text: "invented answer" }] }, last],
        2,
      ),
    ).toThrow();
    expect(() =>
      assertRoutingContext([first, seed, { ...last, content: "wrong task" }], 2),
    ).toThrow();
    expect(() => assertRoutingContext([first, seed, last], 3)).toThrow();
  });
  it("older history seed is finite, completed and strictly single-turn", async () => {
    const f = fixture("routingOlder");
    const result = await f.stream(model, context("routingOlder"), { sessionId: f.id }).result();
    expect(result.stopReason).toBe("stop");
    expect(result.content).toEqual([{ type: "text", text: plans.routingOlder.final }]);
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
  });
});
