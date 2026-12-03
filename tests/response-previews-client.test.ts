import { afterEach, expect, it, vi } from "vitest";
import { mapPiEvent } from "../server/session/piEventMap.js";
import { applyPreviewEvent } from "../server/shared/previewFold.js";
import { ResponsePreviews } from "../src/sessions/responsePreviews.js";
import { assistantPreview, type ResponsePreview } from "../server/shared/responsePreview.js";
import type { PreviewSeeds } from "../server/session/responsePreview.js";
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { resolve, promise }; }
const active = (text: string): ResponsePreview => ({ ...assistantPreview([{ role: "assistant", content: text }], false, { streaming: true, retrying: false, settled: false }), active: true });
const seed = (previews: Record<string, ResponsePreview>, cut = 0): PreviewSeeds => ({ previews, watermarks: Object.fromEntries(Object.keys(previews).map(id => [id, cut])), retryIds: [] });
const delta = (seq: number, sessionId: string, text: string, index = 0) => ({ seq, sessionId, type: "agent_event", event: { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: index, delta: text } } });
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
afterEach(() => vi.useRealTimers());

it("waits for current hello and replays only beyond each ID's individual atomic seed cut", async () => {
  const held = gate<PreviewSeeds>(); const load = vi.fn(() => held.promise); const store = new ResponsePreviews(vi.fn(), load);
  store.visible(["a", "b"]); expect(load).not.toHaveBeenCalled(); store.connection(); store.hello(0);
  store.wire(delta(1, "a", "+")); store.wire(delta(2, "b", "+"));
  held.resolve({ previews: { a: active("a"), b: active("b+") }, watermarks: { a: 0, b: 2 }, retryIds: [] }); await flush();
  expect(store.values.get("a")).toMatchObject({ text: "a+" }); expect(store.values.get("b")).toMatchObject({ text: "b+" });
  store.wire(delta(2, "b", "+")); expect(store.values.get("b")).toMatchObject({ text: "b+" }); store.close();
});
it("seeds 32 cards once, new IDs only, and evicts offscreen values without re-reading retained IDs", async () => {
  const load = vi.fn(async (ids: string[]) => seed(Object.fromEntries(ids.map(id => [id, active(id)]))));
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0);
  const ids = Array.from({ length: 32 }, (_, i) => `id${i}`); store.visible(ids); await flush(); expect(load).toHaveBeenCalledOnce();
  store.visible(ids); await flush(); expect(load).toHaveBeenCalledOnce();
  store.visible([...ids.slice(1), "new"]); await flush(); expect(load.mock.calls[1][0]).toEqual(["new"]); expect(store.values.has(ids[0])).toBe(false); expect(store.values.size).toBe(32); store.close();
});
it("retries missing IDs only, preserving successful members and busy-admission values", async () => {
  vi.useFakeTimers(); const load = vi.fn().mockResolvedValueOnce({ ...seed({ a: active("a") }), retryIds: ["b"] }).mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 429 })).mockResolvedValueOnce(seed({ b: active("b") }));
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a", "b"]); await flush();
  await vi.advanceTimersByTimeAsync(2000); expect(load.mock.calls.map(call => call[0])).toEqual([["a", "b"], ["b"], ["b"]]); expect(store.values.get("a")).toMatchObject({ text: "a" }); store.close(); expect(vi.getTimerCount()).toBe(0);
});
it("local epoch/start fence rejects stale/restarted seeds and close ignores late fetches", async () => {
  vi.useFakeTimers(); const old = gate<PreviewSeeds>(); const fresh = gate<PreviewSeeds>();
  const load = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise).mockResolvedValue(seed({ a: active("valid") }, 10));
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]); store.connection(); store.hello(10);
  old.resolve(seed({ a: active("old socket") }, 100)); fresh.resolve(seed({ a: active("wrong epoch cut") }, 1)); await flush();
  expect(store.values.get("a")).toMatchObject({ status: "loading" }); await vi.advanceTimersByTimeAsync(1000); expect(store.values.get("a")).toMatchObject({ text: "valid" });
  store.close(); expect(store.values.size).toBe(0); expect(vi.getTimerCount()).toBe(0);
});
it("anonymous message_end never durably appends; stable commits dedupe without timestamps/text heuristics", async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => seed({ a: active("same") })); const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]); await flush();
  store.wire({ seq: 1, type: "agent_event", sessionId: "a", event: { type: "message_end", message: { role: "assistant", content: "same", timestamp: 1 } } });
  const commit = (seq: number, id: string) => ({ seq, type: "committed_message", sessionId: "a", message: { entryId: id, role: "assistant", text: "same", isError: false, raw: { role: "assistant", content: "same", timestamp: 1 } } });
  store.wire(commit(2, "first")); store.wire(commit(3, "first")); store.wire(commit(4, "second"));
  const value = store.values.get("a"); expect(value?.status === "ready" && value.messages?.map(message => message.id)).toEqual(["first:0", "second:0"]);
  await vi.advanceTimersByTimeAsync(200); expect(load).toHaveBeenCalledOnce(); store.close();
});
it("execution progress survives a deferred canonical assistant commit", async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => seed({ a: { status: "empty" } }));
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]); await flush();
  const raw = { role: "assistant", content: [{ type: "toolCall", id: "call|item", name: "read" }] };
  store.wire({ seq: 1, type: "agent_event", sessionId: "a", event: { type: "message_start", message: { role: "assistant" } } });
  store.wire({ seq: 2, type: "agent_event", sessionId: "a", event: { type: "message_end", message: raw } });
  store.wire({ seq: 3, type: "agent_event", sessionId: "a", event: { type: "tool_execution_start", toolCallId: "call|item", toolName: "read" } });
  store.wire({ seq: 4, type: "committed_message", sessionId: "a", message: { role: "assistant", entryId: "call-entry", isError: false, raw } });
  const value = store.values.get("a");
  expect(value?.status === "ready" && value.messages?.flatMap(message => message.parts || []).find(part => part.type === "tool")).toMatchObject({ status: "running" });
  await vi.advanceTimersByTimeAsync(200); expect(load).toHaveBeenCalledOnce(); store.close();
});
it("custom committed-only renders once; metadata-only coalesces a targeted resnapshot", async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => seed({ a: active("a") })); const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]); await flush();
  store.wire({ seq: 1, type: "committed_message", sessionId: "a", entryId: "report", kind: "custom_message" });
  store.wire({ seq: 2, type: "committed_message", sessionId: "a", message: { entryId: "report", role: "custom", text: "Scout completed", customType: "orchestrator", details: { workers: [{ sessionId: "scout", name: "Scout" }] } } });
  await vi.advanceTimersByTimeAsync(200); expect(load).toHaveBeenCalledOnce(); expect(JSON.stringify(store.values.get("a"))).toContain("Scout completed");
  store.wire({ seq: 3, type: "committed_message", sessionId: "a", entryId: "missing", kind: "custom_message" }); await vi.advanceTimersByTimeAsync(200); expect(load).toHaveBeenCalledTimes(2); store.close();
});
it("context-edit metadata reseeds only the affected visible session", async () => {
  vi.useFakeTimers(); const load = vi.fn().mockResolvedValueOnce(seed({ a: active("old"), b: active("retained") })).mockResolvedValueOnce(seed({ a: active("edited") }, 1));
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a", "b"]); await flush();
  store.wire({ seq: 1, type: "committed_message", sessionId: "a", kind: "context_edit", entryId: "edit" });
  await vi.advanceTimersByTimeAsync(100);
  expect(load.mock.calls[1][0]).toEqual(["a"]); expect(store.values.get("a")).toMatchObject({ text: "edited" });
  expect(store.values.get("b")).toMatchObject({ text: "retained" }); store.close();
});
it("global seq observes unrelated frames, while real gaps and oversized buffers force safe resnapshot", async () => {
  vi.useFakeTimers(); const held = gate<PreviewSeeds>(); const load = vi.fn().mockReturnValueOnce(held.promise).mockResolvedValue(seed({ a: active("recovered") }, 4));
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]);
  store.wire({ seq: 1, type: "agent_event", sessionId: "other", event: {} }); store.wire(delta(2, "a", "ok"));
  store.wire(delta(4, "a", "PRIVATE_OVERSIZE".repeat(60000)));
  held.resolve(seed({ a: active("stale") }, 2)); await flush(); expect(JSON.stringify([...store.values])).not.toContain("PRIVATE_OVERSIZE");
  await vi.advanceTimersByTimeAsync(1000); expect(store.values.get("a")).toMatchObject({ text: "recovered" }); store.close();
});
it("seed media continuation remains redacted; omitted active part is uncertain, never fresh authored text", async () => {
  vi.useFakeTimers(); const media = active("data:text/plain;base64,PRIVATE_PREFIX");
  const load = vi.fn(async () => seed({ a: media })); const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]); await flush();
  store.wire(delta(1, "a", "PRIVATE_SUFFIX")); expect(JSON.stringify(store.values.get("a"))).not.toContain("PRIVATE_SUFFIX");
  store.wire(delta(2, "a", "PRIVATE_OMITTED_PART", 99)); expect(store.values.get("a")?.uncertain).toBe(true); expect(JSON.stringify(store.values.get("a"))).not.toContain("PRIVATE_OMITTED_PART"); store.close();
});
it("a restarted lower-seq socket clears old gap/overflow fences and accepts fresh seeds", async () => {
  const old = gate<PreviewSeeds>(); const fresh = gate<PreviewSeeds>();
  const load = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
  const store = new ResponsePreviews(vi.fn(), load); store.hello(0); store.visible(["a"]);
  store.wire(delta(1000, "a", "old gap")); store.connection(); store.hello(0);
  fresh.resolve(seed({ a: active("new server") }, 0)); await flush();
  old.resolve(seed({ a: active("late old source") }, 1000)); await flush();
  expect(store.values.get("a")).toMatchObject({ text: "new server" }); store.close();
});
it("buffer replay stops at invalidation instead of letting later message_start erase uncertainty", async () => {
  const held = gate<PreviewSeeds>(); const store = new ResponsePreviews(vi.fn(), () => held.promise);
  store.hello(0); store.visible(["a"]);
  store.wire({ seq: 1, type: "state_changed", sessionId: "a" });
  store.wire({ seq: 2, type: "agent_event", sessionId: "a", event: { type: "message_start", message: { role: "assistant" } } });
  held.resolve(seed({ a: active("known prefix") })); await flush();
  expect(store.values.get("a")).toMatchObject({ text: "known prefix", uncertain: true }); store.close();
});
it("hidden/List and stale aborted hydration retain neither values nor timers", async () => {
  vi.useFakeTimers(); const held = gate<PreviewSeeds>(); let signal!: AbortSignal;
  const load = vi.fn((_ids, current: AbortSignal) => { signal = current; return held.promise; }); const changed = vi.fn(); const store = new ResponsePreviews(changed, load);
  store.hello(0); store.visible([]); expect(load).not.toHaveBeenCalled(); store.visible(["a"]); store.visible([]); expect(signal.aborted).toBe(true);
  held.resolve(seed({ a: active("late") })); await flush(); store.wire(delta(1, "a", "hidden")); await vi.advanceTimersByTimeAsync(200); expect(store.values.size).toBe(0); expect(vi.getTimerCount()).toBe(0); store.close();
});

