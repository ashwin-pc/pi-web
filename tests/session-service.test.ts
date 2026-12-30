import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonRoundTrip, type MessageDto, type SessionServiceEvent } from "../server/session/dto.js";
import { SessionActivity } from "../server/session/activity.js";
import { shallowSessionCwd } from "../server/session/shallowList.js";
import { createHostSessionEventHandler, decorateHostMessages, resolveWebSocketHelloSession } from "../server/session/hostEvents.js";
import { mapPiEvent } from "../server/session/piEventMap.js";
import { parseAttachmentMarkup } from "../server/shared/attachments.js";
import { pi087Events } from "./fixtures/pi-0.87-events.js";
import { LocalSessionService, SessionServiceError, type LocalSessionFactory, type LocalSessionServiceDependencies } from "../server/session/service.js";
import type { PiWebSession } from "../server/types.js";
import { PiSessionHandle } from "../server/session/piHandle.js";

describe("owned Pi runtime handle", () => {
  it.each([false, true])("publishes disposal before reentrant cleanup (shutdown=%s)", async (shutdown) => {
    const fixture = fixtureSession("/workspace");
    const handle = new PiSessionHandle(fixture.session);
    const order: string[] = [];
    const reentrant: Promise<void>[] = [];
    if (shutdown) fixture.session.extensionRunner = {
      hasHandlers: () => true,
      emit: () => { order.push("shutdown"); const promise = handle.dispose("reset"); reentrant.push(promise); return promise; },
    } as PiWebSession["extensionRunner"];
    fixture.session.subscribe = () => () => { order.push("unsubscribe"); reentrant.push(handle.dispose("reset")); };
    (fixture.session as PiWebSession & { dispose(): void }).dispose = () => { order.push("dispose"); reentrant.push(handle.dispose("reset")); };
    handle.subscribe(() => undefined);
    const disposal = handle.dispose("reset");
    await disposal;
    expect(order).toEqual(shutdown ? ["shutdown", "unsubscribe", "dispose"] : ["unsubscribe", "dispose"]);
    expect(reentrant.every((promise) => promise === disposal)).toBe(true);
    expect(handle.dispose("reset")).toBe(disposal);
  });

  it("releases a late subscription when synchronous notification disposes the handle", async () => {
    const fixture = fixtureSession("/workspace");
    const handle = new PiSessionHandle(fixture.session);
    const unsubscribe = vi.fn();
    let disposal!: Promise<void>;
    fixture.session.subscribe = (listener) => { listener({ type: "agent_end" }); return unsubscribe; };
    const release = handle.subscribe(() => { disposal = handle.dispose("reset"); });
    await disposal;
    expect(unsubscribe).toHaveBeenCalledOnce();
    release();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fixture.disposeCalls).toBe(1);
  });

  it("rejects subscriptions during shutdown and after disposal without SDK ingress", async () => {
    const fixture = fixtureSession("/workspace");
    const handle = new PiSessionHandle(fixture.session);
    let finish!: () => void;
    fixture.session.extensionRunner = { hasHandlers: () => true, emit: () => new Promise<void>((resolve) => { finish = resolve; }) } as PiWebSession["extensionRunner"];
    const subscribe = vi.spyOn(fixture.session, "subscribe");
    const disposal = handle.dispose("reset");
    expect(() => handle.subscribe(() => undefined)).toThrow("closing or disposed");
    await Promise.resolve();
    finish();
    await disposal;
    expect(() => handle.subscribe(() => undefined)).toThrow("closing or disposed");
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("removes failed subscription records before cleanup", async () => {
    const fixture = fixtureSession("/workspace");
    const handle = new PiSessionHandle(fixture.session);
    fixture.session.subscribe = () => { throw new Error("subscribe failed"); };
    expect(() => handle.subscribe(() => undefined)).toThrow("subscribe failed");
    const unsubscribe = vi.fn();
    fixture.session.subscribe = () => unsubscribe;
    handle.subscribe(() => undefined);
    await handle.dispose("reset");
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fixture.disposeCalls).toBe(1);
  });
  it("preserves projection, prompt options, interruption and event ingress", async () => {
    const fixture = fixtureSession("/workspace");
    const handle = new PiSessionHandle(fixture.session);
    const events: unknown[] = [];
    const release = handle.subscribe((event) => events.push(event));
    const prompt = vi.spyOn(fixture.session, "prompt");
    const abort = vi.spyOn(fixture.session, "abort");
    await handle.prompt("steer", { streamingBehavior: "steer" });
    expect(prompt).toHaveBeenCalledWith("steer", { streamingBehavior: "steer" });
    expect(events).toHaveLength(1);
    expect(handle.state("/workspace").sessionId).toBe("current");
    expect(handle.messages().at(-1)?.entryId).toBe("user-2");
    await handle.interrupt();
    expect(abort).toHaveBeenCalledOnce();
    release();
    fixture.emit({ type: "agent_end" });
    expect(events).toHaveLength(1);
    await handle.dispose("reset");
    expect(fixture.disposeCalls).toBe(1);
  });

  it("owns shutdown/unsubscribe/disposal ordering and disposes once on hook failure", async () => {
    const fixture = fixtureSession("/workspace");
    const order: string[] = [];
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fixture.session.extensionRunner = {
      hasHandlers: () => true,
      emit: async () => { order.push("shutdown"); throw new Error("hook failed"); },
    } as PiWebSession["extensionRunner"];
    fixture.session.subscribe = () => () => { order.push("unsubscribe"); throw new Error("release failed"); };
    (fixture.session as PiWebSession & { dispose(): void }).dispose = () => { order.push("dispose"); };
    const handle = new PiSessionHandle(fixture.session);
    handle.subscribe(() => undefined);
    try {
      await Promise.all([handle.dispose("reset"), handle.dispose("reset")]);
      expect(order).toEqual(["shutdown", "unsubscribe", "dispose"]);
      expect(warning).toHaveBeenCalledTimes(2);
    } finally { warning.mockRestore(); }
  });
});

const tempDirs: string[] = [];
let fixtureSessionSequence = 0;
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function fixtureSession(cwd: string, id = "current", path = join(cwd, `${id}.jsonl`)) {
  const entries: any[] = [
    { id: "call", parentId: null, type: "message", timestamp: "2026-01-01T00:00:00Z", message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "secret" } }], timestamp: "2026-01-01T00:00:00Z" } },
    { id: "result", parentId: "call", type: "message", timestamp: "2026-01-01T00:00:01Z", message: { role: "toolResult", toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "ok" }], isError: false, timestamp: "2026-01-01T00:00:01Z" } },
  ];
  const listeners = new Set<(event: unknown) => void>();
  const model = { provider: "test", id: "model", name: "Model", reasoning: true, contextWindow: 1000, maxTokens: 100 };
  let session: PiWebSession;
  let extensionOptions: any;
  let disposeCalls = 0;
  const syncMessages = () => {
    const messages = entries.map((entry) => entry.message);
    session.messages = messages;
    session.agent.state.messages = messages;
  };
  session = {
    sessionId: id, sessionFile: path, sessionName: "Fixture", isStreaming: false, isCompacting: false,
    model, thinkingLevel: "medium", systemPrompt: "Fixture effective prompt", messages: [], agent: { state: { messages: [] } },
    sessionManager: {
      newSession() {
        session.sessionId = `created-${++fixtureSessionSequence}`;
        session.sessionFile = join(cwd, `${session.sessionId}.jsonl`);
        entries.splice(0);
        syncMessages();
      },
      buildSessionContext: () => ({ messages: entries.map((entry) => entry.message) }),
      getEntry: (entryId: string) => entries.find((entry) => entry.id === entryId),
      getBranch: () => entries,
      getLeafId: () => entries.at(-1)?.id || null,
      getTree: () => entries.length ? [{ entry: entries[0], children: entries.slice(1).map((entry) => ({ entry, children: [] })) }] : [],
      getSessionName: () => session.sessionName,
      getCwd: () => cwd,
    } as PiWebSession["sessionManager"],
    modelRuntime: { getAvailableSnapshot: () => [model], getModel: () => model },
    extensionRunner: { getRegisteredCommands: () => [] }, promptTemplates: [], resourceLoader: { getSkills: () => ({ skills: [] }) },
    bindExtensions: async (options) => { extensionOptions = options; },
    getActiveToolNames: () => ["read"], getAllTools: () => [{ name: "read", description: "Read files", sourceInfo: { source: "built-in" } }],
    getAvailableThinkingLevels: () => ["off", "medium"], getSessionName: () => session.sessionName, getSessionStats: () => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 }), getContextUsage: () => ({ tokens: 1, contextWindow: 1000, percent: 0.1 }),
    setSessionName: (name) => { session.sessionName = name || undefined; },
    setModel: vi.fn(async () => undefined), setThinkingLevel: vi.fn(), abort: async () => undefined,
    navigateTree: async () => ({ cancelled: false, editorText: "draft" }),
    prompt: async (message) => {
      const eventMessage = { role: "user", content: message, timestamp: "2026-01-01T00:00:02Z" };
      entries.push({ id: `user-${entries.length}`, parentId: entries.at(-1)?.id || null, type: "message", timestamp: eventMessage.timestamp, message: eventMessage });
      syncMessages();
      listeners.forEach((listener) => listener({ type: "message_end", message: eventMessage }));
    },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  (session as any).dispose = () => { disposeCalls++; };
  syncMessages();
  return {
    session,
    emit(event: unknown) { listeners.forEach((listener) => listener(event)); },
    get extensionOptions() { return extensionOptions; },
    get disposeCalls() { return disposeCalls; },
  };
}

