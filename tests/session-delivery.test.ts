import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalSessionService, type LocalSessionServiceDependencies } from "../server/session/service.js";
import type { PiWebSession } from "../server/types.js";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { parseAttachmentMarkup } from "../server/shared/attachments.js";
import { referenceTranscriptImages } from "../server/session/transcriptImages.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllEnvs(); });
async function fixture(timeout?: number, createRaw?: (cwd: string) => Promise<PiWebSession>) {
  if (timeout !== undefined) vi.stubEnv("PI_WEB_OPERATION_SETTLE_TIMEOUT_MS", String(timeout));
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-admission-"));
  await writeFile(join(cwd, "parent.jsonl"), `${JSON.stringify({ type: "session", id: "parent", version: 3 })}\n`);
  const model = { provider: "test", id: "model" };
  let listener: ((event: unknown) => void) | undefined;
  let raw = {
    sessionId: "parent", sessionFile: join(cwd, "parent.jsonl"), isStreaming: false,
    model, thinkingLevel: "off", systemPrompt: "", messages: [], agent: { state: { messages: [] } },
    sessionManager: { getCwd: () => cwd, buildSessionContext: () => ({ messages: [] }), getBranch: () => [], getSessionName: () => "Parent" },
    modelRuntime: { getAvailableSnapshot: () => [model], getModel: () => model },
    getAvailableThinkingLevels: () => ["off"], getSessionStats: () => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 }), setModel: vi.fn(async () => {}), setThinkingLevel: () => {}, setSessionName: vi.fn(),
    prompt: vi.fn(async (_text, options) => { options?.preflightResult?.("started"); }),
    abort: vi.fn(async () => {}), subscribe: (callback: (event: unknown) => void) => { listener = callback; return () => { listener = undefined; }; },
    navigateTree: vi.fn(async () => ({ cancelled: false })),
  } as unknown as PiWebSession;
  if (createRaw) raw = await createRaw(cwd);
  const service = new LocalSessionService({
    modelRuntime: {} as LocalSessionServiceDependencies["modelRuntime"],
    sessionFactory: { create: async () => ({ session: raw }), list: async () => [] },
    additionalExtensionPaths: () => [],
    sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
    globalCwd: () => cwd, clientCount: () => 0,
  });
  await service.initialize();
  cleanups.push(async () => { await service.disposeAll(); await rm(cwd, { recursive: true, force: true }); });
  return { raw, service, emit: (event: unknown) => listener?.(event) };
}
const prompt = { message: "Inspect workspace", mode: "steer", attachments: [], waitFor: "admission" as const };

