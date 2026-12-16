import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
type Binding = { sessionId: string };
import { record, ScriptedHost } from "./fixtures/scriptedHost.js";

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for condition");
}

describe("normal SDK API event binding", () => {
  let host: ScriptedHost | undefined;
  let prepared: Binding | undefined;
  beforeAll(async () => {
    host = await ScriptedHost.start();
    try {
      prepared = {
        sessionId: await host.initial({
          name: "Fixture event stream",
          turns: [
            [
              {
                type: "thinking",
                parts: [
                  "**Inspecting request**\n\n",
                  "First I will inspect the request and decide what to answer.",
                ],
              },
              { type: "delay", milliseconds: 800 },
              { type: "text", text: "Final answer after thinking." },
            ],
          ],
        }),
      };
    } catch (primary) {
      try {
        await host.close();
      } catch (cleanup) {
        throw new AggregateError(
          [primary, cleanup],
          "API event setup/cleanup failures",
          {
            cause: primary,
          },
        );
      }
      throw primary;
    }
  }, 70_000);
  afterAll(async () => {
    if (host) await host.close();
  }, 10_000);
  afterEach(({ task }) => {
    if (task.result?.state === "fail") console.error(host?.diagnostics());
  });

  it("preserves raw events and checks the assistant selector", async ({
    signal,
  }) => {
    const app = host;
    const binding = prepared;
    if (!app || !binding) throw new Error("API event setup incomplete");
    const ws = await app.wire(binding.sessionId);
    const events = ws.events;
    await fetch(app.origin + "/api/prompt", {
      method: "POST",
      headers: {
        ...app.headers,
        "content-type": "application/json",
        "x-pi-web-test-client-intent": "api-test",
      },
      body: JSON.stringify({
        sessionId: binding.sessionId,
        message: "thinking card",
        mode: "steer",
        attachments: [],
      }),
      signal,
    });
    await waitForCondition(() =>
      events.some(
        (event) =>
          event.type === "agent_event" &&
          record(event.event).type === "agent_settled",
      ),
    );
    await waitForCondition(() =>
      events.some(
        (event) =>
          event.type === "session-settled" &&
          event.sessionId === binding.sessionId,
      ),
    );
    expect(
      events.find((event) => event.type === "session-settled")?.status,
    ).toMatchObject({
      sessionId: binding.sessionId,
      state: "idle",
      pendingWakeups: 0,
      settled: true,
    });
    const lifecycle = events.filter(
      (event) =>
        event.type === "agent_event" ||
        event.type === "session_runtime_changed",
    );
    for (let index = 0; index < lifecycle.length; index += 1) {
      if (lifecycle[index].type === "agent_event")
        expect(lifecycle[index + 1]?.type).toBe("session_runtime_changed");
    }
    const deltas = events.filter(
      (event) =>
        event.type === "agent_event" &&
        record(event.event).type === "message_update",
    );
    for (const event of deltas) {
      expect(record(event.event).assistantMessageEvent).toHaveProperty(
        "contentIndex",
      );
      expect(record(event.event).assistantMessageEvent).not.toHaveProperty(
        "partial",
      );
    }

    const userEvents = events.filter(
      (event) =>
        event.type === "agent_event" &&
        ["message_start", "message_end"].includes(
          String(record(event.event).type),
        ) &&
        record(record(event.event).message).role === "user",
    );
    expect(userEvents.map((event) => record(event.event).type)).toEqual([
      "message_start",
      "message_end",
    ]);
    // Native message_start is a role/timestamp ref, not cumulative content.
    const userStart = record(record(userEvents[0]?.event).message);
    const userEnd = record(record(userEvents[1]?.event).message);
    expect(userEnd.content).toEqual([{ type: "text", text: "thinking card" }]);
    expect(userStart.timestamp).toBe(String(userEnd.timestamp));
    const assistantStart = events.findIndex(
      (event) =>
        event.type === "agent_event" &&
        record(event.event).type === "message_start" &&
        record(record(event.event).message).role === "assistant",
    );
    expect(events.indexOf(userEvents[0]!)).toBeLessThan(
      events.indexOf(userEvents[1]!),
    );
    expect(events.indexOf(userEvents[1]!)).toBeLessThan(assistantStart);
    const assistantLifecycle = events
      .filter(
        (event) =>
          event.type === "agent_event" &&
          (record(event.event).type === "message_update" ||
            (record(event.event).type === "message_start" &&
              record(record(event.event).message).role === "assistant")),
      )
      .map((event) =>
        record(event.event).type === "message_start"
          ? "message_start"
          : `${record(record(event.event).assistantMessageEvent).type}:${record(record(event.event).assistantMessageEvent).contentIndex}`,
      );
    expect(assistantLifecycle).toEqual([
      "message_start",
      "thinking_start:0",
      "thinking_delta:0",
      "thinking_delta:0",
      "thinking_end:0",
      "text_start:1",
      "text_delta:1",
      "text_end:1",
    ]);
    expect(
      events.find(
        (event) =>
          event.type === "agent_event" &&
          record(event.event).type === "agent_end",
      )?.event,
    ).toMatchObject({ aborted: false, willRetry: false });
    ws.close();
    // Inspect SDK context and terminal state after the complete public-event oracle.
    signal.throwIfAborted();
    await app.idle(binding.sessionId);
    expect(app.requests(binding.sessionId)).toHaveLength(1);
    expect(app.requests(binding.sessionId)[0]).toMatchObject({
      nativeSignal: true,
      messages: expect.arrayContaining([
        {
          role: "user",
          content: [{ type: "text", text: "thinking card" }],
          timestamp: expect.any(Number),
        },
      ]),
    });
    expect(app.log("response", binding.sessionId)).toMatchObject([
      { stopReason: "stop" },
    ]);
    app.budget.remaining("work");
  }, 5_000);
});