type FixtureServiceOptions = {
  invalidateArtifactPreview?: LocalSessionServiceDependencies["invalidateArtifactPreview"];
  modelRuntime?: LocalSessionServiceDependencies["modelRuntime"];
  isMock?: boolean;
  finalizeCreatedSession?: (sessionId: string) => Promise<unknown>;
  list?: LocalSessionFactory["list"];
  remove?: LocalSessionFactory["remove"];
  defaultsFor?: LocalSessionServiceDependencies["sessionConfig"]["defaultsFor"];
  openError?: Error;
  clientCount?: number | (() => number);
};

async function fixtureService(options: FixtureServiceOptions = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-service-"));
  tempDirs.push(cwd);
  const sessions = new Map<string, ReturnType<typeof fixtureSession>>();
  const creates: Array<{ cwd: string; path?: string; reason?: string; previous?: string }> = [];
  const factory: LocalSessionFactory = {
    isMock: options.isMock,
    async create(input) {
      if (input.path && options.openError) throw options.openError;
      creates.push({ cwd: input.cwd, path: input.path, reason: input.sessionStartEvent?.reason, previous: input.sessionStartEvent?.previousSessionFile });
      const id = input.path ? input.path.split("/").at(-1)?.replace(/\.jsonl$/, "") || "opened" : creates.length === 1 ? "current" : `factory-${creates.length}`;
      const value = fixtureSession(input.cwd, id, input.path);
      if (options.modelRuntime) value.session.modelRuntime = options.modelRuntime;
      sessions.set(id, value);
      return { session: value.session };
    },
    list: options.list || (async () => []),
    remove: options.remove,
  };
  const deps: LocalSessionServiceDependencies = {
    invalidateArtifactPreview: options.invalidateArtifactPreview,
    modelRuntime: options.modelRuntime || {} as LocalSessionServiceDependencies["modelRuntime"],
    sessionFactory: factory,
    additionalExtensionPaths: () => [],
    sessionConfig: {
      defaultsFor: options.defaultsFor || (async () => ({})),
      finalizeCreatedSession: options.finalizeCreatedSession || (async () => undefined),
    },
    globalCwd: () => cwd,
    clientCount: () => typeof options.clientCount === "function" ? options.clientCount() : options.clientCount ?? 0,
  };
  const service = new LocalSessionService(deps);
  const initial = await service.initialize();
  return { service, initial, fixture: sessions.get("current")!, creates, cwd };
}

