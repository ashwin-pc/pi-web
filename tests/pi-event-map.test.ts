import { describe, expect, it } from "vitest";
import { mapPiEvent, type HarnessEventDto } from "../server/session/piEventMap.js";
import { pi087Events } from "./fixtures/pi-0.87-events.js";

describe("pi event wire mapping", () => {
  it("maps the recorded pi event surface without cumulative streaming messages", () => {
    const mapped = pi087Events.map(mapPiEvent);
    expect(mapped).toMatchSnapshot();
    const updates = mapped.filter((item) => item.kind === "event" && item.event.type === "message_update");
    expect(updates.map((item) => item.kind === "event" && item.event.type === "message_update" ? item.event.assistantMessageEvent.type : "")).toEqual(["text_start", "text_delta", "text_end"]);
    for (const update of updates) {
      expect(update).not.toHaveProperty("event.message");
      expect(update).not.toHaveProperty("event.assistantMessageEvent.partial");
    }
  });

  it("leaves a tool result's structured copy off the wire", () => {
    const content = [{ type: "text", text: "tail of the output" }];
    const result = { content, details: { truncation: { truncated: true } }, structuredContent: { output: "x".repeat(1_048_576) } };
    const base = { toolCallId: "call-1", toolName: "bash", args: { command: "seq 1 300000" } };
    const end = mapPiEvent({ type: "tool_execution_end", ...base, result, isError: false } as any);
    const update = mapPiEvent({ type: "tool_execution_update", ...base, partialResult: result } as any);
    expect(end).toMatchObject({ kind: "event", event: { result: { content, details: result.details } } });
    expect(end).not.toHaveProperty("event.result.structuredContent");
    expect(update).not.toHaveProperty("event.partialResult.structuredContent");
    expect(JSON.stringify(end).length).toBeLessThan(1_000);
    expect(result.structuredContent.output).toHaveLength(1_048_576); // the SDK's own object is untouched
  });

  it("keeps a call one tool made to another off the wire", () => {
    const nested = { toolCallId: "call-1/1", toolName: "bash", args: { command: "ls" }, parentToolCallId: "call-1" };
    expect(mapPiEvent({ type: "tool_execution_start", ...nested } as any)).toEqual({ kind: "nested" });
    expect(mapPiEvent({ type: "tool_execution_update", ...nested, partialResult: { content: [] } } as any)).toEqual({ kind: "nested" });
    expect(mapPiEvent({ type: "tool_execution_end", ...nested, result: { content: [] }, isError: false } as any)).toEqual({ kind: "nested" });
    // The calling tool itself is still reported.
    expect(mapPiEvent({ type: "tool_execution_start", toolCallId: "call-1", toolName: "codemode", args: {} } as any)).toMatchObject({ kind: "event" });
  });

  it("keeps the open harness escape hatch JSON-round-trip tolerant", () => {
    const event: HarnessEventDto = { type: "harness_event", harness: "future", payload: { type: "new_event", value: 1 } };
    expect(JSON.parse(JSON.stringify(event))).toEqual(event);
  });
});
