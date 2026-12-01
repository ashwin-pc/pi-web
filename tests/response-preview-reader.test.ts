import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ResponsePreviewReader, type PreviewSequence } from "../server/session/responsePreview.js";
import { RealtimeHub } from "../server/realtime.js";
import type { PiWebSession } from "../server/types.js";
import { ResponsePreviews } from "../src/sessions/responsePreviews.js";
import { applyPreviewEvent } from "../server/shared/responsePreview.js";

function loaded(prefix = "prefix ") {
  const messages = [{ role: "user", content: "hello" }];
  return { sessionId: "a", messages, agent: { state: { messages, streamingMessage: { role: "assistant", content: [{ type: "text", text: prefix }] } } }, sessionManager: { getBranch: () => messages.map((message, index) => ({ type: "message", id: `entry${index}`, parentId: null, message })) }, isStreaming: true } as unknown as PiWebSession;
}
function seq(hub = new RealtimeHub(0, 2, () => {})): PreviewSequence { return { latest: () => hub.latestSeq, interval: (id, start) => hub.sessionUnchangedSince(id, start) }; }
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { release, promise }; }
afterEach(() => vi.useRealTimers());

it("captures each loaded session at its own synchronous cut, not batch completion", async () => {
  const hub = new RealtimeHub(0, 2, () => {}); const held = gate(); const value = loaded();
  const reader = new ResponsePreviewReader({ loaded: id => id === "a" ? value : undefined, locate: async () => { await held.promise; return undefined; } });
  const pending = reader.read(["a", "b"], seq(hub));
  await Promise.resolve(); await Promise.resolve();
  hub.broadcast({ type: "agent_event", sessionId: "a", event: { type: "message_update" } }); held.release();
  const result = await pending;
  expect(result.watermarks).toEqual({ a: 0, b: 1 }); expect(result.previews.a).toMatchObject({ text: "prefix ", active: true });
  expect(JSON.stringify(result)).not.toMatch(/generation|revision/); reader.dispose();
});
it("cold changes retry only that source and upgrade to loaded state after I/O", async () => {
  const hub = new RealtimeHub(0, 2, () => {}); const held = gate(); let value: PiWebSession | undefined;
  const reader = new ResponsePreviewReader({ loaded: () => value, locate: async () => { await held.promise; return undefined; } });
  const pending = reader.read(["a"], seq(hub)); await Promise.resolve();
  value = loaded("authoritative prefix"); hub.broadcast({ type: "agent_event", sessionId: "a" }); held.release();
  expect(await pending).toMatchObject({ previews: { a: { text: "authoritative prefix" } }, watermarks: { a: 1 }, retryIds: [] });
  const locate = vi.fn(async () => { hub.broadcast({ type: "committed_message", sessionId: "cold", entryId: "entry" }); return undefined; });
  const cold = new ResponsePreviewReader({ loaded: () => undefined, locate });
  expect(await cold.read(["cold"], seq(hub))).toMatchObject({ retryIds: ["cold"], previews: {} }); expect(locate).toHaveBeenCalledTimes(2);
});
it("ring proof rejects future/evicted intervals and metadata-only/global resets", () => {
  const hub = new RealtimeHub(0, 2, () => {}, 2);
  expect(hub.sessionUnchangedSince("a", 1)).toBe("gap");
  hub.broadcast({ type: "agent_event", sessionId: "b" }); expect(hub.sessionUnchangedSince("a", 0)).toBe("clean");
  hub.broadcast({ type: "committed_message", sessionId: "a", entryId: "entry", kind: "custom_message" }); expect(hub.sessionUnchangedSince("a", 0)).toBe("changed");
  hub.broadcast({ type: "state_changed" }); expect(hub.sessionUnchangedSince("a", 0)).toBe("gap"); expect(hub.sessionUnchangedSince("a", 2)).toBe("changed");
});
it("seeds canonical logical ordinals without collapsing multi-message compaction entries", async () => {
  const value = loaded(); value.messages = [{ role: "system", content: "one" }, { role: "user", content: "two" }]; value.agent.state.streamingMessage = undefined;
  (value.sessionManager as any).buildSessionProjection = () => ({ entries: [{ sourceEntry: { id: "compaction", parentId: null }, messages: value.messages }] });
  const reader = new ResponsePreviewReader({ loaded: () => value, locate: async () => undefined });
  const result = await reader.read(["a"], seq());
  expect(result.previews.a.status === "ready" && result.previews.a.messages?.map(message => message.id)).toEqual(["compaction:0", "compaction:1"]);
  value.sessionManager.getBranch = () => []; delete (value.sessionManager as any).buildSessionProjection;
  expect((await reader.read(["a"], seq())).retryIds).toEqual(["a"]);
});
it("admits 32 cold IDs once before locate, at most four physical jobs; rejects excess and cancels queued work", async () => {
  const held = gate(); let count = 0, active = 0, max = 0;
  const locate = vi.fn(async () => { count++; max = Math.max(max, ++active); await held.promise; active--; return undefined; });
  const reader = new ResponsePreviewReader({ loaded: () => undefined, locate }); const controller = new AbortController();
  const pending = reader.read(Array.from({ length: 32 }, (_, i) => `id${i}`), seq(), controller.signal);
  await Promise.resolve(); await Promise.resolve(); expect(count).toBe(4);
  await expect(reader.read(Array.from({ length: 5 }, (_, i) => `extra${i}`), seq())).rejects.toMatchObject({ status: 429 }); expect(count).toBe(4);
  controller.abort(); held.release(); await expect(pending).rejects.toBeTruthy(); expect(max).toBe(4);
  const result = await reader.read(Array.from({ length: 32 }, (_, i) => `new${i}`), seq()); expect(Object.keys(result.previews)).toHaveLength(32);
});
it("32 real cold files are each located/scanned once without a duplicate seed path", async () => {
  const root = await mkdtemp(join(tmpdir(), "preview-cold-batch-")); const ids = Array.from({ length: 32 }, (_, i) => `cold${i}`);
  try {
    await Promise.all(ids.map(id => writeFile(join(root, id), JSON.stringify({ type: "message", id: `entry-${id}`, parentId: null, message: { role: "assistant", content: `cold content ${id}` } }) + "\n")));
    const locate = vi.fn(async (id: string) => ({ path: join(root, id) }));
    const reader = new ResponsePreviewReader({ loaded: () => undefined, locate });
    const result = await reader.read(ids, seq());
    expect(result.retryIds).toEqual([]); expect(locate).toHaveBeenCalledTimes(32);
    expect(Object.values(result.previews).every(preview => preview.status === "ready")).toBe(true);
    expect(locate.mock.calls.map(call => call[0]).sort()).toEqual(ids.slice().sort()); reader.dispose();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it("global/session disposal fences held reads; sibling failure drains physical ownership", async () => {
  const held = gate(); const reader = new ResponsePreviewReader({ loaded: () => undefined, locate: async id => { if (id === "bad") throw new Error("failure"); await held.promise; return undefined; } });
  const single = reader.read(["a"], seq()); const siblings = reader.read(["bad", "held"], seq()); let finished = false;
  void siblings.catch(() => { finished = true; }); await Promise.resolve(); await Promise.resolve(); expect(finished).toBe(false);
  reader.disposeSession("a"); reader.dispose(); held.release();
  expect(await single).toMatchObject({ retryIds: ["a"], previews: {} }); await expect(siblings).rejects.toThrow("failure");
  expect((await reader.read(["a"], seq())).watermarks.a).toBe(0);
});
it("seed diagnostic continuation is suppressed until an authoritative/new-source boundary", async () => {
  const value = loaded();
  value.agent.state.streamingMessage = { role: "assistant", content: [{ type: "text", text: "visible prefix" }], errorMessage: '{"signature":"PRIVATE_DIAGNOSTIC"}' };
  const reader = new ResponsePreviewReader({ loaded: () => value, locate: async () => undefined });
  const result = (await reader.read(["a"], seq())).previews.a;
  expect(result.suppressDeltas).toBe(true);
  const next = applyPreviewEvent(result, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "PRIVATE_CONTINUATION" } });
  expect(JSON.stringify(next)).not.toMatch(/PRIVATE_DIAGNOSTIC|PRIVATE_CONTINUATION/);
});
it("queued commits and terminal-retry source IDs remain covered even with zero rendered messages", async () => {
  const hub = new RealtimeHub(0, 2, () => {}); const value = loaded(); value.isStreaming = false; value.agent.state.streamingMessage = undefined;
  const failure = { role: "assistant", content: [], errorMessage: "503 Service unavailable", stopReason: "error", timestamp: 1 };
  value.messages = [{ role: "user", content: "try" }, ...Array.from({ length: 70 }, () => ({ ...failure }))];
  value.sessionManager.getBranch = () => value.messages.map((message, index) => ({ type: "message", id: `entry${index}`, parentId: null, message }));
  const reader = new ResponsePreviewReader({ loaded: () => value, locate: async () => undefined });
  queueMicrotask(() => hub.broadcast({ type: "committed_message", sessionId: "a", message: { entryId: "entry70", role: "assistant", isError: true, raw: failure } }));
  const result = await reader.read(["a"], seq(hub));
  expect(result.watermarks.a).toBe(1);
  expect(result.previews.a.runtimeStatus?.subtitle).toContain("70 attempts");
  expect(result.previews.a.status === "ready" && result.previews.a.messages).toEqual([]);
  expect(result.previews.a.completedKeys).toHaveLength(70);
  const store = new ResponsePreviews(vi.fn(), async () => result); store.hello(1); store.visible(["a"]);
  await Promise.resolve(); await Promise.resolve();
  store.wire({ seq: 2, type: "committed_message", sessionId: "a", message: { entryId: "entry70", role: "assistant", isError: true, raw: failure } });
  expect(store.values.get("a")?.status === "ready" && store.values.get("a")!.status === "ready" && (store.values.get("a") as any).messages).toEqual([]);
  expect(Buffer.byteLength(JSON.stringify(result.previews.a))).toBeLessThanOrEqual(32768); store.close();
});
it("uses the existing canonical work/settlement context instead of treating SDK-idle work as settled", async () => {
  const value = loaded(); value.isStreaming = false; value.agent.state.streamingMessage = undefined;
  value.messages = [{ role: "assistant", content: [{ type: "toolCall", id: "call", name: "read" }] }, { role: "toolResult", toolCallId: "call", toolName: "read", content: "result" }];
  value.sessionManager.getBranch = () => value.messages.map((message, index) => ({ type: "message", id: `entry${index}`, parentId: null, message }));
  const reader = new ResponsePreviewReader({ loaded: () => value, locate: async () => undefined });
  const running = { ...seq(), context: () => ({ streaming: false, retrying: false, settled: false }) };
  expect((await reader.read(["a"], running)).previews.a.runtimeStatus).toBeUndefined();
  expect((await reader.read(["a"], seq())).previews.a.runtimeStatus?.title).toBe("response incomplete");
});
it("rejects malformed/duplicate/oversized IDs before source work", async () => {
  const locate = vi.fn(async () => undefined); const reader = new ResponsePreviewReader({ loaded: () => undefined, locate });
  for (const ids of [[], ["../bad"], ["a", "a"], Array(33).fill("a")]) await expect(reader.read(ids, seq())).rejects.toMatchObject({ status: 400 });
  expect(locate).not.toHaveBeenCalled();
});