for (const pending of [false, true]) it(`ignores native tool argument streams before buffering (pending=${pending})`, async () => {
  vi.useFakeTimers();
  const held = gate<PreviewSeeds>(); const initial = active("retained");
  const load = vi.fn().mockReturnValueOnce(held.promise).mockResolvedValue(seed({ a: initial }, 100));
  const refresh = vi.fn(); const store = new ResponsePreviews(refresh, load);
  store.hello(0); store.visible(["a"]);
  if (!pending) { held.resolve(seed({ a: initial })); await flush(); }
  const before = store.values.get("a"); const paints = refresh.mock.calls.length;
  for (let seq = 1; seq <= 100; seq++) {
    const toolCall = { type: "toolCall" as const, id: "call", name: "read", arguments: { secret: "PRIVATE_ARGUMENT" } };
    const partial = { role: "assistant" as const, content: [toolCall], api: "openai-completions" as const, provider: "openai", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse" as const, timestamp: 1 };
    const assistantMessageEvent = seq === 1
      ? { type: "toolcall_start" as const, contentIndex: 1, partial }
      : seq === 100 ? { type: "toolcall_end" as const, contentIndex: 1, toolCall, partial }
        : { type: "toolcall_delta" as const, contentIndex: 1, delta: "PRIVATE_ARGUMENT", partial };
    const mapped = mapPiEvent({ type: "message_update", message: partial, assistantMessageEvent });
    expect(mapped.kind).toBe("event");
    if (mapped.kind !== "event") throw new Error("Expected native event mapping");
    expect(applyPreviewEvent(initial, mapped.event)).toBe(initial);
    store.wire({ seq, sessionId: "a", type: "agent_event", event: mapped.event });
  }
  expect(store.values.get("a")).toBe(before); expect(refresh).toHaveBeenCalledTimes(paints);
  if (pending) { held.resolve(seed({ a: initial })); await flush(); }
  await vi.advanceTimersByTimeAsync(2000);
  expect(load).toHaveBeenCalledOnce(); expect(store.values.get("a")).toMatchObject({ text: "retained" });
  expect(JSON.stringify([...store.values])).not.toContain("PRIVATE_ARGUMENT"); store.close();
});