describe("generic prompt admission and settled interruption", () => {
  it("confirms preflight, not whole-run completion, without decorating text", async () => {
    const { raw, service } = await fixture();
    let admit!: () => void; let finish!: () => void;
    raw.prompt = vi.fn((_text, options) => new Promise<void>(resolve => {
      admit = () => options?.preflightResult?.("started"); finish = resolve;
    }));
    let settled = false;
    const request = service.prompt(raw.sessionId, prompt).then(result => { settled = true; return result; });
    await vi.waitFor(() => expect(raw.prompt).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    expect(vi.mocked(raw.prompt).mock.calls[0][0]).toBe(prompt.message);
    admit();
    expect(await request).toEqual({ sessionId: "parent", admission: "confirmed" });
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(true);
    finish();
    await vi.waitFor(() => expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false));
  });

  it.each(["compaction in progress", "no model available"])("propagates preflight rejection: %s", async error => {
    const { raw, service } = await fixture();
    raw.prompt = vi.fn(async () => { throw new Error(error); });
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toThrow(error);
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false);
  });

  it("reports a prompt the SDK turned down after the request was answered, but not a failed run", async () => {
    const { raw, service } = await fixture();
    const onRejected = vi.fn();
    const { waitFor: _waitFor, ...browserPrompt } = { ...prompt, onRejected };
    raw.prompt = vi.fn(async (_text, options) => { options?.preflightResult?.("started"); throw new Error("provider failed"); });
    await expect(service.prompt(raw.sessionId, browserPrompt)).resolves.toEqual({ sessionId: "parent" });
    await vi.waitFor(() => expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false));
    expect(onRejected).not.toHaveBeenCalled();

    raw.prompt = vi.fn(async () => { throw new Error("no model available"); });
    await expect(service.prompt(raw.sessionId, browserPrompt)).resolves.toEqual({ sessionId: "parent" });
    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
  });

  it("does not fabricate admission if a prompt settles without the SDK callback", async () => {
    const { raw, service } = await fixture();
    raw.prompt = vi.fn(async () => {});
    await expect(service.prompt(raw.sessionId, prompt)).resolves.toEqual({ sessionId: "parent", admission: "unknown" });
  });

  it("stops a run the SDK starts late, after Stop and an unknown receipt", async () => {
    const { raw, service } = await fixture();
    let late!: () => void;
    raw.prompt = vi.fn(async (_text, options) => { late = () => options?.preflightResult?.("started"); });
    await expect(service.prompt(raw.sessionId, prompt)).resolves.toEqual({ sessionId: "parent", admission: "unknown" });
    await service.abort(raw.sessionId, "idle");
    const stops = vi.mocked(raw.abort).mock.calls.length;
    // The SDK reports a start outside its cleanup: throwing would leave it busy for good.
    expect(late).not.toThrow();
    expect(raw.abort).toHaveBeenCalledTimes(stops + 1);
    raw.prompt = vi.fn(async (_text, options) => { options?.preflightResult?.("started"); });
    await expect(service.prompt(raw.sessionId, prompt)).resolves.toEqual({ sessionId: "parent", admission: "confirmed" });
  });

  it("rejects with an SDK error that precedes any reported disposition", async () => {
    const { raw, service } = await fixture();
    raw.prompt = vi.fn(async () => { throw new Error("SDK rejected the prompt"); });
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toThrow("SDK rejected the prompt");
  });

  it("still reports nonqueued SDK errors and removes their optimistic correlation", async () => {
    const { raw, service, emit } = await fixture();
    const events: unknown[] = [];
    service.subscribe(event => events.push(event));
    raw.prompt = vi.fn(async () => { throw new Error("real SDK failure"); });
    await expect(service.prompt(raw.sessionId, { ...prompt, clientMessageId: "failed-cid", sourceClientId: "browser-source" })).rejects.toThrow("real SDK failure");
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "error", clientMessageId: "failed-cid", error: "real SDK failure" })));
    raw.prompt = vi.fn(async (_text, options) => { options?.preflightResult?.("started"); });
    await service.prompt(raw.sessionId, { ...prompt, clientMessageId: "next-cid", sourceClientId: "browser-source" });
    emit({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "next prompt" }] } });
    expect(events).toContainEqual(expect.objectContaining({ type: "agent", clientMessageId: "next-cid" }));
    expect(events.filter((event: any) => event.type === "agent" && event.clientMessageId === "failed-cid")).toEqual([]);
  });

  it("keeps late preflight owned after Stop, while metadata/shell/compact retain baseline behavior", async () => {
    const { raw, service } = await fixture();
    let admit!: () => void;
    const run = vi.fn();
    raw.prompt = vi.fn((_text, options) => new Promise<void>((resolve, reject) => {
      admit = () => { try { options?.preflightResult?.("started"); run(); resolve(); } catch (error) { reject(error); } };
    }));
    const admitted = expect(service.prompt(raw.sessionId, prompt)).resolves.toMatchObject({ admission: "confirmed" });
    await vi.waitFor(() => expect(raw.prompt).toHaveBeenCalledOnce());
    await service.abort(raw.sessionId);
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false);
    await service.rename(raw.sessionId, "Renamed");
    await service.setModel(raw.sessionId, "test", "model");
    raw.executeBash = vi.fn(async () => ({ output: "ok", exitCode: 0, cancelled: false, truncated: false }));
    await expect(service.executeShell(raw.sessionId, "true", false)).resolves.toMatchObject({ output: "ok" });
    raw.compact = vi.fn(async () => {});
    await service.executeCommand(raw.sessionId, "/compact");
    expect(raw.compact).toHaveBeenCalledOnce();
    let idle = false;
    const stopped = service.abort(raw.sessionId, "idle").then(result => { idle = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(idle).toBe(false); // raw idle is not pending-host-call settlement
    const stops = vi.mocked(raw.abort).mock.calls.length;
    admit(); await admitted;
    // The SDK owns the run by now, so it is stopped through the SDK, not by throwing.
    expect(raw.abort).toHaveBeenCalledTimes(stops + 1);
    expect(raw.abort.mock.invocationCallOrder.at(-1)).toBeLessThan(run.mock.invocationCallOrder[0]);
    expect(await stopped).toEqual({ sessionId: "parent", idle: true, pendingMessageCount: null });
  });

  it("retains pending ownership after an idle timeout; never clears human steering", async () => {
    const { raw, service } = await fixture(10);
    let finish!: () => void;
    raw.clearQueue = vi.fn();
    raw.prompt = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    await service.prompt(raw.sessionId, { ...prompt, waitFor: undefined });
    await expect(service.abort(raw.sessionId, "idle")).rejects.toMatchObject({ status: 503 });
    raw.prompt = vi.fn(async (_text, options) => { options?.preflightResult?.("started"); });
    await expect(service.prompt(raw.sessionId, prompt)).resolves.toMatchObject({ admission: "confirmed" });
    expect(raw.clearQueue).not.toHaveBeenCalled();
    finish();
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true });
  });

  it("preserves a steer queued after Stop and lets an ordinary prompt consume it", async () => {
    const { raw, service } = await fixture();
    raw.isStreaming = true; raw.pendingMessageCount = 0;
    const userQueue: string[] = [];
    raw.clearQueue = vi.fn();
    let admit!: () => void;
    raw.prompt = vi.fn((_text, options) => new Promise<void>((resolve, reject) => {
      admit = () => { try { options?.preflightResult?.("queued"); resolve(); } catch (error) { reject(error); } };
    }));
    const receipt = service.prompt(raw.sessionId, prompt);
    await vi.waitFor(() => expect(raw.prompt).toHaveBeenCalledOnce());
    await service.abort(raw.sessionId);
    // SDK ordering: input handlers return while still streaming, queue mutation
    // occurs BEFORE preflightResult. Stop's initial clear has already happened.
    userQueue.push("human steer"); raw.pendingMessageCount = 1;
    admit();
    expect(await receipt).toMatchObject({ admission: "unknown" });
    raw.isStreaming = false;
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true, pendingMessageCount: 1 });
    await expect(service.navigate(raw.sessionId, "earlier", {})).resolves.toMatchObject({ cancelled: false });
    await expect(service.reloadExtensions(raw.sessionId)).rejects.toMatchObject({ status: 404 }); // baseline: fixture has no loader
    raw.agent.state.messages.push({ role: "assistant", content: [], stopReason: "error", errorMessage: "controlled failure" });
    raw.retryFromFailure = vi.fn(async () => {});
    await expect(service.retry(raw.sessionId)).resolves.toEqual({ sessionId: "parent" });
    await vi.waitFor(() => expect(raw.retryFromFailure).toHaveBeenCalledOnce());
    raw.prompt = vi.fn(async (_text, options) => {
      options?.preflightResult?.("started");
      expect(userQueue.shift()).toBe("human steer"); raw.pendingMessageCount = 0;
    });
    await expect(service.prompt(raw.sessionId, { ...prompt, waitFor: undefined })).resolves.toEqual({ sessionId: "parent" });
    expect(raw.clearQueue).not.toHaveBeenCalled();
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true, pendingMessageCount: 0 });
  });

  it("disposes without implicit abort or waiting for pending host preflight (main behavior)", async () => {
    const { raw, service } = await fixture(10);
    let finish!: () => void;
    raw.prompt = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const disposed = vi.fn(); Object.assign(raw, { dispose: disposed });
    await service.prompt(raw.sessionId, { ...prompt, waitFor: undefined });
    await service.disposeAll();
    expect(disposed).toHaveBeenCalledOnce();
    expect(raw.abort).not.toHaveBeenCalled();
    finish();
  });

  it("allows independent prompting after admitted Stop without abandoning the old host call", async () => {
    const { raw, service } = await fixture();
    let finish!: () => void; let first = true;
    raw.prompt = vi.fn((_text, options) => {
      options?.preflightResult?.("started");
      if (!first) return Promise.resolve();
      first = false;
      return new Promise<void>(resolve => { finish = resolve; });
    });
    await service.prompt(raw.sessionId, prompt);
    await service.abort(raw.sessionId);
    await expect(service.prompt(raw.sessionId, prompt)).resolves.toMatchObject({ admission: "confirmed" });
    await expect(service.navigate(raw.sessionId, "earlier", {})).resolves.toMatchObject({ cancelled: false });
    finish();
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true });
  });

  it.each(["steer", "followUp"])("treats streaming %s admission as queue acceptance only", async mode => {
    const { raw, service } = await fixture(); raw.isStreaming = true;
    expect(await service.prompt(raw.sessionId, { ...prompt, mode })).toMatchObject({ admission: "confirmed" });
    expect(vi.mocked(raw.prompt).mock.calls[0][1]).toMatchObject({ streamingBehavior: mode });
    expect(raw.agent.state.messages).toEqual([]);
  });

  it.each(["/my-command foo", "/template\targs", " /unknown literal "])("leaves SDK command/literal policy alone: %s", async message => {
    const { raw, service } = await fixture();
    raw.extensionRunner = { getRegisteredCommands: () => { throw new Error("must not parse commands here"); } };
    await service.prompt(raw.sessionId, { ...prompt, message });
    expect(vi.mocked(raw.prompt).mock.calls[0][0]).toBe(message);
  });

  it("preserves shell lease and Stop behavior (no abortBash)", async () => {
    const { raw, service } = await fixture();
    let finish!: () => void;
    const abortBash = vi.fn(); Object.assign(raw, { abortBash });
    raw.executeBash = vi.fn(() => new Promise(resolve => { finish = () => resolve({ output: "", exitCode: 0, cancelled: false, truncated: false }); }));
    const shell = service.executeShell(raw.sessionId, "sleep 1", false);
    await vi.waitFor(() => expect(raw.executeBash).toHaveBeenCalledOnce());
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false);
    await service.abort(raw.sessionId, "idle");
    expect(abortBash).not.toHaveBeenCalled();
    finish(); await shell;
  });

  it("stops a real SDK prompt delayed in public auth preflight after Stop, before any provider request", async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const providerRun = vi.fn((_model: unknown, _context: unknown, options?: { signal?: AbortSignal }) => {
      if (!options?.signal?.aborted) throw new Error("must not start provider");
      throw new Error("stopped before the request");
    });
    const { raw, service } = await fixture(undefined, async cwd => {
      const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
      await resourceLoader.reload();
      const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
      await modelRuntime.setRuntimeApiKey("openai", "offline-test-key");
      const model = modelRuntime.getAvailableSnapshot().find(model => model.provider === "openai");
      expect(model).toBeDefined();
      const auth = await modelRuntime.checkAuth("openai");
      vi.spyOn(modelRuntime, "hasConfiguredAuth").mockReturnValue(false);
      vi.spyOn(modelRuntime, "checkAuth").mockImplementation(async () => { entered(); await gate; return auth; });
      const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(join(cwd, "parent.jsonl")), resourceLoader });
      session.agent.streamFunction = providerRun;
      return session as unknown as PiWebSession;
    });
    const admitted = expect(service.prompt(raw.sessionId, prompt)).resolves.toMatchObject({ admission: "confirmed" });
    await checking;
    expect(raw.isIdle).toBe(true);
    const stopped = service.abort(raw.sessionId, "idle");
    await new Promise(resolve => setTimeout(resolve, 10));
    release();
    await admitted;
    expect(await stopped).toMatchObject({ idle: true });
    // The SDK starts the run it has already accepted and ends it at once:
    // the provider only ever sees an aborted signal, and the session is free.
    expect(raw.isIdle).toBe(true);
    expect(providerRun.mock.calls.every(([, , options]) => options?.signal?.aborted)).toBe(true);
    const messages = (raw.sessionManager.getBranch?.() ?? []).map((entry: any) => entry.message).filter(Boolean);
    expect(messages.filter((message: any) => message.role === "user")).toHaveLength(1);
    expect(messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
    await expect(service.prompt(raw.sessionId, { ...prompt, waitFor: undefined })).resolves.toEqual({ sessionId: "parent" });
  });

  it.each(["prompt", "retry"])("preserves a real SDK steer queued after Stop for a later %s without a false client error", async next => {
    let entered!: () => void; let release!: () => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const stream = createAssistantMessageEventStream();
    let complete!: () => void;
    let runs = 0;
    const { raw, service } = await fixture(undefined, async cwd => {
      const resourceLoader = new DefaultResourceLoader({
        cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        extensionFactories: [pi => { pi.on("input", async event => {
          if (event.text === "queued steer") { entered(); await gate; }
          return { action: "continue" };
        }); }],
      });
      await resourceLoader.reload();
      const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
      await modelRuntime.setRuntimeApiKey("openai", "offline-test-key");
      const model = modelRuntime.getAvailableSnapshot().find(model => model.provider === "openai")!;
      const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(join(cwd, "parent.jsonl")), resourceLoader });
      session.agent.streamFunction = () => {
        runs++;
        const result = runs === 1 ? stream : createAssistantMessageEventStream();
        const message: AssistantMessage = {
          role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
          stopReason: runs === 1 ? "aborted" : "stop", timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        };
        if (runs === 1) complete = () => { result.push({ type: "error", reason: "aborted", error: message }); };
        else result.push({ type: "done", reason: "stop", message });
        return result;
      };
      return session as unknown as PiWebSession;
    });
    const events: unknown[] = [];
    service.subscribe(event => events.push(event));
    await service.prompt(raw.sessionId, prompt);
    await vi.waitFor(() => expect(runs).toBe(1));
    const receipt = service.prompt(raw.sessionId, { ...prompt, message: "queued steer", clientMessageId: "queued-cid", sourceClientId: "browser-source" });
    await checking;
    await service.abort(raw.sessionId); // SDK abort remains pending on our controlled stream
    expect(raw.isStreaming).toBe(true);
    release();
    expect(await receipt).toMatchObject({ admission: "unknown" });
    expect(raw.pendingMessageCount).toBe(1);
    complete();
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true, pendingMessageCount: 1 });
    if (next === "retry") await service.retry(raw.sessionId);
    else await service.prompt(raw.sessionId, { ...prompt, message: "ordinary next prompt", waitFor: undefined });
    await vi.waitFor(() => expect(raw.pendingMessageCount).toBe(0));
    await service.abort(raw.sessionId, "idle");
    expect(raw.sessionManager.getBranch?.().some((entry: any) => entry.message?.role === "user" && JSON.stringify(entry.message).includes("queued steer"))).toBe(true);
    expect(events.filter((event: any) => event.type === "error" && event.clientMessageId === "queued-cid")).toEqual([]);
    const correlated = events.filter((event: any) => event.type === "agent" && event.clientMessageId === "queued-cid");
    expect(correlated).toHaveLength(1);
    expect(correlated[0]).toMatchObject({ sourceClientId: "browser-source" });
    // Retry introduces no newer user entry, so the retained correlation matches
    // the actual steer. Ordinary prompt attribution still uses baseline FIFO.
    if (next === "retry") expect(JSON.stringify(correlated[0])).toContain("queued steer");
  });

  it("returns unknown for a real SDK agent_settled deferred prompt, which runs later", async () => {
    let onSettled = async () => {};
    let second = false;
    let receipt: unknown;
    const providerRun = vi.fn(() => { throw new Error("offline controlled provider failure"); });
    const { raw, service } = await fixture(undefined, async cwd => {
      const resourceLoader = new DefaultResourceLoader({
        cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        extensionFactories: [pi => { pi.on("agent_settled", async () => { await onSettled(); }); }],
      });
      await resourceLoader.reload();
      const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
      await modelRuntime.setRuntimeApiKey("openai", "offline-test-key");
      const model = modelRuntime.getAvailableSnapshot().find(model => model.provider === "openai");
      const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.open(join(cwd, "parent.jsonl")), resourceLoader });
      session.agent.streamFunction = providerRun;
      return session as unknown as PiWebSession;
    });
    onSettled = async () => {
      if (second) return;
      second = true;
      // Public extension hook holds the SDK's settled emission open while the
      // host submits another prompt. No private SDK methods/flags are touched.
      receipt = await service.prompt(raw.sessionId, { ...prompt, message: "deferred task" });
      expect(receipt).toEqual({ sessionId: "parent", admission: "unknown" });
      expect(providerRun).toHaveBeenCalledOnce();
    };
    await service.prompt(raw.sessionId, prompt);
    await vi.waitFor(() => expect(providerRun).toHaveBeenCalledTimes(2));
    expect(receipt).toEqual({ sessionId: "parent", admission: "unknown" });
    await service.abort(raw.sessionId, "idle");
    expect(raw.sessionManager.getBranch?.().filter((entry: any) => entry.message?.role === "user")).toHaveLength(2);
  });

  it("awaits the actual SDK abort promise in opt-in idle mode", async () => {
    const { raw, service } = await fixture();
    let finish!: () => void;
    raw.abort = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    let idle = false;
    const request = service.abort(raw.sessionId, "idle").then(result => { idle = true; return result; });
    await vi.waitFor(() => expect(raw.abort).toHaveBeenCalledOnce());
    expect(idle).toBe(false);
    finish();
    expect(await request).toMatchObject({ idle: true, pendingMessageCount: null });
  });

  it("reports typed queue acceptance without waiting for the recipient's whole turn", async () => {
    const { raw, service } = await fixture();
    let finish!: () => void;
    raw.sendCustomMessage = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const result = await service.sendAgentMessage(raw.sessionId, "authenticated-sender", { deliveryId: "test-id", label: "question", message: "/literal", wake: true });
    expect(result).toMatchObject({ state: "queued", messageId: "test-id" });
    expect(raw.sendCustomMessage).toHaveBeenCalledWith(expect.objectContaining({ customType: "agent-message", details: expect.objectContaining({ senderSessionId: "authenticated-sender" }) }), { triggerTurn: true, deliverAs: "followUp" });
    finish();
  });

  it("rejects compaction before invoking the SDK typed-message method", async () => {
    const { raw, service } = await fixture();
    raw.isCompacting = true;
    raw.sendCustomMessage = vi.fn(async () => {});
    await expect(service.sendAgentMessage(raw.sessionId, "sender", { deliveryId: "test-id", label: "notice", message: "text", wake: false })).rejects.toMatchObject({ status: 409 });
    expect(raw.sendCustomMessage).not.toHaveBeenCalled();
    raw.isCompacting = false;
  });

  it("does not advertise zero pending input when the SDK retains custom follow-ups", async () => {
    const { raw, service } = await fixture();
    raw.pendingMessageCount = 0;
    raw.agent.hasQueuedMessages = () => true;
    expect(await service.abort(raw.sessionId, "idle")).toMatchObject({ idle: true, pendingMessageCount: null });
    // This only blocks automated replacement, never ordinary later prompts.
    expect(await service.prompt(raw.sessionId, prompt)).toMatchObject({ admission: "confirmed" });
  });

  it("propagates abort rejection instead of returning idle", async () => {
    const { raw, service } = await fixture();
    raw.abort = vi.fn(async () => { throw new Error("abort failed"); });
    await expect(service.abort(raw.sessionId, "idle")).rejects.toThrow("abort failed");
    raw.abort = vi.fn(async () => {});
  });
});

