import { type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { plans } from "./fixtures/scriptedProviderControl.js";
import { context, model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("thinking-card public transport UNIT guards (not SDK lifecycle)", () => {
  it("holds after two thinking deltas, preserves mutable partial and exact final block order", async () => {
    const f = fixture("thinkingCard");
    const stream = f.stream(model, context("thinkingCard"), { sessionId: f.id });
    const events: AssistantMessageEvent[] = [];
    let thoughtDeltas = 0;
    for await (const event of stream) {
      events.push(event);
      if (event.type === "thinking_delta" && ++thoughtDeltas === 2) {
        expect(event.partial.content).toEqual([
          { type: "thinking", thinking: plans.thinkingCard.heading + plans.thinkingCard.body },
        ]);
        expect(f.control.has(f.id, 1, "thinking-prefix")).toBe(true);
        expect(f.control.has(f.id, 1, "done")).toBe(false);
        f.control.release(f.id, 1, "model");
      }
    }
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "thinking_start",
      "thinking_delta",
      "thinking_delta",
      "thinking_end",
      "text_start",
      "text_delta",
      "text_end",
      "done",
    ]);
    expect(
      events.filter((event) => event.type === "thinking_delta").map((event) => event.delta),
    ).toEqual([plans.thinkingCard.heading, plans.thinkingCard.body]);
    expect(
      events
        .filter(
          (event) =>
            event.type === "thinking_start" ||
            event.type === "thinking_delta" ||
            event.type === "thinking_end",
        )
        .map((event) => event.contentIndex),
    ).toEqual([0, 0, 0, 0]);
    expect(
      events
        .filter(
          (event) =>
            event.type === "text_start" || event.type === "text_delta" || event.type === "text_end",
        )
        .map((event) => event.contentIndex),
    ).toEqual([1, 1, 1]);
    const final = await stream.result();
    expect(final.stopReason).toBe("stop");
    expect(final.content).toEqual([
      {
        type: "thinking",
        thinking:
          "**Inspecting request**\n\nFirst I will inspect the request and decide what to answer.",
      },
      { type: "text", text: "Final answer after thinking." },
    ]);
    const start = events[0];
    if (start?.type !== "start") throw new Error("Missing actual transport start");
    expect(start.partial).toBe(final);
    expect(f.control.attempts().map((item) => item.outcome)).toEqual(["done"]);
  });
  it("refuses early/wrong-ordinal/tool gates and closes open thinking on genuine abort without final text", async () => {
    const f = fixture("thinkingCard");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("early or retired");
    expect(() => f.control.release(f.id, 2, "model")).toThrow("Gate not in immutable plan");
    expect(() => f.control.release(f.id, 1, "tool")).toThrow("Gate not in immutable plan");
    const controller = new AbortController();
    const stream = f.stream(model, context("thinkingCard"), {
      sessionId: f.id,
      signal: controller.signal,
    });
    await f.control.waitMarker(f.id, 1, "thinking-prefix");
    controller.abort();
    const final = await stream.result();
    const events: AssistantMessageEvent[] = [];
    for await (const event of stream) events.push(event);
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "thinking_start",
      "thinking_delta",
      "thinking_delta",
      "thinking_end",
      "error",
    ]);
    expect(final.stopReason).toBe("aborted");
    expect(final.content).toEqual([
      { type: "thinking", thinking: plans.thinkingCard.heading + plans.thinkingCard.body },
    ]);
    expect(f.control.has(f.id, 1, "done")).toBe(false);
    expect(f.control.busy(f.id)).toBe(false);
    expect(f.control.attempts().map((item) => item.outcome)).toEqual(["aborted"]);
    expect(() => f.control.release(f.id, 1, "model")).toThrow("early or retired");
  });
});
