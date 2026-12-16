import { normalizeContext, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertFixtureModel,
  assertFixtureTools,
  registerScriptedProvider,
  type ScriptedRegistrationAPI,
} from "./fixtures/scripted-model-provider.js";
import {
  API,
  plans,
  PROVIDER,
  ScriptedControl,
  TOOLS,
} from "./fixtures/scriptedProviderControl.js";
import { context, model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("scripted transport unit protocol (not SDK loop conformance)", () => {
  it("registers a public provider and only the two pure tools through a typed public API pick", () => {
    const { control } = fixture();
    const providers: string[] = [];
    const tools: string[] = [];
    const events: string[] = [];
    const api: ScriptedRegistrationAPI = {
      registerProvider(name, config) {
        providers.push(name);
        expect(config.api).toBe(API);
      },
      registerTool(tool) {
        tools.push(tool.name);
      },
      on(event: string) {
        events.push(event);
        return () => undefined;
      },
      setActiveTools() {},
      getActiveTools: () => [...TOOLS],
      getSessionName: () => "Fixture plain",
    };
    registerScriptedProvider(api, control);
    expect(providers).toEqual([PROVIDER]);
    expect(tools).toEqual([...TOOLS]);
    expect(events).toContain("input");
    expect(events).toContain("session_start");
  });
  it("balances text events, retains mutable partial semantics and emits one terminal", async () => {
    const f = fixture();
    const stream = f.stream(model, context(), { sessionId: f.id });
    const events: AssistantMessageEvent[] = [];
    for await (const event of stream) events.push(event);
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "text_start",
      "text_delta",
      "text_end",
      "done",
    ]);
    const final = await stream.result();
    expect(final.stopReason).toBe("stop");
    expect(final.content).toEqual([{ type: "text", text: plans.plain.final }]);
    expect(final.usage.totalTokens).toBe(0);
    expect(final.usage.cost.total).toBe(0);
    const first = events[0];
    if (first?.type !== "start") throw new Error("Missing start");
    expect(first.partial).toBe(final);
    // Do NOT assert historical empty blocks from a live mutable partial after completion.
    expect(f.control.busy(f.id)).toBe(false);
  });
  it("honors onPayload replacement and does not invent an HTTP response", async () => {
    const f = fixture();
    const onResponse = vi.fn();
    const final = await f
      .stream(model, context(), {
        sessionId: f.id,
        onPayload: () => ({ text: "Replacement" }),
        onResponse,
      })
      .result();
    expect(final.content).toEqual([{ type: "text", text: "Replacement" }]);
    expect(onResponse).not.toHaveBeenCalled();
  });
  it("refuses a malformed replacement without leaking arbitrary hook data", async () => {
    const f = fixture();
    const result = await f
      .stream(model, context(), { sessionId: f.id, onPayload: () => ({ secret: "not-exported" }) })
      .result();
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toBe("fixture request refused");
  });
  it.each(["provider", "id", "api"] as const)(
    "refuses wrong %s before request consumption",
    async (key) => {
      const f = fixture();
      expect(() => assertFixtureModel({ ...model, [key]: "wrong" })).toThrow();
      expect(
        (await f.stream({ ...model, [key]: "wrong" }, context(), { sessionId: f.id }).result())
          .stopReason,
      ).toBe("error");
      expect(f.control.has(f.id, 1, "request")).toBe(false);
    },
  );
  it("refuses actual wrong active tools", async () => {
    const f = fixture();
    expect(() => assertFixtureTools(["bash"])).toThrow();
    const wrong = normalizeContext({
      messages: [{ role: "user", content: plans.plain.input, timestamp: 1 }],
      tools: [],
    });
    expect((await f.stream(model, wrong, { sessionId: f.id }).result()).stopReason).toBe("error");
    expect(f.control.has(f.id, 1, "request")).toBe(false);
  });
  it("pre-aborted signals do not invoke the payload hook or consume an ordinal", async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    const hook = vi.fn();
    expect(
      (
        await f
          .stream(model, context(), { sessionId: f.id, signal: controller.signal, onPayload: hook })
          .result()
      ).stopReason,
    ).toBe("aborted");
    expect(hook).not.toHaveBeenCalled();
    expect(f.control.has(f.id, 1, "request")).toBe(false);
  });
  it("abort interrupts a held payload hook and exact-owner finally releases the lease", async () => {
    const f = fixture();
    const controller = new AbortController();
    const stream = f.stream(model, context(), {
      sessionId: f.id,
      signal: controller.signal,
      onPayload: () => new Promise(() => undefined),
    });
    expect(f.control.busy(f.id)).toBe(true);
    controller.abort();
    expect((await stream.result()).stopReason).toBe("aborted");
    expect(f.control.busy(f.id)).toBe(false);
  });
  it("counts a refused extra invocation independently of admitted ordinals", async () => {
    const f = fixture();
    await f.stream(model, context(), { sessionId: f.id }).result();
    expect((await f.stream(model, context(), { sessionId: f.id }).result()).stopReason).toBe(
      "error",
    );
    expect(
      f.control.attempts().map((item) => [item.sessionId, item.admitted, item.outcome]),
    ).toEqual([
      [f.id, 1, "done"],
      [f.id, null, "refused"],
    ]);
    expect(f.control.has(f.id, 2, "request")).toBe(false);
    expect(f.control.attemptedCalls).toBe(2);
  });
  it("counts wrong-model and unknown-session invocations before admission", async () => {
    const f = fixture();
    await f.stream({ ...model, api: "wrong" }, context(), { sessionId: f.id }).result();
    await f.stream(model, context(), { sessionId: "not-an-owned-session" }).result();
    expect(
      f.control.attempts().map((item) => [item.sessionId, item.admitted, item.outcome]),
    ).toEqual([
      [f.id, null, "refused"],
      [null, null, "refused"],
    ]);
  });
  it("late hook resolution after abort cannot resume or overwrite the terminal", async () => {
    const f = fixture();
    const controller = new AbortController();
    let resolveHook: (value: unknown) => void = () => {
      throw new Error("Hook not installed");
    };
    const stream = f.stream(model, context(), {
      sessionId: f.id,
      signal: controller.signal,
      onPayload: () =>
        new Promise((resolve) => {
          resolveHook = resolve;
        }),
    });
    controller.abort();
    const final = await stream.result();
    resolveHook({ text: "forbidden late tail" });
    await Promise.resolve();
    const events: AssistantMessageEvent[] = [];
    for await (const event of stream) events.push(event);
    expect(events.map((event) => event.type)).toEqual(["error"]);
    expect(final.stopReason).toBe("aborted");
    expect(final.content).toEqual([]);
    expect(f.control.has(f.id, 1, "done")).toBe(false);
    expect(f.control.busy(f.id)).toBe(false);
    expect(f.control.attempts()[0]?.outcome).toBe("aborted");
  });
  it("refuses synchronous reentry without consuming the owner's ordinal", async () => {
    const f = fixture("stream");
    const first = f.stream(model, context("stream"), { sessionId: f.id });
    const overlap = f.stream(model, context("stream"), { sessionId: f.id });
    expect((await overlap.result()).stopReason).toBe("error");
    await f.control.waitMarker(f.id, 1, "prefix");
    f.control.release(f.id, 1, "model");
    expect((await first.result()).stopReason).toBe("stop");
    expect(f.control.has(f.id, 2, "request")).toBe(false);
    expect(f.control.attempts().map((item) => item.outcome)).toEqual(["done", "refused"]);
  });
  it("gates Unicode tail on explicit release, not pacing", async () => {
    const f = fixture("stream");
    const stream = f.stream(model, context("stream"), { sessionId: f.id });
    await f.control.waitMarker(f.id, 1, "prefix");
    expect(f.control.has(f.id, 1, "done")).toBe(false);
    f.control.release(f.id, 1, "model");
    expect((await stream.result()).content).toEqual([{ type: "text", text: plans.stream.final }]);
  });
  it.each(["legacyAbort", "slowTask"] as const)(
    "legacy finite %s input retains the real model gate",
    async (scenario) => {
      const f = fixture(scenario);
      const controller = new AbortController();
      const stream = f.stream(model, context(scenario), {
        sessionId: f.id,
        signal: controller.signal,
      });
      await f.control.waitMarker(f.id, 1, "prefix");
      expect(f.control.has(f.id, 1, "done")).toBe(false);
      controller.abort();
      expect((await stream.result()).content).toEqual([{ type: "text", text: "Prefix — " }]);
      expect(f.control.attempts().map((item) => item.outcome)).toEqual(["aborted"]);
    },
  );
  it("cancels a held gate without tail or successful terminal", async () => {
    const f = fixture("abort");
    const controller = new AbortController();
    const stream = f.stream(model, context("abort"), {
      sessionId: f.id,
      signal: controller.signal,
    });
    await f.control.waitMarker(f.id, 1, "prefix");
    controller.abort();
    const result = await stream.result();
    expect(result.stopReason).toBe("aborted");
    expect(result.content).toEqual([{ type: "text", text: "Prefix — " }]);
    expect(f.control.has(f.id, 1, "done")).toBe(false);
    expect(() => f.control.release(f.id, 1, "model")).toThrow();
  });
  it("refuses exhausted ordinals and cold controller replay", async () => {
    const f = fixture();
    await f.stream(model, context(), { sessionId: f.id }).result();
    expect(() => f.control.acquire(f.id)).toThrow();
    const cold = new ScriptedControl(f.control.root, f.control.nonce);
    expect(() => cold.acquire(f.id)).toThrow();
    expect(cold.busy(f.id)).toBe(false);
  });
  it("isolates receipt-writer failure to that root", async () => {
    const bad = fixture();
    const good = fixture();
    writeFileSync(join(bad.control.root, `${bad.id}.1.request.json`), "occupied", {
      flag: "wx",
      mode: 0o600,
    });
    expect((await bad.stream(model, context(), { sessionId: bad.id }).result()).stopReason).toBe(
      "error",
    );
    expect(bad.control.busy(bad.id)).toBe(false);
    expect((await good.stream(model, context(), { sessionId: good.id }).result()).stopReason).toBe(
      "stop",
    );
  });
});
