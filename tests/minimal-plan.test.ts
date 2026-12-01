import { describe, expect, it } from "vitest";
import { planMinimalActivity, type MinimalActivityItem } from "../server/shared/minimalActivity.js";
import { applyPreviewEvent, assistantPreview, type PreviewEvent, type ResponsePreview } from "../server/shared/responsePreview.js";

describe("canonical minimal activity defaults", () => {
  it("preserves the full-session grouping and active-tail policy", () => {
    const cases: MinimalActivityItem[] = [{ kind: "boundary" }, { kind: "thinking" }, { kind: "thinking", running: true }, { kind: "tool" }, { kind: "tool", running: true }, { kind: "tool", error: true }];
    for (const a of cases) for (const b of cases) for (const c of cases) for (const streaming of [false, true]) {
      const items = [a, b, c]; const expected: { start: number; end: number; active: boolean }[] = [];
      for (let start = 0; start < items.length;) {
        if (items[start].kind === "boundary" || items[start].error) { start++; continue; }
        let end = start + 1; while (end < items.length && items[end].kind !== "boundary" && !items[end].error) end++;
        expected.push({ start, end, active: items.slice(start, end).some(item => item.running) || (streaming && end === items.length) }); start = end;
      }
      expect(planMinimalActivity(items, streaming).map(({ start, end, active }) => ({ start, end, active }))).toEqual(expected);
    }
  });
  it("preserves empty text-start boundaries and their order through bounded streaming publications", () => {
    let value: ResponsePreview | undefined = assistantPreview([]);
    const send = (event: PreviewEvent) => { value = applyPreviewEvent(value, event) ?? value; };
    send({ type: "agent_start" });
    send({ type: "message_start", message: { role: "assistant", content: [] } });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    if (value?.status === "ready") expect(value.messages?.flatMap(message => message.parts || []).find(part => part.type === "thinking")).toMatchObject({ text: "", streaming: true, minimalActive: true });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Reasoning ".repeat(300) } });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0 } });
    const thinking = () => value?.status === "ready" ? value.messages?.flatMap(message => message.parts || []).find(part => part.type === "thinking") : undefined;
    expect(thinking()).toMatchObject({ streaming: false, minimalActive: true });
    send({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
    expect(thinking()).toMatchObject({ streaming: false, minimalActive: false });
    expect(value?.streaming).toBe(true);
    if (value?.status === "ready") expect(value.messages?.flatMap(message => message.parts || []).find(part => part.type === "text")).toMatchObject({ boundary: true, index: 1 });
    send({ type: "tool_execution_start", toolCallId: "parallel", toolName: "read" });
    expect(thinking()?.minimalActive).toBe(false);
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Next assistant prose." } });
    expect(thinking()?.minimalActive).toBe(false);
    if (value?.status === "ready") expect(value.messages?.at(-1)?.parts?.map(part => part.index)).toEqual([0, 1, 2]);
    send({ type: "message_end", message: { role: "user", content: "Next user message" } });
    expect(thinking()?.minimalActive).toBe(false);
  });
  it("keeps running tools active and errors outside foldable groups", () => {
    let value = applyPreviewEvent(assistantPreview([]), { type: "agent_start" })!;
    value = applyPreviewEvent(value, { type: "tool_execution_start", toolCallId: "t", toolName: "bash" })!;
    if (value.status === "ready") expect(value.messages?.flatMap(message => message.parts || []).find(part => part.type === "tool")).toMatchObject({ status: "running", minimalActive: true });
    value = applyPreviewEvent(value, { type: "tool_execution_end", toolCallId: "t", toolName: "bash", isError: true, result: "failed" })!;
    if (value.status === "ready") expect(value.messages?.flatMap(message => message.parts || []).find(part => part.type === "tool")).toMatchObject({ status: "error" });
    expect(planMinimalActivity([{ kind: "tool", error: true }], true)).toEqual([]);
  });
});
