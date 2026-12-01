import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { savedResponsePreview, PREVIEW_SCAN_BYTES } from "../server/session/responsePreview.js";
import { assistantPreview, applyPreviewEvent, PREVIEW_TEXT_LIMIT, PREVIEW_PART_LIMIT, PREVIEW_MESSAGE_PART_LIMIT, PREVIEW_PAYLOAD_BYTES } from "../server/shared/responsePreview.js";
import { ResponsePreviews } from "../src/sessions/responsePreviews.js";

const roots: string[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const message = (id: string, parentId: string | null, text: string, role = "assistant") => ({ type: "message", id, parentId, message: { role, content: [{ type: "text", text }] } });
async function saved(entries: unknown[], suffix = "") {
  const root = await mkdtemp(join(tmpdir(), "pi-preview-")); roots.push(root);
  const path = join(root, "session.jsonl");
  await writeFile(path, [{ type: "session", id: "session" }, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n" + suffix);
  return savedResponsePreview(path);
}

describe("bounded branch-correct response projection", () => {
  it("reads a large assistant record straddling the shallow-list tail, including UTF8 chunks", async () => {
    const text = "latest 🌊 ".repeat(9000);
    const preview = await saved([message("root", null, "opening", "user"), message("answer", "root", text)]);
    expect(preview).toMatchObject({ status: "ready", text: text.slice(-PREVIEW_TEXT_LIMIT), truncated: true, messages: [{ role: "user", text: "opening" }, { role: "assistant", truncated: true }] });
  });
  it("resolves the leaf ancestry, not physical latest assistant or trailing metadata", async () => {
    expect(await saved([
      message("root", null, "question", "user"), message("active", "root", "correct branch"),
      message("abandoned", "root", "wrong branch"), { type: "session_info", id: "rename", parentId: "active", name: "Renamed" },
    ])).toMatchObject({ status: "ready", text: "correct branch" });
  });
  it("returns unavailable for an oversized record instead of an older answer", async () => {
    expect(await saved([message("old", null, "old answer"), message("huge", "old", "x".repeat(PREVIEW_SCAN_BYTES + 100))])).toEqual({ status: "unavailable" });
  });
  it("returns the recent active response in a normal session larger than the scan budget", async () => {
    expect(await saved([message("root", null, "old"), message("huge", "root", "x".repeat(PREVIEW_SCAN_BYTES)), message("latest", "huge", "new"),
      message("off-branch", "root", "wrong"), { type: "session_info", id: "rename", parentId: "latest", name: "Renamed" },
    ])).toMatchObject({ status: "ready", text: "new" });
  });
  it("previews ordinary long histories with tool results and trailing metadata", async () => {
    const entries: unknown[] = [message("root", null, "opening", "user")];
    let parentId = "root";
    for (let i = 0; i < 400; i++) {
      const id = `turn-${i}`;
      entries.push(message(id, parentId, `turn ${i}: ${"context ".repeat(250)}`, i % 2 ? "assistant" : "user"));
      parentId = id;
    }
    entries.push(message("answer", parentId, "nearest active answer"),
      message("tool-result", "answer", "tool output is not preview text", "toolResult"),
      { type: "custom", id: "state", parentId: "tool-result", customType: "test", data: {} });
    expect(Buffer.byteLength(entries.map((entry) => JSON.stringify(entry)).join("\n"))).toBeGreaterThan(PREVIEW_SCAN_BYTES);
    expect(await saved(entries)).toMatchObject({ status: "ready", text: "tool output is not preview text", messages: [{ role: "user" }, { role: "assistant" }, { role: "assistant", text: "nearest active answer" }, { role: "toolResult" }] });
  });
  it("requires the chain before a response, not ancestry older than the response", async () => {
    expect(await saved([message("missing", "absent", "question", "user")])).toEqual({ status: "unavailable" });
    expect(await saved([message("old", null, "old"), message("huge", "old", "x".repeat(PREVIEW_SCAN_BYTES), "user"), message("latest", "huge", "question", "user")])).toMatchObject({ status: "ready", messages: [{ role: "user", text: "question" }] });
    expect(await saved([message("recent", "missing-in-complete-file", "answer")])).toEqual({ status: "unavailable" });
  });
  it("distinguishes missing ancestry, corrupt records, partial writes, cycles and genuinely empty", async () => {
    expect(await saved([message("missing", "absent", "question", "user")])).toEqual({ status: "unavailable" });
    expect(await saved([message("cycle", "cycle", "wrong")])).toEqual({ status: "unavailable" });
    expect(await saved([message("ok", null, "old")], '{"type":')).toEqual({ status: "unavailable" });
    expect(await saved([message("user", null, "opening", "user")])).toMatchObject({ status: "ready", messages: [{ role: "user", text: "opening" }] });
    expect(await saved([])).toEqual({ status: "empty" });
  });
  it("includes visible thinking but omits signatures and images, and bounds live snapshots", () => {
    const visible = assistantPreview([{ role: "assistant", content: [{ type: "thinking", thinking: "visible thought", signature: "secret signature" }, { type: "image", data: "secret pixels" }, { type: "text", text: "safe" }] }]);
    expect(visible).toMatchObject({ text: "visible thought\nsafe", messages: [{ parts: [{ type: "thinking", text: "visible thought" }, { type: "text", text: "safe" }] }] });
    expect(JSON.stringify(visible)).not.toContain("secret");
    expect(applyPreviewEvent({ status: "ready", text: "prefix", truncated: false }, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "x".repeat(2000) } })).toMatchObject({ status: "ready", truncated: true });
  });
  it("keeps the last four role-labelled multiline messages and only the latest portion of oversized text", () => {
    const preview = assistantPreview([
      { role: "user", content: "too old" },
      { role: "assistant", content: "first line\nsecond line" },
      { role: "user", content: "please inspect" },
      { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { secret: "never copy" } }] },
      { role: "toolResult", toolName: "read", content: "x".repeat(2000) + "\nnewest output" },
    ]);
    expect(preview).toMatchObject({ status: "ready", messages: [
      { role: "assistant", text: "first line\nsecond line" }, { role: "user", text: "please inspect" },
      { role: "assistant", text: "read · unknown" }, { role: "toolResult", truncated: true },
    ] });
    expect(JSON.stringify(preview)).not.toContain("never copy");
    if (preview.status === "ready") { expect(preview.messages!.at(-1)!.text).toHaveLength(1024); expect(preview.messages!.at(-1)!.text).toMatch(/newest output$/); }
  });
  it("shows the user before an assistant response and preserves distinct assistant messages around tools", () => {
    let preview = assistantPreview([{ role: "user", content: "start\nnow" }]);
    expect(preview).toMatchObject({ status: "ready", messages: [{ role: "user", text: "start\nnow" }] });
    const event = (value: Parameters<typeof applyPreviewEvent>[1]) => { preview = applyPreviewEvent(preview, value)!; };
    event({ type: "message_start", message: { role: "assistant", content: [] } });
    event({ type: "message_update", assistantMessageEvent: { partial: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: {} }] } } });
    event({ type: "message_end", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: {} }] } });
    event({ type: "message_end", message: { role: "toolResult", toolName: "read", content: "file body" } });
    event({ type: "message_start", message: { role: "assistant", content: [] } });
    event({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "done\ncomplete" } });
    event({ type: "message_end", message: { role: "assistant", content: "done\ncomplete" } });
    expect(preview).toMatchObject({ status: "ready", messages: [{ role: "user" }, { role: "assistant", text: "read · unknown" }, { role: "toolResult", text: "file body" }, { role: "assistant", text: "done\ncomplete" }] });
  });

});

