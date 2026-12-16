import { normalizeContext } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { fixtureInputGuard } from "./fixtures/scripted-model-provider.js";
import { plans, seededPlan, streamFollowSeed, TOOLS } from "./fixtures/scriptedProviderControl.js";
import { model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("finite stream-follow real-history transport UNIT subset", () => {
  it("completes exact long seed1 then holds body2 before text with retained SDK-shaped context", async () => {
    const f = fixture("streamFollow", false);
    const plan = seededPlan("streamFollow");
    if (!plan) throw new Error("Missing stream-follow seed");
    const pi = {
      getActiveTools: () => [...TOOLS],
      getSessionName: () => f.control.binding(f.id).name,
    };
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const admit = (text: string) =>
      fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text }, ctx);
    expect(admit(plans.streamFollow.input)).toEqual({ action: "handled" });
    expect(admit(streamFollowSeed.input)).toEqual({ action: "continue" });
    const seedContext = normalizeContext({
      messages: [{ role: "user", content: streamFollowSeed.input, timestamp: 1 }],
      tools: TOOLS.map((name) => ({
        name,
        description: "Synthetic",
        parameters: Type.Object({ value: Type.Literal("synthetic") }),
      })),
    });
    const seed = await f.stream(model, seedContext, { sessionId: f.id }).result();
    expect(seed.stopReason).toBe("stop");
    expect(streamFollowSeed.final.length).toBeGreaterThan(512);
    expect(seed.content).toEqual([{ type: "text", text: streamFollowSeed.final }]);
    expect(() => f.control.release(f.id, 1, "finish")).toThrow("Gate not in immutable plan");
    const ordinaryId = randomUUID();
    f.control.bind(ordinaryId, "plain");
    expect(() => f.control.release(ordinaryId, 1, "finish")).toThrow("Gate not in immutable plan");
    expect(admit(plans.streamFollow.input)).toEqual({ action: "continue" });
    const body = f.stream(
      model,
      normalizeContext({
        messages: [
          ...seedContext.messages,
          seed,
          { role: "user", content: plans.streamFollow.input, timestamp: 2 },
        ],
      }),
      { sessionId: f.id },
    );
    await f.control.waitMarker(f.id, 2, "held");
    expect(f.control.has(f.id, 2, "context")).toBe(true);
    expect(f.control.has(f.id, 2, "done")).toBe(false);
    expect(f.control.has(f.id, 2, "prefix")).toBe(false);
    expect(() => f.control.release(f.id, 2, "finish")).toThrow("Gate is early or retired");
    f.control.release(f.id, 2, "model");
    await f.control.waitMarker(f.id, 2, "prefix");
    const events = body[Symbol.asyncIterator]();
    const types: string[] = [];
    for (let index = 0; index < 4; index++) {
      const event = await events.next();
      if (event.done) throw new Error("Body completed before finish release");
      types.push(event.value.type);
    }
    expect(types).toEqual(["start", "text_start", "text_delta", "text_end"]);
    expect(f.control.has(f.id, 2, "done")).toBe(false);
    expect(f.control.busy(f.id)).toBe(true);
    expect(f.control.attempts().map((item) => [item.admitted, item.outcome])).toEqual([
      [1, "done"],
      [null, "started"],
    ]);
    f.control.release(f.id, 2, "finish");
    expect((await body.result()).content).toEqual([
      { type: "text", text: "Let me check that for you." },
    ]);
    expect(f.control.attempts().map((item) => [item.admitted, item.outcome])).toEqual([
      [1, "done"],
      [2, "done"],
    ]);
    expect(() => f.control.release(f.id, 2, "finish")).toThrow("Gate is early or retired");

    // Reuse this SAME owned root, not a new allocation, to prove finish-phase
    // abort uses the canonical real Signal waiter and cannot record success.
    const abortedId = randomUUID();
    f.control.bind(abortedId, "streamFollow");
    const abortedCtx = { ...ctx, sessionManager: { getSessionId: () => abortedId } };
    const admitAborted = (text: string) =>
      fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text }, abortedCtx);
    expect(admitAborted(streamFollowSeed.input)).toEqual({ action: "continue" });
    const secondSeed = await f.stream(model, seedContext, { sessionId: abortedId }).result();
    expect(admitAborted(plans.streamFollow.input)).toEqual({ action: "continue" });
    const controller = new AbortController();
    const abortedBody = f.stream(
      model,
      normalizeContext({
        messages: [
          ...seedContext.messages,
          secondSeed,
          { role: "user", content: plans.streamFollow.input, timestamp: 2 },
        ],
      }),
      { sessionId: abortedId, signal: controller.signal },
    );
    await f.control.waitMarker(abortedId, 2, "held");
    f.control.release(abortedId, 2, "model");
    await f.control.waitMarker(abortedId, 2, "prefix");
    expect(f.control.has(abortedId, 2, "done")).toBe(false);
    controller.abort();
    expect((await abortedBody.result()).stopReason).toBe("aborted");
    expect(f.control.has(abortedId, 2, "done")).toBe(false);
    expect(f.control.busy(abortedId)).toBe(false);
    expect(() => f.control.release(abortedId, 2, "finish")).toThrow("Gate is early or retired");
    expect(f.control.attempts().map((item) => [item.admitted, item.outcome])).toEqual([
      [1, "done"],
      [2, "done"],
      [1, "done"],
      [2, "aborted"],
    ]);
  });
});
