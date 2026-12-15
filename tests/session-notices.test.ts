import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalSessionService, type LocalSessionServiceDependencies } from "../server/session/service.js";
import type { PiWebSession } from "../server/types.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** A real session service around a small stand-in session whose extension UI we can speak through. */
async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-notices-"));
  await writeFile(join(cwd, "parent.jsonl"), `${JSON.stringify({ type: "session", id: "parent", version: 3 })}\n`);
  const model = { provider: "test", id: "model" };
  const branch: Array<Record<string, unknown>> = [];
  let ui: any;
  const say = (role: string, text: string) => {
    const id = `e${branch.length + 1}`;
    branch.push({ id, parentId: branch.at(-1)?.id ?? null, type: "message", timestamp: "2026-01-01T00:00:00Z", message: { role, content: [{ type: "text", text }] } });
    raw.messages = branch.map((entry) => entry.message) as never;
    return id;
  };
  const makeRaw = () => ({
    sessionId: "parent", sessionFile: join(cwd, "parent.jsonl"), isStreaming: false,
    model, thinkingLevel: "off", systemPrompt: "", messages: branch.map((entry) => entry.message), agent: { state: { messages: [] } },
    sessionManager: { getCwd: () => cwd, buildSessionContext: () => ({ messages: raw.messages }), getBranch: () => branch, getSessionName: () => "Parent" },
    modelRuntime: { getAvailableSnapshot: () => [model], getModel: () => model },
    extensionRunner: { getRegisteredCommands: () => [{ invocationName: "mcp" }] },
    getAvailableThinkingLevels: () => ["off"], getSessionStats: () => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 }),
    setModel: vi.fn(async () => {}), setThinkingLevel: () => {}, setSessionName: vi.fn(),
    bindExtensions: async ({ uiContext }: { uiContext: unknown }) => { ui = uiContext; },
    prompt: vi.fn(async (_text: string, options?: { preflightResult?: (disposition: string) => void }) => { options?.preflightResult?.("handled"); }),
    abort: vi.fn(async () => {}), subscribe: () => () => {},
  }) as unknown as PiWebSession & { messages: unknown[] };
  // The service loads the session again after it was unloaded, as a fresh object.
  let raw = makeRaw();
  const service = new LocalSessionService({
    modelRuntime: {} as LocalSessionServiceDependencies["modelRuntime"],
    sessionFactory: { create: async () => ({ session: raw = makeRaw() }), list: async () => [] },
    additionalExtensionPaths: () => [],
    sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
    globalCwd: () => cwd, clientCount: () => 1,
  });
  const wire: any[] = [];
  service.subscribe((event) => { if (event.type === "wire") wire.push(event.value); });
  await service.initialize();
  cleanups.push(async () => { await service.disposeAll(); await rm(cwd, { recursive: true, force: true }); });
  return { service, raw: () => raw, say, wire, ui: () => ui as { notify(message: string, type?: string): void } };
}

const prompt = { mode: "steer", attachments: [] };

describe("notices an extension leaves with a session", () => {
  it("keeps what an extension says, anchored to the last transcript entry of the moment, and tells every browser", async () => {
    const { service, say, ui, wire } = await fixture();
    ui().notify("before anything was said", "warning");
    const first = say("user", "hello");
    const last = say("assistant", "hi");
    ui().notify("text: connected, 2 tools (direct)");

    const notices = await service.notices("parent");
    expect(notices).toMatchObject([
      { order: 1, kind: "notice", level: "warning", text: "before anything was said" },
      { order: 2, kind: "notice", level: "info", text: "text: connected, 2 tools (direct)", afterEntryId: last },
    ]);
    expect(notices[0]).not.toHaveProperty("afterEntryId");
    expect(last).not.toBe(first);

    const sent = wire.filter((event) => event.type === "session_notice");
    expect(sent.map((event) => event.notice.id)).toEqual(notices.map((notice) => notice.id));
    expect(sent[1]).toMatchObject({ sessionId: "parent", notice: { afterEntryId: last } });
    // Browsers loaded before notices existed still get the old event; it names the notice so newer ones skip it.
    const legacy = wire.filter((event) => event.type === "interaction_effect" && event.kind === "notify");
    expect(legacy.map((event) => event.payload)).toEqual([
      { message: "before anything was said", notifyType: "warning", noticeId: notices[0]!.id },
      { message: "text: connected, 2 tools (direct)", notifyType: "info", noticeId: notices[1]!.id },
    ]);
  });

  it("records the command line a browser marks as an extension command, ahead of what it answers", async () => {
    const { service, raw, ui } = await fixture();
    // The service never decides what is a command: that stays with Pi, and the sender says so.
    (raw() as any).extensionRunner = { getRegisteredCommands: () => { throw new Error("must not parse commands here"); } };
    vi.mocked(raw().prompt).mockImplementation(async (text: string, options?: any) => {
      if (text.startsWith("/mcp")) ui().notify("scripted: connected");
      options?.preflightResult?.(text.startsWith("/mcp") ? "handled" : "started");
    });
    await service.prompt("parent", { ...prompt, message: "/mcp login github", commandEcho: true });
    await service.prompt("parent", { ...prompt, message: "/mcp without the mark" });
    await service.prompt("parent", { ...prompt, message: "tell me about /mcp" });
    await vi.waitFor(() => expect(raw().prompt).toHaveBeenCalledTimes(3));
    await vi.waitFor(async () => expect(await service.notices("parent")).toHaveLength(2));
    // The unmarked command said the same thing again in the same place: one notice is kept.
    expect(await service.notices("parent")).toEqual([
      expect.objectContaining({ order: 1, kind: "command", text: "/mcp login github" }),
      expect.objectContaining({ order: 2, kind: "notice", text: "scripted: connected" }),
    ]);
  });

  it("forgets a dismissed notice in every browser, and all of them when the session is unloaded", async () => {
    const { service, ui, wire } = await fixture();
    ui().notify("one");
    ui().notify("two");
    const [one, two] = await service.notices("parent");
    expect(await service.dismissNotice("parent", one!.id)).toEqual({ sessionId: "parent", dismissed: true });
    expect(await service.dismissNotice("parent", one!.id)).toEqual({ sessionId: "parent", dismissed: false });
    expect(wire.filter((event) => event.type === "session_notice_removed")).toEqual([{ type: "session_notice_removed", sessionId: "parent", sessionFile: expect.any(String), id: one!.id }]);
    expect((await service.notices("parent")).map((notice) => notice.id)).toEqual([two!.id]);

    await service.disposeAll();
    await service.initialize();
    expect(await service.notices("parent")).toEqual([]);
  });
});
