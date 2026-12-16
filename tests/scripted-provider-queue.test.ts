import { normalizeContext } from "@earendil-works/pi-ai";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertQueuedContext, fixtureInputGuard } from "./fixtures/scripted-model-provider.js";
import {
  API,
  inputForRequest,
  MODEL,
  plans,
  PROVIDER,
  queuePlans,
  ScriptedControl,
  TOOLS,
} from "./fixtures/scriptedProviderControl.js";
import { context, model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("finite queue admissions and continuation UNIT protocol", () => {
  it.each(["queueSteer", "queueRefresh", "queueFollowUp", "queueThree"] as const)(
    "%s keeps queued input admissions separate from natural2/4 model callbacks",
    async (scenario) => {
      const f = fixture(scenario, false);
      const plan = queuePlans[scenario];
      const pi = {
        getActiveTools: () => [...TOOLS],
        getSessionName: () => f.control.binding(f.id).name,
      };
      let idle = true;
      const ctx = { model, isIdle: () => idle, sessionManager: { getSessionId: () => f.id } };
      expect(
        fixtureInputGuard(
          pi,
          f.control,
          { type: "input", source: "rpc", text: plans[scenario].input },
          ctx,
        ),
      ).toEqual({ action: "continue" });
      const initial = context(scenario);
      const history = [...initial.messages];
      const first = f.stream(model, initial, { sessionId: f.id });
      idle = false;
      await f.control.waitMarker(f.id, 1, "held");
      expect(() => f.control.release(f.id, 1, "model")).toThrow(
        "Queued inputs not fully admitted before release",
      );
      for (const text of plan.inputs)
        expect(
          fixtureInputGuard(
            pi,
            f.control,
            { type: "input", source: "rpc", text, streamingBehavior: plan.mode },
            ctx,
          ),
        ).toEqual({ action: "continue" });
      expect(
        f.control.queueInputs(f.id).map((item) => [item.sequence, item.mode, item.text]),
      ).toEqual(plan.inputs.map((text, index) => [index + 1, plan.mode, text]));
      expect(f.control.has(f.id, 1, "prefix")).toBe(false);
      expect(f.control.has(f.id, 1, "done")).toBe(false);
      f.control.release(f.id, 1, "model");
      let last = await first.result();
      expect(last.stopReason).toBe("stop");
      expect(last.content).toEqual([{ type: "text", text: "Mock response." }]);
      for (let index = 0; index < plan.inputs.length; index++) {
        history.push(last, { role: "user", content: plan.inputs[index]!, timestamp: index + 2 });
        // Automatic SDK delivery does not rerun the input hook. SAME production
        // transport validates already-admitted receipts and the actual context.
        const next = normalizeContext({ messages: history });
        expect(() => assertQueuedContext(next.messages, index + 2, scenario)).not.toThrow();
        last = await f.stream(model, next, { sessionId: f.id }).result();
        expect(last.stopReason).toBe("stop");
        expect(last.content).toEqual([{ type: "text", text: "Mock response." }]);
        expect(f.control.has(f.id, index + 2, "context")).toBe(true);
        expect(f.control.has(f.id, index + 2, "input")).toBe(false);
      }
      expect(f.control.attempts().map((item) => [item.admitted, item.outcome])).toEqual(
        Array.from({ length: plan.inputs.length + 1 }, (_, index) => [index + 1, "done"]),
      );
      expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
      const cold = new ScriptedControl(f.control.root, f.control.nonce);
      expect(() => cold.acquire(f.id)).toThrow();
      expect(cold.busy(f.id)).toBe(false);
    },
  );
  it("refuses wrong/bare/busy/order/replayed/image/model/name/tools inputs; abort does not admit a continuation", async () => {
    const f = fixture("queueThree", false);
    const plan = queuePlans.queueThree;
    let idle = true;
    const ctx = { model, isIdle: () => idle, sessionManager: { getSessionId: () => f.id } };
    const pi = {
      getActiveTools: () => [...TOOLS],
      getSessionName: () => f.control.binding(f.id).name,
    };
    const initial = {
      type: "input" as const,
      source: "rpc" as const,
      text: plans.queueThree.input,
    };
    const queued = { ...initial, text: plan.inputs[0]!, streamingBehavior: plan.mode };
    expect(fixtureInputGuard(pi, f.control, queued, ctx)).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, initial, ctx)).toEqual({ action: "continue" });
    expect(fixtureInputGuard(pi, f.control, initial, ctx)).toEqual({ action: "handled" });
    expect(() => f.control.admitQueueInput(f.id, queued.text, plan.mode)).toThrow();
    const controller = new AbortController();
    const first = f.stream(model, context("queueThree"), {
      sessionId: f.id,
      signal: controller.signal,
    });
    idle = false;
    await f.control.waitMarker(f.id, 1, "held");
    expect(() => f.control.acquire(f.id)).toThrow("Overlapping fixture request");
    for (const event of [
      { ...queued, streamingBehavior: "followUp" as const },
      { ...queued, text: plan.inputs[1]! },
      { ...queued, streamingBehavior: undefined },
      { ...queued, images: [{ type: "image" as const, data: "synthetic", mimeType: "image/png" }] },
    ]) {
      expect(fixtureInputGuard(pi, f.control, event, ctx)).toEqual({ action: "handled" });
    }
    expect(
      fixtureInputGuard({ ...pi, getSessionName: () => "wrong" }, f.control, queued, ctx),
    ).toEqual({ action: "handled" });
    expect(fixtureInputGuard({ ...pi, getActiveTools: () => [] }, f.control, queued, ctx)).toEqual({
      action: "handled",
    });
    expect(
      fixtureInputGuard(pi, f.control, queued, { ...ctx, model: { ...model, api: "wrong" } }),
    ).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, queued, { ...ctx, isIdle: () => true })).toEqual({
      action: "handled",
    });
    expect(f.control.queueInputs(f.id)).toEqual([]);
    for (const text of plan.inputs)
      expect(fixtureInputGuard(pi, f.control, { ...queued, text }, ctx)).toEqual({
        action: "continue",
      });
    expect(fixtureInputGuard(pi, f.control, queued, ctx)).toEqual({ action: "handled" });
    controller.abort();
    expect((await first.result()).stopReason).toBe("aborted");
    expect(() => f.control.acquire(f.id)).toThrow("Queue continuation not naturally admitted");
    expect(f.control.queueInputs(f.id)).toHaveLength(3); // Abort is NOT clearQueue.
  });
  it("strict queued contexts reject wrong assistant identity/terminal/user order and extra turns", () => {
    const initial = context("queueSteer");
    const assistant = {
      role: "assistant" as const,
      api: API,
      provider: PROVIDER,
      model: MODEL,
      timestamp: 1,
      content: [{ type: "text" as const, text: "Mock response." }],
      stopReason: "stop" as const,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    const user = { role: "user" as const, content: queuePlans.queueSteer.inputs[0]!, timestamp: 2 };
    expect(() =>
      assertQueuedContext([...initial.messages, assistant, user], 2, "queueSteer"),
    ).not.toThrow();
    for (const bad of [
      { ...assistant, api: "wrong" },
      { ...assistant, stopReason: "aborted" as const },
      { ...assistant, content: [{ type: "text" as const, text: "wrong" }] },
    ])
      expect(() =>
        assertQueuedContext([...initial.messages, bad, user], 2, "queueSteer"),
      ).toThrow();
    expect(() =>
      assertQueuedContext(
        [...initial.messages, assistant, { ...user, content: "arbitrary" }],
        2,
        "queueSteer",
      ),
    ).toThrow();
    expect(() =>
      assertQueuedContext([...initial.messages, assistant, user, user], 2, "queueSteer"),
    ).toThrow();
    expect(() => assertQueuedContext([...initial.messages, assistant, user], 2, "plain")).toThrow();
  });
  it("reads queued admission nonce/sequence/mode/text fail closed, never as retryable absence", () => {
    const f = fixture("queueSteer");
    const value = {
      version: 1,
      nonce: f.control.nonce,
      sessionId: f.id,
      sequence: 1,
      mode: "steer",
      text: queuePlans.queueSteer.inputs[0],
    };
    const path = join(f.control.root, `${f.id}.queue-input-1.json`);
    for (const bad of [
      { ...value, nonce: "wrong" },
      { ...value, sequence: 2 },
      { ...value, mode: "followUp" },
      { ...value, text: "wrong" },
    ]) {
      writeFileSync(path, JSON.stringify(bad), { mode: 0o600 });
      expect(() => f.control.queueInputs(f.id)).toThrow("Invalid queued input admission");
    }
  });
  it("ordinals3/4 belong only to queueThree; old/default/two-input bounds stay closed", () => {
    const three = fixture("queueThree");
    const single = fixture("queueSteer");
    three.control.mark(three.id, 3, "context");
    three.control.mark(three.id, 4, "context");
    expect(three.control.has(three.id, 4, "context")).toBe(true);
    expect(() => single.control.mark(single.id, 3, "context")).toThrow();
    expect(() => three.control.mark(three.id, 5, "context")).toThrow();
    expect(() => inputForRequest("plain", 3)).toThrow();
    expect(() => inputForRequest("queueSteer", 3)).toThrow();
    expect(inputForRequest("queueThree", 4)).toBe("third queued steer");
    expect(() => inputForRequest("queueThree", 5)).toThrow();
    const admitted = three.control.beginAttempt(three.id);
    three.control.finishAttempt(admitted, "done", 4);
    expect(three.control.attempts()[0]?.admitted).toBe(4);
    expect(() =>
      single.control.finishAttempt(single.control.beginAttempt(single.id), "done", 3),
    ).toThrow();
  });
});