describe("staged Pi branch edits", () => {
  async function prepared() {
    const { initial, service } = await fixtureService();
    await initial.prompt("old question");
    const id = initial.sessionId;
    const editTarget = (await service.messages(id)).at(-1)?.editTarget;
    expect(editTarget).toMatchObject({ sessionId: id, reference: expect.any(String), effect: "branch" });
    const input = { message: "corrected", mode: "steer", attachments: [], clientMessageId: "edit-one", editTarget: editTarget! };
    const prompt = vi.spyOn(initial, "prompt");
    const navigate = vi.spyOn(initial, "navigateTree");
    return { initial, id, service, input, prompt, navigate };
  }

  it("prepares without navigating, rejects stale or forged targets before touching the SDK", async () => {
    const { initial, id, service, input, prompt, navigate } = await prepared();
    expect(await service.branchEdit(id, "user-2")).toMatchObject({ text: "old question", editTarget: input.editTarget });
    await expect(service.branchEdit(id, "call")).rejects.toMatchObject({ status: 409 });
    for (const editTarget of [{ ...input.editTarget, sessionId: "other" }, { ...input.editTarget, reference: "user-2" }, { ...input.editTarget, effect: "replace" as const }]) {
      await expect(service.prompt(id, { ...input, editTarget })).rejects.toMatchObject({ status: 409 });
    }
    for (const message of [" /new", " !echo command"]) await expect(service.prompt(id, { ...input, message })).rejects.toMatchObject({ status: 409 });
    initial.isStreaming = true;
    await expect(service.prompt(id, input)).rejects.toMatchObject({ status: 409 });
    initial.isStreaming = false;
    await initial.prompt("other tab");
    await expect(service.prompt(id, input)).rejects.toThrow(/conversation changed/i);
    expect(navigate).not.toHaveBeenCalled();
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("keeps both the SDK's veto and its actual destination authoritative", async () => {
    const { id, service, input, prompt, navigate } = await prepared();
    navigate.mockResolvedValueOnce({ cancelled: true });
    await expect(service.prompt(id, input)).rejects.toThrow(/cancel/i);
    // A session_tree hook can move to a different point before returning.
    await expect(service.prompt(id, input)).rejects.toThrow(/conversation changed/i);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("fences duplicate sends and competing navigation during the SDK hook; Stop wins before dispatch", async () => {
    const { initial, id, service, input, prompt, navigate } = await prepared();
    let unblock!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { unblock = resolve; });
    const called = new Promise<void>(resolve => { entered = resolve; });
    navigate.mockImplementationOnce(async () => {
      entered(); await gate;
      initial.sessionManager.getLeafId = () => "result";
      return { cancelled: false };
    });
    const send = service.prompt(id, input);
    await called;
    try {
      await expect(service.prompt(id, input)).rejects.toMatchObject({ status: 409 });
      await expect(service.prompt(id, { ...input, editTarget: undefined })).rejects.toMatchObject({ status: 409 });
      await expect(service.navigate(id, "call", {})).rejects.toMatchObject({ status: 409 });
      await service.abort(id);
    } finally { unblock(); }
    await expect(send).rejects.toMatchObject({ status: 409 });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("extension status inventory", () => {
  it("publishes only loaded paths through status and reload, independent of settings schemas", async () => {
    const { service, fixture, cwd } = await fixtureService({ isMock: true });
    fixture.session.resourceLoader = {
      getStatus: () => ({ state: "ready", cwd, attempt: 1, timeoutMs: 0, fetchTimeoutMs: 0, extensionCount: 2, errors: [], message: "Ready" }),
      getExtensions: () => ({ extensions: [{ path: "/extensions/no-settings.ts", resolvedPath: "/private/resolved.ts", sourceInfo: { secret: "not exposed" } }, { path: "/extensions/two-schemas.ts" }], errors: [] }),
    };
    fixture.session.reload = vi.fn(async () => {});
    const expected = [{ path: "/extensions/no-settings.ts" }, { path: "/extensions/two-schemas.ts" }];
    expect(service.extensionStatus("current").loadedExtensions).toEqual(expected);
    expect((await service.reloadExtensions("current")).loadedExtensions).toEqual(expected);
    expect(fixture.session.reload).toHaveBeenCalledOnce();
  });
});

describe("model catalog refresh", () => {
  function runtimeFixture() {
    let models = [{ provider: "available", id: "cached", name: "Cached", reasoning: false, contextWindow: 1000, maxTokens: 100 }];
    const refresh = vi.fn(async (_options: { providers?: readonly string[]; force?: boolean; signal?: AbortSignal }) => ({ aborted: false, errors: new Map<string, Error>() }));
    const runtime = {
      getAvailableSnapshot: () => models,
      getProviders: () => [{ id: "available" }, { id: "configured" }, { id: "unconfigured" }],
      hasConfiguredAuth: (id: string) => id === "configured",
      refresh,
    } as unknown as LocalSessionServiceDependencies["modelRuntime"];
    return { runtime, refresh, addModel: () => { models = [...models, { ...models[0], id: "discovered" }]; } };
  }

  it("keeps normal reads local and refreshes only available/configured providers on opt-in", async () => {
    vi.stubEnv("PI_OFFLINE", undefined);
    const { runtime, refresh, addModel } = runtimeFixture();
    const { service, initial } = await fixtureService({ modelRuntime: runtime });
    expect((await service.models(initial.sessionId)).models.map((model) => model.id)).toEqual(["cached"]);
    expect(refresh).not.toHaveBeenCalled();
    refresh.mockImplementationOnce(async () => { addModel(); return { aborted: false, errors: new Map() }; });
    expect((await service.models(initial.sessionId, { refresh: true })).models.map((model) => model.id)).toEqual(["cached", "discovered"]);
    expect(refresh).toHaveBeenCalledWith({ providers: ["available", "configured"], allowNetwork: true, force: false, signal: expect.any(AbortSignal) });
    await service.models(initial.sessionId, { force: true });
    expect(refresh.mock.lastCall?.[0].force).toBe(true);
  });

  it("joins concurrent refreshes across sessions without delaying normal reads", async () => {
    vi.stubEnv("PI_OFFLINE", undefined);
    const { runtime, refresh, addModel } = runtimeFixture();
    let finish!: () => void;
    refresh.mockImplementationOnce(() => new Promise((resolve) => { finish = () => { addModel(); resolve({ aborted: false, errors: new Map() }); }; }));
    const { service, initial, cwd } = await fixtureService({ modelRuntime: runtime });
    const second = await service.create(cwd);
    const firstRequest = service.models(initial.sessionId, { refresh: true });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    const secondRequest = service.models(second.sessionId, { force: true });
    expect((await service.models(initial.sessionId)).models).toHaveLength(1);
    finish();
    expect((await firstRequest).models).toHaveLength(2);
    expect((await secondRequest).models).toHaveLength(2);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each(["", "1", "0"])("honors PI_OFFLINE=%j even for manual refresh", async (offline) => {
    vi.stubEnv("PI_OFFLINE", offline);
    const { runtime, refresh } = runtimeFixture();
    const { service, initial } = await fixtureService({ modelRuntime: runtime });
    expect((await service.models(initial.sessionId, { force: true })).models).toHaveLength(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps cached models on thrown errors and exposes partial refreshes with a warning", async () => {
    vi.stubEnv("PI_OFFLINE", undefined);
    const { runtime, refresh, addModel } = runtimeFixture();
    const { service, initial } = await fixtureService({ modelRuntime: runtime });
    refresh.mockRejectedValueOnce(new Error("offline"));
    const failed = await service.models(initial.sessionId, { refresh: true });
    expect(failed.models).toHaveLength(1);
    expect(failed.catalogRefreshFailed).toBe(true);
    refresh.mockImplementationOnce(async () => { addModel(); return { aborted: false, errors: new Map([["available", new Error("failed")]]) }; });
    const partial = await service.models(initial.sessionId, { force: true });
    expect(partial.models).toHaveLength(2);
    expect(partial.catalogRefreshFailed).toBe(true);
  });

  it("skips catalog networking for mock session factories", async () => {
    vi.stubEnv("PI_OFFLINE", undefined);
    const { service, initial } = await fixtureService({ isMock: true });
    const result = await service.models(initial.sessionId, { force: true });
    expect(result.models).toHaveLength(1);
    expect(result.catalogRefreshFailed).toBe(false);
  });

  it("bounds refresh waits to ten seconds and keeps timed-out work deduplicated", async () => {
    vi.stubEnv("PI_OFFLINE", undefined);
    const { runtime, refresh } = runtimeFixture();
    const { service, initial } = await fixtureService({ modelRuntime: runtime });
    vi.useFakeTimers();
    refresh.mockImplementationOnce(() => new Promise(() => {}));
    const request = service.models(initial.sessionId, { refresh: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await request).models).toHaveLength(1);
    expect(refresh.mock.lastCall?.[0].signal?.aborted).toBe(true);
    expect((await service.models(initial.sessionId, { force: true })).models).toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
  });
});

describe("LocalSessionService contract", () => {
  it("substitutes a non-mock factory for create/open/list/remove while keeping host defaults, binding and events", async () => {
    const remove = vi.fn(async () => "trashed" as const);
    const defaultsFor = vi.fn(async () => ({ model: { provider: "test", id: "model" }, thinkingLevel: "medium" }));
    const finalize = vi.fn(async () => undefined);
    let savedCwd = "";
    const list = vi.fn(async () => [{
      id: "saved", path: join(savedCwd, "saved.jsonl"), cwd: savedCwd,
      name: "Saved", firstMessage: "hello", allMessagesText: "hello", messageCount: 1,
      created: new Date("2026-01-01T00:00:00Z"), modified: new Date("2026-01-01T00:00:00Z"),
    }]);
    const { service, fixture, cwd, creates } = await fixtureService({
      list, remove, defaultsFor, finalizeCreatedSession: finalize,
    });
    savedCwd = cwd;
    expect(fixture.extensionOptions).toBeDefined();
    expect(defaultsFor).not.toHaveBeenCalled(); // Opening/initializing does not apply new-session defaults.
    expect(finalize).not.toHaveBeenCalled();
    expect((await service.list())[0]).toMatchObject({ id: "saved", name: "Saved" });
    const opened = await service.open("saved", cwd);
    expect(opened.sessionId).toBe("saved");
    expect(creates.at(-1)).toMatchObject({ path: join(cwd, "saved.jsonl"), cwd });
    await service.open("saved", cwd);
    expect(creates).toHaveLength(2); // A second open reuses the owned live session.
    const events: SessionServiceEvent[] = [];
    const unsubscribe = service.subscribe((event) => events.push(event));
    await fixture.session.prompt("factory event");
    expect(events.some((event) => event.type === "committed" && event.sessionId === "current")).toBe(true);
    const created = await service.create("current", cwd);
    expect(creates.at(-1)).toMatchObject({ reason: "new", previous: fixture.session.sessionFile, cwd });
    expect(finalize).toHaveBeenCalledWith(created.sessionId);
    expect(defaultsFor).toHaveBeenCalledWith(cwd);
    const createdSession = service.sessionForPath(created.sessionFile)!;
    expect(createdSession.setModel).toHaveBeenCalled();
    expect(createdSession.setThinkingLevel).toHaveBeenCalledWith("medium");
    expect(await service.delete("saved", cwd)).toEqual({ id: "saved", disposition: "trashed" });
    expect(remove).toHaveBeenCalledWith("saved", join(cwd, "saved.jsonl"));
    unsubscribe();
    await service.disposeAll();
  });

  it.each([
    "not json\n",
    JSON.stringify({ type: "message" }),
    JSON.stringify({ type: "session" }),
    JSON.stringify({ type: "session", cwd: "" }),
    JSON.stringify({ type: "session", cwd: 123 }),
  ])("rejects invalid headers in strict lookup but keeps tolerant reads", async (contents) => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-web-header-"));
    tempDirs.push(cwd);
    const path = join(cwd, "broken.jsonl");
    await writeFile(path, contents);
    await expect(shallowSessionCwd(path)).resolves.toBeUndefined();
    await expect(shallowSessionCwd(path, { strict: true })).rejects.toThrow("Invalid session header");
  });

  it("returns 404 only for a genuinely absent session", async () => {
    const { service, creates } = await fixtureService();
    await expect(service.open("missing")).rejects.toMatchObject({ status: 404 });
    expect(creates).toHaveLength(1);
  });

  it.each([
    new Error("SDK hydration failed"),
    Object.assign(new Error("permission denied"), { code: "EACCES" }),
    Object.assign(new Error("unrelated SDK file missing"), { code: "ENOENT" }),
  ])("does not classify hydration failure %s as absence", async (openError) => {
    const { service, cwd, creates } = await fixtureService({
      openError,
      list: async () => [{ id: "cold", path: "/cold.jsonl", cwd: "/", created: new Date(), modified: new Date(), messageCount: 0, firstMessage: "" }],
    });
    await expect(service.open("cold", cwd)).rejects.toMatchObject({ status: 500, message: openError.message });
    expect(creates).toHaveLength(1);
  });

  it("does not retry a remembered location after a hydration failure", async () => {
    const list = vi.fn(async () => [{ id: "cold", path: "/cold.jsonl", cwd: "/", created: new Date(), modified: new Date(), messageCount: 0, firstMessage: "" }]);
    const { service } = await fixtureService({ list, openError: new Error("hydration failed") });
    await expect(service.open("cold")).rejects.toMatchObject({ status: 500 });
    await expect(service.open("cold")).rejects.toMatchObject({ status: 500 });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("preserves an existing service error status", async () => {
    const openError = new SessionServiceError("busy", 409);
    const { service } = await fixtureService({
      openError,
      list: async () => [{ id: "cold", path: "/cold.jsonl", cwd: "/", created: new Date(), modified: new Date(), messageCount: 0, firstMessage: "" }],
    });
    await expect(service.open("cold")).rejects.toBe(openError);
  });

  it.each(["EACCES", "EIO"])("propagates lookup %s instead of claiming absence", async (code) => {
    const error = Object.assign(new Error("lookup failed"), { code });
    const { service } = await fixtureService({ list: async () => { throw error; } });
    await expect(service.open("cold")).rejects.toMatchObject({ status: 500 });
  });

  it("projects effective context and persisted tool call counts", async () => {
    const { service, initial } = await fixtureService();
    const context = await service.context(initial.sessionId);
    expect(context.systemPrompt).toBe("Fixture effective prompt");
    expect(context.provenance.encoding).toBe("utf-16");
    expect(context.provenance.spans).toEqual([{ start: 0, end: 24, source: { kind: "unknown", label: "Unattributed prompt text" }, confidence: "unknown" }]);
    expect(context.provenance.coverage).toEqual({ exact: 0, derived: 0, unknown: 24, total: 24 });
    expect(context.tools).toMatchObject({ activeNames: ["read"], callsByName: { read: 1 } });
    expect(context.tools.configured).toContainEqual(expect.objectContaining({ name: "read", callCount: 1 }));
    expect(context.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("attributes observable prompt fragments and leaves gaps unknown", async () => {
    const { service, initial } = await fixtureService();
    (initial as any).systemPrompt = "core😀\nContext body\nTool guidance\ntail";
    initial.resourceLoader = {
      getSkills: () => ({ skills: [] }),
      getAgentsFiles: () => ({ agentsFiles: [{ path: "/project/AGENTS.md", content: "Context body" }] }),
    };
    initial.getAllTools = () => [{ name: "read", description: "Tool guidance", sourceInfo: { path: "<built-in>" } }];
    const { provenance } = await service.context(initial.sessionId);
    expect(provenance.spans.map(({ start, end, source, confidence }) => ["core😀\nContext body\nTool guidance\ntail".slice(start, end), source.kind, confidence])).toEqual([
      ["core😀\n", "unknown", "unknown"],
      ["Context body", "context-file", "exact"],
      ["\n", "unknown", "unknown"],
      ["Tool guidance", "tool", "exact"],
      ["\ntail", "unknown", "unknown"],
    ]);
    expect(provenance.spans.at(-1)?.end).toBe((initial as any).systemPrompt.length);
    expect(provenance.coverage.total).toBe((initial as any).systemPrompt.length);
  });

  it("constructs and works standalone without importing server.ts", async () => {
    const { service, initial } = await fixtureService();
    const events: SessionServiceEvent[] = [];
    service.subscribe((event) => events.push(event));

    const created = await service.create(initial.sessionId);
    await service.prompt(created.sessionId, { message: "hello", mode: "steer", images: [] });

    expect(await service.state(created.sessionId)).toMatchObject({
      sessionId: created.sessionId,
      capabilities: { harness: "pi", queue: true, tree: true, interactions: true },
    });
    expect(await service.messages(created.sessionId)).toContainEqual(expect.objectContaining({ role: "user", text: "hello" }));
    expect(events.map((event) => event.type)).toContain("agent");
    expect(events.map((event) => event.type)).toContain("stats");
    expect(events).toContainEqual(expect.objectContaining({
      type: "committed",
      sessionId: created.sessionId,
      message: expect.objectContaining({ role: "user", text: "hello", entryId: "user-2" }),
    }));

    initial.prompt = async () => { throw new Error("prompt failed"); };
    await service.prompt(initial.sessionId, { message: "fail", mode: "steer", images: [] });
    await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("error"));
    await service.disposeAll("reset");
    expect(events.map((event) => event.type)).toContain("shutdown");
    for (const event of events) expect(jsonRoundTrip(event)).toStrictEqual(event);
  });

  it("uses a comments-specific fallback for comment-only prompts", async () => {
    const { service, initial } = await fixtureService();
    const prompt = vi.fn(async () => undefined);
    initial.prompt = prompt;
    const comment = {
      type: "quote-reply" as const,
      id: "quote-reply-1",
      label: "Excerpt 1",
      quote: "Use the shared attachment lifecycle.",
      question: "Why is this important?",
      source: { messageId: "entry-42", startOffset: 12, endOffset: 48 },
    };

    await service.prompt(initial.sessionId, { message: "", mode: "steer", attachments: [comment] });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(parseAttachmentMarkup(prompt.mock.calls[0][0])).toMatchObject({
      text: "Please review the submitted comments.",
      attachments: [comment],
    });
  });

  it("returns JSON-round-trip-stable projection results and events", async () => {
    const { service, fixture, initial } = await fixtureService();
    const events: SessionServiceEvent[] = [];
    service.subscribe((event) => events.push(event));
    fixture.emit({ type: "session_info_changed", name: "Renamed" });
    fixture.emit({ type: "message_end", message: { role: "assistant", model: "blocked", errorMessage: "model_not_supported" } });

    const results = await Promise.all([
      service.state(initial.sessionId), service.stats(initial.sessionId), service.tree(initial.sessionId),
      service.messages(initial.sessionId), service.models(initial.sessionId), service.commands(initial.sessionId),
      service.setModel(initial.sessionId, "test", "model"), service.rename(initial.sessionId, "Renamed"),
      service.open(initial.sessionId), service.create(initial.sessionId),
    ]);
    for (const result of results) expect(jsonRoundTrip(result)).toStrictEqual(result);
    expect(events.map((event) => event.type)).toEqual(["agent", "state", "agent", "stats", "models"]);
    for (const event of events) expect(jsonRoundTrip(event)).toStrictEqual(event);
  });

  it("returns serializable navigation data after releasing its lease", async () => {
    const { service, initial } = await fixtureService();
    const result = await service.navigate(initial.sessionId, "result", {});
    expect(jsonRoundTrip(result)).toStrictEqual(result);
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(false);
    expect(result).not.toHaveProperty("finish");
  });

  it("maps unavailable conversation trees to the legacy 400 status", async () => {
    const { service, initial } = await fixtureService();
    initial.sessionManager.getTree = undefined;
    await expect(service.tree(initial.sessionId)).rejects.toMatchObject({ status: 400 });
  });

  it("preserves message args and empty thinking-level behavior", async () => {
    const { service, initial } = await fixtureService();
    const messages = await service.messages(initial.sessionId);
    expect(messages[1].toolArgs).toEqual({ path: "secret" });
    await service.setModel(initial.sessionId, "test", "model", "");
    expect(initial.setThinkingLevel).toHaveBeenCalledWith("");
  });

  it("implicitly inherits the current session but lets unknown sources fall back globally", async () => {
    const { service, initial, creates, cwd } = await fixtureService();
    const currentCwd = await mkdtemp(join(cwd, "current-cwd-"));
    initial.sessionManager.getCwd = () => currentCwd;
    await service.create(undefined);
    await service.create("missing");
    expect(creates.slice(1)).toEqual([
      { cwd: currentCwd, path: undefined, reason: "new", previous: initial.sessionFile },
      { cwd, path: undefined, reason: "new", previous: undefined },
    ]);
  });

  it("delegates artifact actions for the implicitly resolved current session", async () => {
    const { service, fixture } = await fixtureService();
    const invoke = vi.fn(() => ({ message: "downloaded" }));
    fixture.extensionOptions.uiContext.web.setArtifactAction("download", { invoke });
    const input = { key: "download", name: "report.md", path: "/api/artifacts/report.md", kind: "markdown" };
    await expect(service.invokeArtifactAction(undefined, input)).resolves.toEqual({ label: "download", message: "downloaded" });
    expect(invoke).toHaveBeenCalledWith({ name: "report.md", path: "/api/artifacts/report.md", kind: "markdown" });
  });

  it("preserves duplicate session IDs returned by different cwd listings", async () => {
    const modified = new Date("2026-01-02T00:00:00Z");
    const { service, cwd } = await fixtureService({
      list: async (listedCwd) => [{ id: "duplicate", path: join(listedCwd, "duplicate.jsonl"), created: modified, modified, messageCount: 1, cwd: listedCwd }],
    });
    const extraCwd = await mkdtemp(join(cwd, "extra-cwd-"));
    expect((await service.list([extraCwd])).map((info) => info.id)).toEqual(["duplicate", "duplicate"]);
  });

  it("keeps authoritative renamed and cleared names after live-session disposal", async () => {
    const modified = new Date("2026-01-02T00:00:00Z");
    const { service, initial, cwd } = await fixtureService({
      list: async (listedCwd) => [{
        id: "current",
        path: join(listedCwd, "current.jsonl"),
        name: "Stale shallow name",
        created: modified,
        modified,
        messageCount: 1,
        cwd: listedCwd,
      }],
    });

    await service.rename(initial.sessionId, "Renamed");
    await service.disposeAll("reset");
    expect(await service.list()).toContainEqual(expect.objectContaining({ id: "current", name: "Renamed", cwd }));

    await service.open("current");
    await service.rename("current", "");
    await service.disposeAll("reset");
    expect((await service.list()).find((info) => info.id === "current")?.name).toBeUndefined();
  });

  it("titles every listed session with the rule an open session uses", async () => {
    const modified = new Date("2026-01-02T00:00:00Z");
    const longPrompt = "word ".repeat(40).trim();
    const { service, initial, fixture } = await fixtureService({
      list: async (listedCwd) => [
        { id: "current", path: join(listedCwd, "current.jsonl"), firstMessage: "What the file says", created: modified, modified, cwd: listedCwd },
        { id: "named", path: join(listedCwd, "named.jsonl"), name: "Named", firstMessage: "Ignored", created: modified, modified, cwd: listedCwd },
        { id: "unnamed", path: join(listedCwd, "unnamed.jsonl"), firstMessage: longPrompt, created: modified, modified, cwd: listedCwd },
        { id: "empty", path: join(listedCwd, "empty.jsonl"), created: modified, modified, cwd: listedCwd },
      ],
    });
    const titles = async () => Object.fromEntries((await service.list()).map((info) => [info.id, info.title]));

    expect(await titles()).toEqual({ current: "Fixture", named: "Named", unnamed: `${longPrompt.slice(0, 79)}…`, empty: "New session" });

    // An open session is titled from the session itself, so the list and its state agree.
    fixture.session.sessionName = undefined;
    await fixture.session.prompt("First fixture prompt");
    expect(service.projectState(fixture.session).sessionTitle).toBe("First fixture prompt");
    expect((await titles()).current).toBe("First fixture prompt");

    // Once it is closed, the list falls back to what the file says, and a remembered rename still wins.
    await service.rename(initial.sessionId, "Renamed");
    await service.disposeAll("reset");
    expect((await titles()).current).toBe("Renamed");
    await service.open("current");
    await service.rename("current", "");
    await service.disposeAll("reset");
    expect((await titles()).current).toBe("What the file says");
  });

  it("runs the host post-create finalizer before extension-created state publication", async () => {
    const order: string[] = [];
    const { service, fixture } = await fixtureService({
      finalizeCreatedSession: async () => { order.push("session_ui_state_changed"); },
    });
    service.subscribe((event) => {
      if (event.type === "wire" && (event.value as any).type === "state_changed") order.push("state_changed");
    });
    await fixture.extensionOptions.commandContextActions.newSession();
    expect(order).toEqual(["session_ui_state_changed", "state_changed"]);
  });

  it("delivers preview invalidation directly without a wire event", async () => {
    const invalidateArtifactPreview = vi.fn();
    const { service, fixture } = await fixtureService({ invalidateArtifactPreview });
    const events: SessionServiceEvent[] = [];
    const unsubscribe = service.subscribe(event => events.push(event));
    const ui = fixture.extensionOptions?.uiContext;
    expect(ui).toBeDefined();
    ui.web.setArtifactPreview("notes", { title: "Notes", extensions: [".txt"], render: () => ({ html: "notes" }) });
    expect(invalidateArtifactPreview).toHaveBeenCalledWith("current", "notes");
    expect(events.some(event => event.type === "wire" && (event.value as Record<string, unknown>).type === "artifact_preview_invalidated")).toBe(false);
    unsubscribe();
  });

  it("keeps eight true externals including direct preview lifecycle and scoped extension transport", async () => {
    const source = await readFile(new URL("../server/session/service.ts", import.meta.url), "utf8");
    const body = source.slice(source.indexOf("export interface LocalSessionServiceDependencies"), source.indexOf("}\n\ntype WorkLeaseKind"));
    expect(body.match(/^  \w+[^\n]*;/gm)).toHaveLength(8);
    expect(body).toContain("invalidateArtifactPreview?");
    expect(body).toContain("extensionHttp?");
    expect(body).not.toContain("decorateState");
    expect(body).not.toContain("resolve(sessionId");
  });

  it("executes the synchronous service-to-host event pipeline with exact wire payloads", async () => {
    const { service, fixture, initial } = await fixtureService();
    const activity = new SessionActivity((path) => service.sessionForPath(path));
    const wire: any[] = [];
    service.subscribe(createHostSessionEventHandler({
      sessionForId: (id) => service.sessionForId(id),
      projectState: (value) => service.projectState(value),
      webUiEntries: (value) => service.webUiEntries(value),
      sessionActivity: activity,
      broadcast: (value) => wire.push(value),
      markSessionUnreadCompleted: () => undefined,
    }));

    initial.isStreaming = true;
    const startedAt = "2026-02-01T00:00:00.000Z";
    const firstActivityAt = "2026-02-01T00:00:01.000Z";
    fixture.emit({ type: "agent_start", startedAt, lastActivityAt: firstActivityAt });
    expect(wire).toEqual([
      { type: "agent_event", sessionId: initial.sessionId, sessionFile: initial.sessionFile, event: { type: "agent_start", startedAt, lastActivityAt: firstActivityAt } },
      { type: "session_runtime_changed", sessionId: initial.sessionId, sessionFile: initial.sessionFile, runtime: activity.runtimeForPath(initial.sessionFile) },
    ]);

    wire.length = 0;
    fixture.emit({ type: "session_info_changed", name: "Renamed" });
    const { thinkingLevels: _thinkingLevels, ...stateWithoutThinkingLevels } = service.projectState(initial);
    expect(wire).toEqual([
      { type: "agent_event", sessionId: initial.sessionId, sessionFile: initial.sessionFile, event: { type: "session_info_changed", name: "Renamed" } },
      { type: "session_runtime_changed", sessionId: initial.sessionId, sessionFile: initial.sessionFile, runtime: activity.runtimeForPath(initial.sessionFile) },
      {
        type: "state_changed",
        ...stateWithoutThinkingLevels,
        runtimeStartedAt: startedAt,
        runtimeLastActivityAt: firstActivityAt,
        runtime: activity.runtimeForPath(initial.sessionFile),
        webContributions: [],
      },
    ]);

    wire.length = 0;
    const messageAt = "2026-02-01T00:00:02.000Z";
    const message = { role: "assistant", model: "model", errorMessage: "model_not_supported", timestamp: messageAt };
    fixture.emit({ type: "message_end", message, timestamp: messageAt });
    expect(wire).toEqual([
      {
        type: "agent_event",
        sessionId: initial.sessionId,
        sessionFile: initial.sessionFile,
        event: { type: "message_end", message, timestamp: messageAt, lastActivityAt: messageAt },
      },
      { type: "session_runtime_changed", sessionId: initial.sessionId, sessionFile: initial.sessionFile, runtime: activity.runtimeForPath(initial.sessionFile) },
      { type: "session_stats_changed", sessionId: initial.sessionId, sessionFile: initial.sessionFile, stats: (await service.stats(initial.sessionId)).stats },
      { type: "models_updated", sessionId: initial.sessionId, models: [] },
    ]);
  });

  it("carries extension interactions through the typed service request/respond contract", async () => {
    const { service, fixture } = await fixtureService({ clientCount: 1 });
    const events: SessionServiceEvent[] = [];
    service.subscribe((event) => events.push(event));
    const answer = fixture.extensionOptions.uiContext.confirm("Allow?", "Run tool", { timeout: 1_000 });
    const interaction = events.find((event) => event.type === "interaction");
    expect(interaction).toMatchObject({
      type: "interaction",
      request: { source: "extension", kind: "confirm", payload: { title: "Allow?", message: "Run tool" }, timeout: 1_000 },
    });
    if (!interaction || interaction.type !== "interaction") throw new Error("Missing interaction request");
    expect(service.lifecycleSnapshot().liveSessions[0]?.leases).toEqual([
      expect.objectContaining({ label: "extension-interaction:confirm", kind: "general" }),
    ]);
    expect(service.respondInteraction({ id: interaction.request.id, confirmed: true })).toBe(true);
    await expect(answer).resolves.toBe(true);
    expect(service.lifecycleSnapshot().liveSessions[0]?.leases).toEqual([]);
  });

  it("Stop cancels unanswered confirm and permits rename/model/prompt/navigation", async () => {
    const { service, fixture, initial } = await fixtureService({ clientCount: 1 });
    const events: SessionServiceEvent[] = []; service.subscribe(event => events.push(event));
    const answer = fixture.extensionOptions.uiContext.confirm("Allow?", "Keep waiting", { timeout: 120_000 });
    const interaction = events.find(event => event.type === "interaction");
    if (!interaction || interaction.type !== "interaction") throw new Error("Missing interaction");
    await service.abort(initial.sessionId);
    await service.rename(initial.sessionId, "After Stop");
    await service.setModel(initial.sessionId, "test", "model");
    fixture.extensionOptions.uiContext.web.setPanel("still-live", { title: "Panel", render: async () => ({ html: "<p>Ready</p>" }) });
    expect(await service.invokePanel(initial.sessionId, { key: "still-live" })).toMatchObject({ html: "<p>Ready</p>" });
    await service.abort(initial.sessionId, "idle");
    await service.navigate(initial.sessionId, "call", {});
    await service.prompt(initial.sessionId, { message: "new task", mode: "steer", attachments: [] });
    expect(service.respondInteraction({ id: interaction.request.id, confirmed: true })).toBe(false);
    await expect(answer).resolves.toBe(false);
    expect(service.interactions(initial.sessionId)).toEqual([]);
    expect(service.lifecycleSnapshot().liveSessions[0]?.leases).toEqual([]);
  });

  it("Stop during composer capture permits rename/prompt/navigation before capture resolves", async () => {
    const { service, fixture, initial } = await fixtureService({ clientCount: 1 });
    let finish!: () => void;
    const invoke = vi.fn(() => new Promise(resolve => { finish = () => resolve({ effects: [{ type: "insert-composer-text", text: "transcribed", placement: "selection" }] }); }));
    fixture.extensionOptions.uiContext.web.contribute("voice", {
      slot: "composer-input", kind: "capture", title: "Voice", icon: "mic",
      capture: { media: "audio", mimeTypes: ["audio/webm"] }, invoke,
    });
    const entries = service.webUiEntries(initial) as any;
    const registrationId = entries.webContributions.find((entry: any) => entry.key === "voice").capture.registrationId;
    const stored = await service.storeCapture(initial.sessionId, "voice", registrationId, { mimeType: "audio/webm", durationMs: 100, bytes: new Uint8Array([1]) });
    const capture = service.invokeContribution(initial.sessionId, { slot: "composer-input", key: "voice", event: { captureId: stored.id } });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    await service.executeCommand(initial.sessionId, "/stop");
    await service.rename(initial.sessionId, "After capture Stop");
    await service.abort(initial.sessionId, "idle");
    await service.navigate(initial.sessionId, "call", {});
    await service.prompt(initial.sessionId, { message: "new task", mode: "steer", attachments: [] });
    finish(); await expect(capture).resolves.toMatchObject({ effects: [{ type: "insert-composer-text", text: "transcribed" }] });
    expect(service.lifecycleSnapshot().liveSessions[0]?.leases).toEqual([]);
  });

  it("retains pending approvals beyond the last viewer's lease, without extending question deadlines", async () => {
    vi.useFakeTimers();
    const day = 86_400_000;
    let clients = 1;
    const { service, fixture, initial } = await fixtureService({ clientCount: () => clients });
    service.acquireViewer(initial.sessionId, 'phone');
    const connection = service.connectViewer('phone')!;
    const ui = fixture.extensionOptions.uiContext;
    const answer = ui.confirm('Run command?', 'Review command');
    const selection = ui.select('Other permission', ['Allow', 'Deny'], { blockedKind: 'permission' });
    const text = ui.input('Question');
    const pending = () => service.interactions(initial.sessionId);
    const [confirm, select, question] = pending();
    expect(question.timeout).toBe(120_000);
    for (const approval of [confirm, select]) {
      expect(approval).toMatchObject({ source: 'approval', timeout: 7 * day, expiresAt: new Date(Date.now() + 7 * day).toISOString() });
    }
    clients = 0;
    service.disconnectViewer(connection);
    await vi.advanceTimersByTimeAsync(6 * day);
    expect(service.viewerSession('phone')).toBeNull();
    await expect(text).resolves.toBeUndefined();
    expect(pending()).toEqual([confirm, select]);
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(true);
    clients = 1;
    const reply = { id: confirm.id, sessionId: initial.sessionId, choiceID: confirm.choices![0].id };
    expect(service.respondInteraction(reply)).toBe(true);
    expect(service.respondInteraction(reply)).toBe(false);
    await expect(answer).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(day);
    await expect(selection).resolves.toBeUndefined();
    expect(service.respondInteraction({ id: select.id, value: 'Allow' })).toBe(false);
    expect(pending()).toEqual([]);
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(false);
  });

  it("denies Pi requests created with no browser but keeps an existing request until its own deadline", async () => {
    vi.useFakeTimers();
    let clients = 1;
    const { service, fixture, initial } = await fixtureService({ clientCount: () => clients });
    const ui = fixture.extensionOptions.uiContext;
    const timedOut = ui.confirm("Timed", "Wait", { timeout: 10 });
    const [pending] = service.interactions(initial.sessionId);
    clients = 0;
    await expect(ui.confirm("Disconnected", "No viewer")).resolves.toBe(false);
    await expect(ui.select("Permission", ["Allow", "Deny"], { blockedKind: "permission" })).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(9);
    expect(service.interactions(initial.sessionId)).toEqual([pending]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(timedOut).resolves.toBe(false);
    expect(service.interactions(initial.sessionId)).toEqual([]);
    expect(service.respondInteraction({ id: pending.id, confirmed: true })).toBe(false);
  });

  it("carries unknown harness events through the service and host wire unchanged", async () => {
    const { service, initial } = await fixtureService();
    const activity = new SessionActivity((path) => service.sessionForPath(path));
    const wire: any[] = [];
    const handler = createHostSessionEventHandler({
      sessionForId: (id) => service.sessionForId(id),
      projectState: (value) => service.projectState(value),
      webUiEntries: (value) => service.webUiEntries(value),
      sessionActivity: activity,
      broadcast: (value) => wire.push(value),
      markSessionUnreadCompleted: () => undefined,
    });
    handler({
      type: "agent", sessionId: initial.sessionId, sessionFile: initial.sessionFile,
      event: { type: "harness_event", harness: "future", payload: { type: "new_event", value: 1 } },
    });
    expect(wire[0]).toEqual({
      type: "agent_event", sessionId: initial.sessionId, sessionFile: initial.sessionFile,
      event: { type: "harness_event", harness: "future", payload: { type: "new_event", value: 1 } },
    });
    expect(wire[1]).toMatchObject({ type: "session_runtime_changed", sessionId: initial.sessionId });
  });

  it("replays the recorded pi 0.84 event fixture through the service/host wire boundary", async () => {
    const { service, initial } = await fixtureService();
    const activity = new SessionActivity((path) => service.sessionForPath(path));
    const wire: any[] = [];
    const handler = createHostSessionEventHandler({
      sessionForId: (id) => service.sessionForId(id), projectState: (value) => service.projectState(value),
      webUiEntries: (value) => service.webUiEntries(value), sessionActivity: activity,
      broadcast: (value) => wire.push(value), markSessionUnreadCompleted: () => undefined,
    });
    const mapped = pi087Events.map(mapPiEvent).filter((item) => item.kind === "event");
    for (const item of mapped) {
      if (item.kind === "event") handler({ type: "agent", sessionId: initial.sessionId, sessionFile: initial.sessionFile, event: item.event });
    }
    expect(wire.filter((event) => event.type === "agent_event")).toHaveLength(mapped.length);
    expect(wire.find((event) => event.type === "agent_event" && event.event.type === "message_update")?.event).not.toHaveProperty("assistantMessageEvent.partial");
    for (let index = 0; index < wire.length; index += 1) {
      if (wire[index]?.type === "agent_event") expect(wire[index + 1]?.type).toBe("session_runtime_changed");
    }
  });

  it("marks unread and sends exactly one notification from the same final completion transition", async () => {
    const { service, initial } = await fixtureService();
    const activity = new SessionActivity((path) => service.sessionForPath(path));
    const transitions: string[] = [];
    const handler = createHostSessionEventHandler({
      sessionForId: (id) => service.sessionForId(id),
      projectState: (value) => service.projectState(value),
      webUiEntries: (value) => service.webUiEntries(value),
      sessionActivity: activity,
      broadcast: () => undefined,
      markSessionUnreadCompleted: () => transitions.push("unread"),
      notifySessionCompleted: () => transitions.push("notification"),
    });
    activity.ensureStarted(initial);
    const completed: SessionServiceEvent = {
      type: "runtime",
      action: "completed",
      sessionId: initial.sessionId,
      sessionFile: initial.sessionFile,
    };

    handler(completed);
    handler(completed);

    expect(transitions).toEqual(["unread", "notification"]);
    expect(activity.hasStarted(initial.sessionFile)).toBe(false);
  });

  it("clears aborted work without marking unread or sending completion push", async () => {
    const { service, initial } = await fixtureService();
    const activity = new SessionActivity((path) => service.sessionForPath(path));
    const transitions: string[] = [];
    const handler = createHostSessionEventHandler({
      sessionForId: (id) => service.sessionForId(id), projectState: (value) => service.projectState(value),
      webUiEntries: (value) => service.webUiEntries(value), sessionActivity: activity, broadcast: () => undefined,
      markSessionUnreadCompleted: () => transitions.push("unread"), notifySessionCompleted: () => transitions.push("notification"),
    });
    activity.ensureStarted(initial);
    handler({ type: "runtime", action: "completed", sessionId: initial.sessionId, sessionFile: initial.sessionFile, aborted: true });
    expect(transitions).toEqual([]);
    expect(activity.hasStarted(initial.sessionFile)).toBe(false);
  });

  it("propagates WebSocket open failures but keeps unknown-ID fallback eligible", async () => {
    const { initial } = await fixtureService();
    await expect(resolveWebSocketHelloSession("unknown", initial, async () => undefined)).resolves.toBeUndefined();
    await expect(resolveWebSocketHelloSession("corrupt", initial, async () => { throw new Error("corrupt session"); })).rejects.toThrow("corrupt session");
  });

  it("decorates ID-less tool calls by their matching content position", () => {
    const activity = new SessionActivity(() => undefined);
    const sessionFile = "/tmp/id-less.jsonl";
    activity.enrichEvent({ sessionFile, sessionId: "id-less" } as PiWebSession, { type: "tool_execution_start", toolName: "read", startedAt: "2026-03-01T00:00:00.000Z" });
    const messages: MessageDto[] = [{
      role: "assistant",
      isError: false,
      toolCalls: [{ toolName: "read", args: {} }],
      raw: { role: "assistant", content: [{ type: "toolCall", toolName: "read", arguments: {} }] },
    }];
    expect(decorateHostMessages(messages, sessionFile, activity)[0].toolCalls).toEqual([
      { toolName: "read", args: {}, startedAt: "2026-03-01T00:00:00.000Z" },
    ]);
  });
});

describe("LocalSessionService standalone lifecycle", () => {
  it("keeps agent_end running and uses agent_settled as the idle boundary", async () => {
    const { service, fixture, initial } = await fixtureService();
    const activity = new SessionActivity(
      (path) => service.sessionForPath(path),
      (path) => service.hasActiveWorkForPath(path),
      (path) => service.hasActiveRetryForPath(path),
    );
    initial.isStreaming = true;
    fixture.emit({ type: "agent_start" });
    fixture.emit({ type: "agent_end", messages: [], willRetry: false });
    expect(activity.runtimeForEvent(initial.sessionFile, { type: "agent_end", willRetry: false })).toMatchObject({ isRunning: true });

    initial.isStreaming = false;
    fixture.emit({ type: "agent_settled" });
    expect(activity.runtimeForEvent(initial.sessionFile, { type: "agent_settled" })).toMatchObject({ isRunning: false });
  });

  it("reports a gated retry as running, rejects a concurrent retry, and settles once", async () => {
    const { service, initial } = await fixtureService();
    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((resolve) => { releaseRetry = resolve; });
    initial.retryFromFailure = vi.fn(() => retryGate);
    const activity = new SessionActivity(
      (path) => service.sessionForPath(path),
      (path) => service.hasActiveWorkForPath(path),
      (path) => service.hasActiveRetryForPath(path),
    );
    const events: SessionServiceEvent[] = [];
    service.subscribe((event) => events.push(event));

    await service.retry(initial.sessionId);
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(true);
    expect(activity.runtimeForPath(initial.sessionFile)).toMatchObject({ isRunning: true, isStreaming: false });
    expect(activity.runtimeForEvent(initial.sessionFile, { type: "agent_end" })).toMatchObject({ isRunning: true });
    await expect(service.retry(initial.sessionId)).rejects.toMatchObject({ status: 409 });
    expect(initial.retryFromFailure).toHaveBeenCalledTimes(1);

    releaseRetry();
    await vi.waitFor(() => expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(false));
    expect(activity.runtimeForPath(initial.sessionFile)).toMatchObject({ isRunning: false });
    expect(events.filter((event) => event.type === "runtime" && event.action === "completed")).toHaveLength(1);
  });

  it("honors viewer and work leases through their grace timers", async () => {
    vi.stubEnv("PI_WEB_SESSION_IDLE_GRACE_MS", "30");
    vi.stubEnv("PI_WEB_VIEWER_LEASE_GRACE_MS", "20");
    const { service } = await fixtureService();
    vi.useFakeTimers();

    const viewed = await service.create(undefined);
    service.acquireViewer(viewed.sessionId, "viewer");
    await vi.advanceTimersByTimeAsync(19);
    expect(service.lifecycleSnapshot().viewerLeases).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.lifecycleSnapshot().viewerLeases).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30);
    expect(service.sessionForId(viewed.sessionId)).toBeUndefined();

    const working = await service.create(undefined);
    await service.navigate(working.sessionId, "result", {});
    await vi.advanceTimersByTimeAsync(29);
    expect(service.sessionForId(working.sessionId)).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(service.sessionForId(working.sessionId)).toBeUndefined();
  });

  it("exposes per-lease diagnostics and warns without expiring long work", async () => {
    vi.stubEnv("PI_WEB_WORK_LEASE_WATCHDOG_MS", "20");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { service, initial } = await fixtureService();
    let finishNavigate!: () => void;
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    initial.navigateTree = () => { markEntered(); return new Promise((resolve) => { finishNavigate = () => resolve({ cancelled: false }); }); };
    vi.useFakeTimers();

    const navigation = service.navigate(initial.sessionId, "result", {});
    await entered;
    expect(service.lifecycleSnapshot().liveSessions[0]).toMatchObject({
      workLeases: 1,
      retryLeases: 0,
      leases: [{ label: "navigate", kind: "general", heldForMs: 0 }],
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(warn).toHaveBeenCalledWith("Session work lease watchdog: lease remains active", expect.objectContaining({ label: "navigate", heldForMs: 20 }));
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(true);

    finishNavigate();
    await navigation;
    expect(service.lifecycleSnapshot().liveSessions[0]?.leases).toEqual([]);
    warn.mockRestore();
  });

  it("lets Stop recover a visible gated lease while ignoring its late scoped release", async () => {
    const { service, initial } = await fixtureService();
    let finishNavigate!: () => void;
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    initial.navigateTree = () => { markEntered(); return new Promise((resolve) => { finishNavigate = () => resolve({ cancelled: false }); }); };
    const events: SessionServiceEvent[] = [];
    service.subscribe((event) => events.push(event));

    const navigation = service.navigate(initial.sessionId, "result", {});
    await entered;
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(true);
    await service.abort(initial.sessionId);
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(false);
    const changedAfterAbort = events.filter((event) => event.type === "runtime" && event.action === "changed").length;

    finishNavigate();
    await navigation;
    expect(service.hasActiveWorkForPath(initial.sessionFile)).toBe(false);
    expect(events.filter((event) => event.type === "runtime" && event.action === "changed")).toHaveLength(changedAfterAbort);
  });

  it("orders viewer acquisitions per client and retains legacy acquisitions", async () => {
    const { service, initial } = await fixtureService();
    const second = await service.create(undefined);
    expect(service.viewerSession("client")).toBeNull();
    service.acquireViewer(initial.sessionId, "client", 20);
    expect(service.viewerSession("client")).toEqual({ id: initial.sessionId, title: expect.any(String), since: expect.any(Number) });
    const connection = service.connectViewer("client")!;
    const snapshot = () => service.lifecycleSnapshot().liveSessions;
    service.acquireViewer(second.sessionId, "client", 19);
    expect(snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: initial.sessionId, viewerLeases: 1 }),
      expect.objectContaining({ sessionId: second.sessionId, viewerLeases: 0 }),
    ]));
    service.acquireViewer(second.sessionId, "client", 21);
    expect(service.viewerSession("client")?.id).toBe(second.sessionId);
    expect(snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: initial.sessionId, viewerLeases: 0 }),
      expect.objectContaining({ sessionId: second.sessionId, viewerLeases: 1 }),
    ]));
    service.acquireViewer(initial.sessionId, "other-client", 0);
    expect(snapshot().find((entry) => entry.sessionId === initial.sessionId)?.viewerLeases).toBe(1);
    service.acquireViewer(initial.sessionId, "client");
    service.acquireViewer(second.sessionId, "client", 20);
    expect(snapshot().find((entry) => entry.sessionId === initial.sessionId)?.viewerLeases).toBe(2);
    service.disconnectViewer(connection);
    service.releaseViewer("other-client");
    expect(service.viewerSession("client")).toBeNull();
    expect(service.viewerSession("other-client")).toBeNull();
  });

  it("does not let an obsolete acquisition extend the viewer release timer", async () => {
    vi.stubEnv("PI_WEB_VIEWER_LEASE_GRACE_MS", "100");
    const { service, initial } = await fixtureService();
    vi.useFakeTimers();
    service.acquireViewer(initial.sessionId, "client", 2);
    await vi.advanceTimersByTimeAsync(75);
    service.acquireViewer(initial.sessionId, "client", 1);
    await vi.advanceTimersByTimeAsync(25);
    expect(service.lifecycleSnapshot().viewerLeases).toEqual([]);
    await service.disposeAll("reset");
  });

  it("does not let a stale socket release a replacement viewer lease", async () => {
    const { service, cwd } = await fixtureService();
    const first = await service.create(undefined);
    service.acquireViewer(first.sessionId, "client");
    const staleConnection = service.connectViewer("client")!;

    await service.disposeAll("reset");
    const replacement = fixtureSession(cwd, "replacement").session;
    service.setCurrentSession(replacement);
    service.acquireViewer(replacement.sessionId, "client");
    const activeConnection = service.connectViewer("client")!;

    service.disconnectViewer(staleConnection);
    expect(service.lifecycleSnapshot().viewerLeases).toEqual([
      expect.objectContaining({ clientId: "client", sockets: 1 }),
    ]);
    expect(service.lifecycleSnapshot().liveSessions).toEqual([
      expect.objectContaining({ sessionId: "replacement", viewerLeases: 1 }),
    ]);
    service.disconnectViewer(activeConnection);
  });

  it("isolates concurrent disposal and disposes each runtime once", async () => {
    const { service, initial, fixture } = await fixtureService();
    let releaseShutdown!: () => void;
    const shutdown = new Promise<void>((resolve) => { releaseShutdown = resolve; });
    const emit = vi.fn(() => shutdown);
    initial.extensionRunner = { hasHandlers: () => true, emit } as any;

    const first = service.disposeAll("reset");
    const second = service.disposeAll("reset");
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
    releaseShutdown();
    await Promise.all([first, second]);
    expect(fixture.disposeCalls).toBe(1);
  });

  it("resets mock lifecycle state, leases, and registrations standalone", async () => {
    const { service, initial, fixture, cwd } = await fixtureService({ isMock: true });
    service.acquireViewer(initial.sessionId, "mock-client");
    service.connectViewer("mock-client");
    const replacementFixture = fixtureSession(cwd, "mock-reset");

    await service.resetWith(replacementFixture.session);

    expect(fixture.disposeCalls).toBe(1);
    expect(service.sessionForId(initial.sessionId)).toBeUndefined();
    expect(service.sessionForId("mock-reset")).toBe(replacementFixture.session);
    expect(service.lifecycleSnapshot().viewerLeases).toEqual([]);
  });

  it("reads cold exact entries without opening another runtime and labels an archive tail", async () => {
    let coldPath = "";
    const { service, initial, cwd, creates } = await fixtureService({
      list: async () => coldPath ? [{
        id: "cold-session", path: coldPath, cwd, name: "", firstMessage: "root", allMessagesText: "root",
        created: new Date("2026-01-01T00:00:00Z"), modified: new Date("2026-01-01T00:00:00Z"), messageCount: 200,
      }] : [],
    });
    coldPath = join(cwd, "cold-session.jsonl");
    const records = [
      { type: "session", version: 3, id: "cold-session", cwd },
      { type: "message", id: "root", parentId: null, message: { role: "user", content: "root" } },
      { type: "message", id: "old", parentId: "root", message: { role: "assistant", content: "old branch " + "x".repeat(7_000) } },
      { type: "message", id: "active", parentId: "root", message: { role: "assistant", content: "active branch" } },
      ...Array.from({ length: 197 }, (_, index) => ({
        type: "message", id: `tail-${index}`, parentId: index ? `tail-${index - 1}` : "active",
        message: { role: "assistant", content: `tail ${index}` },
      })),
    ];
    const original = records.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    await writeFile(coldPath, original);

    const live = await service.readSession({ sessionId: initial.sessionId }, 20);
    expect(live).toMatchObject({ source: "active branch", entries: expect.arrayContaining([expect.objectContaining({ entryId: "result", text: expect.stringContaining("✓ read: ok") })]) });
    expect(live.entries[0]?.text).toContain("→ read(path: secret)");

    const exact = await service.readSession({ sessionId: "cold-session", entryId: "old" }, 200);
    expect(exact).toMatchObject({ source: "saved history (may include alternate branches)", entries: [expect.objectContaining({ entryId: "old" })], truncated: true });
    expect(exact.entries[0]?.text).toMatch(/…$/);

    const tail = await service.readSession({ sessionId: "cold-session" }, 200);
    expect(tail.source).toBe("saved history (may include alternate branches)");
    expect(tail.truncated).toBe(true);
    expect(tail.entries).toHaveLength(200);
    expect(tail.entries.map((entry) => entry.entryId)).toEqual(["root", "old", "active", ...Array.from({ length: 197 }, (_, index) => `tail-${index}`)]);
    expect(creates).toHaveLength(1);
    expect(await readFile(coldPath, "utf8")).toBe(original);
  });

  it("captures operation paths and clears both registration and current paths on shutdown", async () => {
    const { service, initial } = await fixtureService();
    const activity = new SessionActivity((path) => service.sessionForPath(path));
    const wire: unknown[] = [];
    service.subscribe(createHostSessionEventHandler({
      sessionForId: (id) => service.sessionForId(id),
      projectState: (value) => service.projectState(value),
      webUiEntries: (value) => service.webUiEntries(value),
      sessionActivity: activity,
      broadcast: (value) => wire.push(value),
      markSessionUnreadCompleted: () => undefined,
    }));

    let finishPrompt!: () => void;
    initial.prompt = () => new Promise<void>((resolve) => { finishPrompt = resolve; });
    const events: SessionServiceEvent[] = [];
    service.subscribe((event) => events.push(event));
    const originalFile = initial.sessionFile;
    await service.prompt(initial.sessionId, { message: "move", mode: "steer", images: [] });
    const movedFile = join(originalFile, "moved.jsonl");
    initial.sessionFile = movedFile;
    finishPrompt();
    await vi.waitFor(() => expect(events.some((event) => event.type === "runtime" && event.action === "completed")).toBe(true));
    expect(events).toContainEqual(expect.objectContaining({
      type: "runtime", action: "completed", sessionFile: movedFile, activitySessionFile: originalFile,
    }));

    activity.noteEvent(originalFile, { type: "agent_start", startedAt: "2026-04-01T00:00:00.000Z" });
    activity.noteEvent(movedFile, { type: "agent_start", startedAt: "2026-04-01T00:00:00.000Z" });
    await service.disposeAll("reset");
    expect(activity.hasStarted(originalFile)).toBe(false);
    expect(activity.hasStarted(movedFile)).toBe(false);
  });
});

describe("session route boundary", () => {
  it("does not access PiWebSession members directly in HTTP route bodies", async () => {
    const source = await readFile(new URL("../server.ts", import.meta.url), "utf8");
    const routes = source.slice(source.indexOf("const server = createServer"));
    expect(routes).not.toContain("targetSession.");
  });

  it("keeps navigation lease finalization inside the service and exposes lifecycle diagnostics", async () => {
    const source = await readFile(new URL("../server.ts", import.meta.url), "utf8");
    const start = source.indexOf('url.pathname === "/api/session/tree/navigate"');
    const route = source.slice(start, source.indexOf('url.pathname === "/api/session/tree/abort-summary"', start));
    expect(route).toContain("sessionService.navigate");
    expect(route).not.toContain("finish");
    expect(source).toContain('url.pathname === "/api/session/lifecycle"');
    expect(source).toContain("sessionService.lifecycleSnapshot()");
    expect(route).not.toContain("setTimeout");
  });
});