describe("structured presentation boundaries", () => {
  it("hidden custom start/end records do not change the active assistant lifecycle", () => {
    let value = applyPreviewEvent(undefined, { type: "message_start", message: { role: "assistant", content: [] } })!;
    value = applyPreviewEvent(value, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hello " } })!;
    for (const type of ["message_start", "message_end"]) for (const role of ["custom"]) {
      const invisible = applyPreviewEvent(value, { type, message: { role, display: false, content: "hidden" } });
      expect(invisible).toBeUndefined(); // observer keeps its exact current projection
      value = invisible ?? value;
    }
    value = applyPreviewEvent(value, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "world" } })!;
    expect(value).toMatchObject({ active: true, messages: [{ role: "assistant", text: "Hello world" }] });
  });
  it("scrubs live media data URLs including arbitrarily split chunks and resumes ordinary text", () => {
    for (const chunks of [
      ["![x](data:image/png;base64,aGVsbG8=) after"],
      ["![x](da", "ta:image/", "png;base64,", "aGV", "sbG8=", ") after"],
      ["![x](data:", "image/png;base64,", "x".repeat(10000), ") after"],
    ]) {
      let value: ReturnType<typeof applyPreviewEvent>;
      for (const delta of chunks) {
        value = applyPreviewEvent(value, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
        const serialized = JSON.stringify(value);
        expect(serialized).not.toContain("aGV"); expect(serialized).not.toContain("sbG8"); expect(serialized).not.toContain("data:image");
        expect(new TextEncoder().encode(serialized).length).toBeLessThan(PREVIEW_PAYLOAD_BYTES);
      }
      expect(value).toMatchObject({ status: "ready", text: "![x]([embedded media omitted]) after" });
    }
    let partial = applyPreviewEvent(undefined, { type: "message_update", assistantMessageEvent: { partial: { role: "assistant", content: "![x](data:image/png;base64,aaa" } } })!;
    partial = applyPreviewEvent(partial, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "SECRET) done" } })!;
    expect(JSON.stringify(partial)).not.toContain("SECRET"); expect(partial).toMatchObject({ text: "![x]([embedded media omitted]) done" });
  });
  it("preserves ordered text/thinking/tool parts and stable bounded identities, never raw args, signatures or hidden customs", () => {
    const preview = assistantPreview([
      { role: "custom", display: false, content: "HIDDEN" },
      { role: "assistant", entryId: "assistant-entry", content: [
        { type: "text", text: "before" }, { type: "thinking", thinking: "visible thought", signature: "SIGNATURE" },
        { type: "toolCall", id: "call-1", name: "read", arguments: { secret: "RAW_ARGS" } }, { type: "text", text: "after" },
      ] },
      { role: "toolResult", toolCallId: "call-1", toolName: "read", isError: true, content: [{ type: "text", text: "permission denied" }, { type: "image", data: "BASE64" }], details: { private: "RAW_DETAILS" } },
    ]);
    expect(preview).toMatchObject({ status: "ready", messages: [
      { id: "assistant-entry", parts: [{ type: "text", text: "before", index: 0 }, { type: "thinking", text: "visible thought", index: 1 }, { type: "tool", id: "call-1", status: "error", index: 2 }, { type: "text", text: "after", index: 3 }] },
      { role: "toolResult", parts: [{ type: "tool", id: "call-1", status: "error", text: "permission denied" }] },
    ] });
    for (const secret of ["HIDDEN", "SIGNATURE", "RAW_ARGS", "BASE64", "RAW_DETAILS"]) expect(JSON.stringify(preview)).not.toContain(secret);
    expect(assistantPreview([{ role: "assistant", content: [{ type: "toolCall", id: "missing-result", name: "read" }] }])).toMatchObject({ messages: [{ parts: [{ type: "tool", status: "unknown" }] }] });
  });
  it("redacts embedded media and attachment manifests before selecting a text tail", () => {
    const preview = assistantPreview([{ role: "user", content: `Read this

~~~json pi-web-attachments-v2
{"attachments":[{"data":"MANIFEST"}]}
~~~` }, { role: "assistant", content: '![embedded](data:image/png;base64,aGVsbG8=)' }]);
    expect(JSON.stringify(preview)).not.toContain("MANIFEST"); expect(JSON.stringify(preview)).not.toContain("aGVsbG8");
    expect(JSON.stringify(preview)).toContain("Attachments omitted");
  });
  it("bounds messages, total parts, per-message text, metadata and serialized payload even for UTF8", () => {
    const preview = assistantPreview(Array.from({ length: 20 }, (_, i) => ({ role: "assistant", entryId: "i".repeat(10000), content: Array.from({ length: 100 }, (_, index) => index % 2 ? { type: "text", text: "🌊".repeat(1500) } : { type: "toolCall", id: "id".repeat(400), name: "name".repeat(10000), arguments: { huge: "x".repeat(10000) } }) })));
    expect(new TextEncoder().encode(JSON.stringify(preview)).length).toBeLessThanOrEqual(PREVIEW_PAYLOAD_BYTES);
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") return;
    expect(preview.messages!.length).toBeLessThanOrEqual(4);
    expect(preview.messages!.flatMap(message => message.parts || []).length).toBeLessThanOrEqual(PREVIEW_PART_LIMIT);
    for (const message of preview.messages!) {
      expect(message.parts!.length).toBeLessThanOrEqual(PREVIEW_MESSAGE_PART_LIMIT);
      expect(message.parts!.reduce((sum, part) => sum + part.text.length, 0)).toBeLessThanOrEqual(PREVIEW_TEXT_LIMIT);
      expect(message.id).toBeUndefined();
      for (const part of message.parts!) if (part.type === "tool") { expect(part.name.length).toBeLessThanOrEqual(64); expect(part.id?.length).toBeLessThanOrEqual(1024); }
      expect(message.truncated).toBe(true);
    }
  });
  it("shows partial thinking and tool progress without needing any assistant prose", () => {
    let preview = assistantPreview([{ role: "user", content: "inspect now" }]);
    for (const event of [
      { type: "message_start", message: { role: "assistant", content: [] } },
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Inspecting request\nChecking paths" } },
      { type: "tool_execution_start", toolCallId: "live-call", toolName: "read" },
      { type: "tool_execution_update", toolCallId: "live-call", toolName: "read", partialResult: { content: [{ type: "text", text: "still reading" }] } },
    ]) preview = applyPreviewEvent(preview, event)!;
    expect(JSON.stringify(preview)).toContain("Inspecting request");
    expect(preview).toMatchObject({ messages: [{ role: "user" }, { role: "assistant", parts: [{ type: "thinking", text: "Inspecting request\nChecking paths" }, { type: "tool", status: "running", text: "still reading" }] }] });
    preview = applyPreviewEvent(preview, { type: "tool_execution_end", toolCallId: "live-call", toolName: "read", isError: true, result: { content: [{ type: "text", text: "failed safely" }] } })!;
    expect(preview).toMatchObject({ messages: [{ role: "user" }, { role: "assistant", parts: [{ type: "thinking" }, { type: "tool", status: "error", text: "failed safely" }] }] });
  });
});

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { resolve, promise }; }
const ready = (text: string) => ({ status: "ready" as const, text, truncated: false });
describe("open-drawer preview lifecycle", () => {
  it("never lets delayed hydration replace a newer authoritative stream snapshot", async () => {
    const request = deferred<Record<string, ReturnType<typeof ready>>>();
    const changed = vi.fn();
    const store = new ResponsePreviews(changed, () => request.promise);
    store.open(["a"]);
    store.snapshot("a", ready("complete streamed prefix"));
    request.resolve({ a: ready("stale disk") });
    await Promise.resolve(); await Promise.resolve();
    expect(store.values.get("a")).toEqual(ready("complete streamed prefix"));
    store.close();
  });
  it("newer HTTP publication beats an intervening older wire in the same server generation", async () => {
    const request = deferred<Record<string, ReturnType<typeof ready> & { generation: string; revision: number }>>();
    const store = new ResponsePreviews(vi.fn(), () => request.promise);
    store.open(["a"]); store.snapshot("a", { ...ready("old wire"), generation: "s", revision: 9 });
    request.resolve({ a: { ...ready("new hydration"), generation: "s", revision: 10 } });
    await Promise.resolve(); await Promise.resolve();
    expect(store.values.get("a")).toMatchObject({ text: "new hydration", revision: 10 }); store.close();
  });
  it("accepts restart hydration after old-generation wire and rejects retired-generation delivery", async () => {
    const request = deferred<Record<string, ReturnType<typeof ready> & { generation: string; revision: number }>>();
    const load = vi.fn().mockResolvedValueOnce({ a: { ...ready("before restart"), generation: "s1", revision: 8 } }).mockReturnValueOnce(request.promise);
    const store = new ResponsePreviews(vi.fn(), load); store.open(["a"]); await Promise.resolve(); await Promise.resolve();
    const hydration = store.hydrate(); store.snapshot("a", { ...ready("old wire"), generation: "s1", revision: 9 });
    request.resolve({ a: { ...ready("new server"), generation: "s2", revision: 1 } }); await hydration;
    expect(store.values.get("a")).toMatchObject({ text: "new server", generation: "s2" });
    store.snapshot("a", { ...ready("delayed old server"), generation: "s1", revision: 100 });
    expect(store.values.get("a")).toMatchObject({ text: "new server", generation: "s2" }); store.close();
  });
  it("old-generation HTTP cannot replace a new-generation wire delivered during the request", async () => {
    const request = deferred<Record<string, ReturnType<typeof ready> & { generation: string; revision: number }>>();
    const load = vi.fn().mockResolvedValueOnce({ a: { ...ready("old"), generation: "s1", revision: 8 } }).mockReturnValueOnce(request.promise);
    const store = new ResponsePreviews(vi.fn(), load); store.open(["a"]); await Promise.resolve(); await Promise.resolve();
    const hydration = store.hydrate(); store.snapshot("a", { ...ready("new wire"), generation: "s2", revision: 1 });
    request.resolve({ a: { ...ready("old HTTP"), generation: "s1", revision: 100 } }); await hydration;
    expect(store.values.get("a")).toMatchObject({ text: "new wire", generation: "s2" }); store.close();
  });
  it("guards reconnect generations and close/reopen, even if fetch ignores abort", async () => {
    const first = deferred<Record<string, ReturnType<typeof ready>>>();
    const second = deferred<Record<string, ReturnType<typeof ready>>>();
    const third = deferred<Record<string, ReturnType<typeof ready>>>();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    const store = new ResponsePreviews(vi.fn(), load);
    store.open(["a"]); const reconcile = store.hydrate();
    second.resolve({ a: ready("reconnect") }); await reconcile;
    first.resolve({ a: ready("stale initial") }); await Promise.resolve();
    expect(store.values.get("a")).toEqual(ready("reconnect"));
    store.close(); store.open(["b"]);
    third.resolve({ b: ready("reopened") }); await Promise.resolve(); await Promise.resolve();
    expect([...store.values.keys()]).toEqual(["b"]);
    expect(store.values.get("b")).toEqual(ready("reopened")); store.close();
  });
  it("rejects delayed older wire snapshots after newer hydration and accepts a new server generation", async () => {
    const store = new ResponsePreviews(vi.fn(), async () => ({ a: { ...ready("new hydration"), generation: "server-one", revision: 10 } }));
    store.open(["a"]); await Promise.resolve(); await Promise.resolve();
    store.snapshot("a", { ...ready("delayed old wire"), generation: "server-one", revision: 9 });
    expect(store.values.get("a")).toMatchObject({ text: "new hydration", revision: 10 });
    store.snapshot("a", { ...ready("restarted server"), generation: "server-two", revision: 1 });
    expect(store.values.get("a")).toMatchObject({ text: "restarted server", revision: 1 }); store.close();
  });
  it("coalesces token bursts, ignores out-of-view IDs, clears pending work on close", async () => {
    vi.useFakeTimers(); const changed = vi.fn();
    const store = new ResponsePreviews(changed, async () => ({})); store.open(["a"]);
    for (let i = 0; i < 100; i++) store.snapshot("a", ready(String(i)));
    store.snapshot("invisible", ready("not retained"));
    expect(store.values.size).toBe(1); expect(changed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100); expect(changed).toHaveBeenCalledTimes(1);
    store.snapshot("a", ready("last")); store.close(); vi.advanceTimersByTime(100);
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it("caps retained visible membership to one bounded batch", async () => {
    const load = vi.fn(async () => ({})); const store = new ResponsePreviews(vi.fn(), load);
    store.open(Array.from({ length: 70 }, (_, i) => `session-${i}`));
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(load.mock.calls.map((call: unknown[]) => (call[0] as string[]).length)).toEqual([32]); expect(store.values.size).toBe(32); store.close();
  });
  it("loads scrolled-in cards only, stops observing hidden cards, and retains no state after close", async () => {
    const load = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, ready(id)])));
    const store = new ResponsePreviews(vi.fn(), load);
    store.open([]); expect(load).not.toHaveBeenCalled();
    store.visible(["a", "b"]); await Promise.resolve(); await Promise.resolve();
    expect(load.mock.calls[0][0]).toEqual(["a", "b"]);
    store.visible(["c"]); await Promise.resolve(); await Promise.resolve();
    expect(load.mock.calls[1][0]).toEqual(["c"]);
    store.snapshot("a", ready("offscreen change")); expect(store.values.has("a")).toBe(false);
    store.visible([]); await store.hydrate(); expect(load).toHaveBeenCalledTimes(2);
    store.close(); expect(store.values.size).toBe(0);
  });
  it("aborts pending viewport work on hide and close even if transport resolves later", async () => {
    const signals: AbortSignal[] = []; const pending = deferred<Record<string, ReturnType<typeof ready>>>();
    const store = new ResponsePreviews(vi.fn(), (_ids, signal) => { signals.push(signal); return pending.promise; });
    store.open([]); store.visible(["a"]); expect(signals[0].aborted).toBe(false);
    store.visible([]); expect(signals[0].aborted).toBe(true);
    store.visible(["b"]); store.close(); expect(signals[1].aborted).toBe(true);
    pending.resolve({ a: ready("too late"), b: ready("also too late") }); await Promise.resolve(); await Promise.resolve();
    expect(store.values.size).toBe(0);
  });
  it("retries busy admission without poisoning visible previews and cancels retry on close", async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 429 })).mockResolvedValue({ a: ready("recovered") });
    const store = new ResponsePreviews(vi.fn(), load); store.open(["a"]);
    await Promise.resolve(); await Promise.resolve(); expect(store.values.get("a")).toMatchObject({ status: "loading" });
    await vi.advanceTimersByTimeAsync(1000); expect(store.values.get("a")).toMatchObject({ status: "ready", text: "recovered" });
    store.close(); expect(vi.getTimerCount()).toBe(0);
  });
  it("distinguishes initial loading, network error, empty and unavailable", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ a: { status: "empty" }, b: { status: "unavailable" } });
    const store = new ResponsePreviews(vi.fn(), load);
    store.open(["a", "b"]); expect(store.values.get("a")).toEqual({ status: "loading" });
    await Promise.resolve(); await Promise.resolve(); expect(store.values.get("a")).toEqual({ status: "error" });
    await store.hydrate(); expect(store.values.get("a")).toEqual({ status: "empty" }); expect(store.values.get("b")).toEqual({ status: "unavailable" });
    store.close();
  });

});