describe("generic uncompacted branch projection", () => {
  it("survives compaction with entry IDs, no marker filtering, images omitted, active lineage only", async () => {
    const { raw, service } = await fixture();
    raw.sessionManager.getBranch = () => [
      { id: "before", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Old reply" }] } },
      { id: "task", parentId: "before", type: "message", message: { role: "user", content: [{ type: "text", text: "Entire literal task" }, { type: "image", mimeType: "image/png", data: "private-image-bytes" }] } },
      { id: "compacted", type: "compaction", summary: "Summary" },
      { id: "final", parentId: "compacted", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Final task result" }] } },
    ];
    raw.messages = [{ role: "assistant", content: [{ type: "text", text: "Compacted context only" }] }];
    const branch = await service.messages(raw.sessionId, "branch");
    expect(branch.map(message => message.entryId)).toEqual(["before", "task", "final"]);
    expect(branch[1]).toMatchObject({ role: "user", text: "Entire literal task\n[image]", parentEntryId: "before" });
    expect(JSON.stringify(branch)).not.toContain("private-image-bytes");
    expect(branch[1].raw).toMatchObject({ content: [{ type: "text" }, { type: "image", omitted: true }] });
    expect(JSON.stringify(await service.messages(raw.sessionId))).toContain("Compacted context only");
    expect(JSON.stringify(await service.messages(raw.sessionId))).not.toContain("Entire literal task");
  });

  it.each(["toolResult", "custom"])("immutably omits nested structured images throughout %s DTOs without changing default messages", async role => {
    const { raw, service } = await fixture();
    const image = Object.freeze({ type: "image", mimeType: "image/png", data: "NESTED_IMAGE_SECRET", imageUrl: "/api/messages/image?imageId=compacted-index" });
    const nested = Object.freeze({ preview: image, data: "legitimate non-image JSON", items: Object.freeze([{ nested: image }]) });
    const message = Object.freeze({
      role, toolCallId: "call", toolName: "screenshot", customType: "example", display: true,
      content: Object.freeze([{ type: "text", text: "[extension-owned-marker] captured" }, { type: "nested", value: nested }]),
      details: nested, extra: { deeply: [image] },
    });
    const entry = Object.freeze({ id: "nested", parentId: "parent", type: "message", message });
    const original = JSON.stringify(entry);
    raw.messages = [message];
    raw.sessionManager.getBranch = () => [entry];
    const defaultBefore = await service.messages(raw.sessionId);
    expect(JSON.stringify(defaultBefore)).toContain("NESTED_IMAGE_SECRET");
    const branch = await service.messages(raw.sessionId, "branch");
    expect(branch[0]).toMatchObject({ entryId: "nested", parentEntryId: "parent", role, text: "[extension-owned-marker] captured", details: { data: "legitimate non-image JSON", preview: { type: "image", mimeType: "image/png", omitted: true } } });
    for (const output of [branch, referenceTranscriptImages(branch, raw.sessionId)]) {
      const serialized = JSON.stringify(output);
      expect(serialized).not.toContain("NESTED_IMAGE_SECRET");
      expect(serialized).not.toContain("/api/messages/image");
      expect(serialized).toContain("legitimate non-image JSON");
    }
    expect(JSON.stringify(entry)).toBe(original);
    expect(message.details.preview).toBe(image);
    expect(await service.messages(raw.sessionId)).toEqual(defaultBefore);
  });

  it("leaves attachment markup untouched by core correlation policy", async () => {
    const { raw, service } = await fixture();
    await service.prompt(raw.sessionId, prompt);
    expect(parseAttachmentMarkup(vi.mocked(raw.prompt).mock.calls[0][0]).text).toBe(prompt.message);
  });
});
