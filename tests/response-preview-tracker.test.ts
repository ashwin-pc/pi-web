import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { ResponsePreviewTracker, type PreviewTarget } from "../server/session/responsePreview.js";
import { RealtimeHub } from "../server/realtime.js";
import type { PiWebSession } from "../server/types.js";

const id = "11111111-1111-4111-8111-111111111111";
function session(prefix = "prefix ") {
  return { sessionId: id, messages: [{ role: "user", content: "hello" }], agent: { state: { messages: [], streamingMessage: { role: "assistant", content: [{ type: "text", text: prefix }] } } }, sessionManager: { getLeafId: () => "leaf" }, isStreaming: true } as unknown as PiWebSession;
}
function fixture() {
  const value = session(); const sent: any[] = []; let closed = () => {}; let busy = false;
  const target: PreviewTarget = { send: event => { if (busy) return false; sent.push(event); return true; }, onClose: fn => { closed = fn; return () => {}; } };
  const tracker = new ResponsePreviewTracker({ loaded: () => value, locate: async () => { throw new Error("no cold runtime lookup"); } });
  return { tracker, value, sent, target, close: () => closed(), busy: (v: boolean) => { busy = v; } };
}
afterEach(() => vi.useRealTimers());
describe("passive exact socket response preview tracker", () => {
  it("seeds an overview opened mid-stream from canonical SDK prefix; no duplicate assistant", async () => {
    vi.useFakeTimers(); const f = fixture();
    await f.tracker.subscribe("socket", 1, [id], f.target);
    f.tracker.observe(f.value, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "suffix" } });
    await vi.advanceTimersByTimeAsync(100);
    const preview = f.sent.at(-1).preview;
    expect(preview.messages.filter((m: any) => m.role === "assistant")).toHaveLength(1);
    expect(preview.text).toContain("prefix suffix"); f.tracker.dispose();
  });
  it("retains latest under backpressure and delivers final update without another event", async () => {
    vi.useFakeTimers(); const f = fixture(); f.busy(true);
    await f.tracker.subscribe("socket", 1, [id], f.target);
    for (let i = 0; i < 20; i++) f.tracker.observe(f.value, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: String(i) } });
    await vi.advanceTimersByTimeAsync(300); expect(f.sent).toHaveLength(0);
    f.busy(false); await vi.advanceTimersByTimeAsync(100); expect(f.sent).toHaveLength(1);
    expect(f.sent[0].preview.text).toContain("19"); f.tracker.dispose(); expect(vi.getTimerCount()).toBe(0);
  });
  it("retains unsubscribe tombstone against stale POSTs and cleans pending delivery on close", async () => {
    vi.useFakeTimers(); const f = fixture();
    await f.tracker.subscribe("socket", 1, [id], f.target);
    await f.tracker.subscribe("socket", 3, [], f.target);
    expect(await f.tracker.subscribe("socket", 2, [id], f.target)).toEqual({ revision: 3 });
    f.tracker.observe(f.value, { type: "agent_start" }); await vi.advanceTimersByTimeAsync(300); expect(f.sent).toHaveLength(0);
    await f.tracker.subscribe("socket", 4, [id], f.target); f.close(); await vi.advanceTimersByTimeAsync(300); expect(f.sent).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });
  it("validates IDs and never activates a source", async () => {
    const f = fixture();
    await expect(f.tracker.read([id, id])).rejects.toMatchObject({ status: 400 });
    await expect(f.tracker.read(["../../secret"])).rejects.toMatchObject({ status: 400 });
    await expect(f.tracker.read(Array(33).fill(id))).rejects.toMatchObject({ status: 400 });
    f.tracker.dispose();
  });
  it("folds retry events after leaf reset and carries only confirmed append retry context", async () => {
    vi.useFakeTimers(); const f = fixture(); let leaf = "one";
    f.value.sessionManager.getLeafId = () => leaf;
    f.value.sessionManager.getEntry = id => ({ parentId: id === "two" ? "one" : null });
    await f.tracker.subscribe("socket", 1, [id], f.target);
    leaf = "two"; f.value.isRetrying = true;
    f.tracker.observe(f.value, { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: "429 Rate limited" });
    await vi.advanceTimersByTimeAsync(100); expect(f.sent.at(-1).preview.runtimeStatus).toBeTruthy();
    leaf = "unrelated";
    f.tracker.observe(f.value, { type: "queue_update" }); await vi.advanceTimersByTimeAsync(100);
    expect(f.sent.at(-1).preview.runtimeStatus).toBeUndefined(); f.tracker.dispose();
  });
  it("admits before locate, runs at most four physical lookups, and fences disposed cold results", async () => {
    vi.useFakeTimers(); let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let active = 0, maximum = 0, located = 0; let live: PiWebSession | undefined;
    const sent: any[] = []; const target: PreviewTarget = { send: event => { sent.push(event); return true; }, onClose: () => () => {} };
    const tracker = new ResponsePreviewTracker({ loaded: () => live, locate: async () => { located++; maximum = Math.max(maximum, ++active); await gate; active--; return undefined; } });
    const pending = tracker.subscribe("socket", 1, [id], target);
    const reads = Array.from({ length: 35 }, () => tracker.read([id]));
    await Promise.resolve(); await Promise.resolve(); expect(located).toBe(4);
    await expect(tracker.read([id])).rejects.toMatchObject({ status: 429 }); expect(located).toBe(4);
    live = session("new runtime prefix"); tracker.observe(live, { type: "agent_start" });
    tracker.disposeSession(id); live = undefined;
    release(); await Promise.all([pending, ...reads]); await vi.advanceTimersByTimeAsync(300);
    expect(maximum).toBe(4); expect(sent).toEqual([]);
    live = session("reopened current prefix");
    await tracker.subscribe("socket", 2, [id], target); await vi.advanceTimersByTimeAsync(100);
    expect(sent.at(-1).preview.text).toContain("reopened current prefix"); tracker.dispose();
  });
  it("global dispose fences HTTP reads and sibling ownership survives an early error", async () => {
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    let entered = false;
    const tracker = new ResponsePreviewTracker({ loaded: () => undefined, locate: async current => { if (current === "failure") throw new Error("first lookup fails"); entered = true; await held; return undefined; } });
    const single = tracker.read([id]);
    const siblings = tracker.read(["failure", "held"]);
    let finished = false; void siblings.catch(() => { finished = true; });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(entered).toBe(true); expect(finished).toBe(false);
    tracker.dispose(); release();
    expect((await single)[id]).toMatchObject({ status: "unavailable", revision: 0 });
    await expect(siblings).rejects.toThrow("first lookup fails");
    const reopened = await tracker.read([id]); expect(reopened[id].revision).toBeGreaterThan(0); tracker.dispose();
  });
  it("bounds global cold admission and releases cancelled queued reads", async () => {
    const tracker = new ResponsePreviewTracker({ loaded: () => undefined, locate: async () => ({ path: "/nonexistent/preview-test" }) });
    const controller = new AbortController();
    const requests = Array.from({ length: 40 }, () => tracker.read([id], controller.signal));
    const results = await Promise.allSettled(requests);
    expect(results.filter(result => result.status === "rejected" && result.reason.status === 429).length).toBeGreaterThanOrEqual(4);
    const pending = Array.from({ length: 36 }, () => tracker.read([id], controller.signal));
    await Promise.resolve(); await Promise.resolve(); controller.abort(); await Promise.allSettled(pending);
    await expect(tracker.read([id])).resolves.toHaveProperty(id); tracker.dispose();
  });
  it("exact target delivery cannot increment replay seq, broadcast observer, or fan out", async () => {
    vi.useFakeTimers(); const observed = vi.fn(); const hub = new RealtimeHub(0, 2, observed);
    function socket() { return Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: vi.fn() }); }
    const one = socket(); const two = socket();
    hub.attach(one as any, 0); hub.attach(two as any, 0);
    const targetId = hub.bindTarget(one as any, "owner");
    expect(hub.target(targetId, "other-owner")).toBeUndefined();
    const f = fixture(); await f.tracker.subscribe(targetId, 1, [id], hub.target(targetId, "owner")!);
    await vi.advanceTimersByTimeAsync(100); expect(one.send).toHaveBeenCalledOnce(); expect(two.send).not.toHaveBeenCalled(); expect(hub.latestSeq).toBe(0); expect(observed).not.toHaveBeenCalled();
    one.emit("close"); f.tracker.observe(f.value, { type: "agent_start" }); await vi.advanceTimersByTimeAsync(200); expect(one.send).toHaveBeenCalledOnce(); f.tracker.dispose();
  });
});
