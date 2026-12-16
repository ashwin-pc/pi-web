import { normalizeContext, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { assertSeededContext, fixtureInputGuard } from "./fixtures/scripted-model-provider.js";
import {
  inputForRequest,
  plans,
  roleNames,
  seededPlan,
  TOOLS,
} from "./fixtures/scriptedProviderControl.js";
import { context, model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("runtime-family finite role/held transport UNIT guards (not UI/SDK lifecycle)", () => {
  it.each([
    ["slowBackground", "slow background task"],
    ["quietBackground", "slow quiet runtime background task"],
    ["quietForeground", "slow quiet runtime foreground task"],
  ] as const)(
    "%s admits exact seeded context then holds BEFORE body text at ordinal2",
    async (scenario, bodyInput) => {
      const f = fixture(scenario, false);
      const plan = seededPlan(scenario);
      if (!plan) throw new Error("Missing finite seeded plan");
      expect(plan.bodyInput).toBe(bodyInput);
      expect(plan.bodyFinal).toBe("Mock response.");
      const pi = {
        getActiveTools: () => [...TOOLS],
        getSessionName: () => f.control.binding(f.id).name,
      };
      const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
      const admit = (value: string) =>
        fixtureInputGuard(pi, f.control, { type: "input", source: "rpc", text: value }, ctx);
      expect(admit(plan.bodyInput)).toEqual({ action: "handled" });
      expect(f.control.has(f.id, 1, "input")).toBe(false);
      expect(admit(plan.seedInput)).toEqual({ action: "continue" });
      const seedContext = normalizeContext({
        messages: [{ role: "user", content: plan.seedInput, timestamp: 1 }],
        tools: TOOLS.map((name) => ({
          name,
          description: "Synthetic",
          parameters: Type.Object({ value: Type.Literal("synthetic") }),
        })),
      });
      const seed = await f.stream(model, seedContext, { sessionId: f.id }).result();
      expect(seed.stopReason).toBe("stop");
      expect(seed.content).toEqual([{ type: "text", text: plan.seedFinal }]);
      expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
      expect(admit(`${plan.bodyInput}!`)).toEqual({ action: "handled" });
      expect(f.control.has(f.id, 2, "input")).toBe(false);
      expect(admit(plan.bodyInput)).toEqual({ action: "continue" });
      const messages = [
        ...seedContext.messages,
        seed,
        { role: "user" as const, content: plan.bodyInput, timestamp: 2 },
      ];
      expect(() =>
        assertSeededContext(
          [...seedContext.messages, { ...seed, stopReason: "aborted" }, messages.at(-1)!],
          2,
          scenario,
        ),
      ).toThrow();
      expect(() =>
        assertSeededContext(
          [...seedContext.messages, { ...seed, api: "wrong" }, messages.at(-1)!],
          2,
          scenario,
        ),
      ).toThrow();
      const stream = f.stream(model, normalizeContext({ messages }), { sessionId: f.id });
      await f.control.waitMarker(f.id, 2, "held");
      expect(f.control.has(f.id, 2, "context")).toBe(true);
      expect(f.control.has(f.id, 2, "prefix")).toBe(false);
      expect(f.control.has(f.id, 2, "done")).toBe(false);
      f.control.release(f.id, 2, "model");
      const events: AssistantMessageEvent[] = [];
      for await (const event of stream) events.push(event);
      expect(events.map((event) => event.type)).toEqual([
        "start",
        "text_start",
        "text_delta",
        "text_end",
        "done",
      ]);
      expect((await stream.result()).content).toEqual([{ type: "text", text: "Mock response." }]);
      expect(f.control.attempts().map((item) => [item.admitted, item.outcome])).toEqual([
        [1, "done"],
        [2, "done"],
      ]);
      expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    },
  );
  it("quietRuntime holds one actual request before text and aborts without a fabricated prefix/final", async () => {
    expect(plans.quietRuntime.input).toBe("quiet runtime");
    const f = fixture("quietRuntime");
    const controller = new AbortController();
    const stream = f.stream(model, context("quietRuntime"), {
      sessionId: f.id,
      signal: controller.signal,
    });

    await f.control.waitMarker(f.id, 1, "held");
    expect(f.control.has(f.id, 1, "prefix")).toBe(false);
    controller.abort();
    const final = await stream.result();
    const events: AssistantMessageEvent[] = [];
    for await (const event of stream) events.push(event);
    expect(events.map((event) => event.type)).toEqual(["start", "error"]);
    expect(final.stopReason).toBe("aborted");
    expect(final.content).toEqual([]);
    expect(f.control.attempts().map((item) => [item.admitted, item.outcome])).toEqual([
      [1, "aborted"],
    ]);
  });
  it("budgetRegression is one immediate exact ordinary final with no held gate", async () => {
    const f = fixture("budgetRegression");
    const final = await f.stream(model, context("budgetRegression"), { sessionId: f.id }).result();
    expect(plans.budgetRegression.input).toBe("budget regression");
    expect(final.content).toEqual([{ type: "text", text: "Mock response." }]);
    expect(f.control.has(f.id, 1, "held")).toBe(false);
    expect(() => f.control.release(f.id, 1, "model")).toThrow("Gate not in immutable plan");
    expect(() => f.control.acquire(f.id)).toThrow("Fixture ordinal exhausted");
    expect(inputForRequest("tool", 1)).toBe(inputForRequest("tool", 2)); // actual tool loop still has ONE user input
  });
  it("finite role labels are bound once, verified on read/input and do not change default callers", () => {
    const f = fixture("plain", false);
    expect(f.control.binding(f.id).name).toBe("Fixture plain");
    const id = randomUUID();
    const bound = f.control.bind(id, "quietRuntime", "current");
    expect(bound.name).toBe("Current mock session");
    expect(f.control.binding(id)).toEqual(bound);
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => id } };
    const input = {
      type: "input" as const,
      source: "rpc" as const,
      text: plans.quietRuntime.input,
    };
    expect(
      fixtureInputGuard(
        { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture quietRuntime" },
        f.control,
        input,
        ctx,
      ),
    ).toEqual({ action: "handled" });
    expect(
      fixtureInputGuard(
        { getActiveTools: () => [...TOOLS], getSessionName: () => roleNames.current },
        f.control,
        input,
        ctx,
      ),
    ).toEqual({ action: "continue" });
    const older = f.control.bind(randomUUID(), "routingOlder", "older");
    expect(older.name).toBe("Older mock session");
    expect(() =>
      Reflect.apply(f.control.bind, f.control, [randomUUID(), "plain", "arbitrary"]),
    ).toThrow("Unknown finite role");
    writeFileSync(
      join(f.control.root, `${id}.binding.json`),
      JSON.stringify({ ...bound, name: "Fixture quietRuntime" }),
    );
    expect(() => f.control.binding(id)).toThrow("Invalid session binding");
  });
});
