import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalSessionService, type LocalSessionServiceDependencies } from "../server/session/service.js";
import type { PiWebSession } from "../server/types.js";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { parseAttachmentMarkup } from "../server/shared/attachments.js";
import { referenceTranscriptImages } from "../server/session/transcriptImages.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllEnvs(); });
async function fixture(timeout?: number, createRaw?: (cwd: string) => Promise<PiWebSession>) {
  if (timeout !== undefined) vi.stubEnv("PI_WEB_OPERATION_SETTLE_TIMEOUT_MS", String(timeout));
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-admission-"));
  await writeFile(join(cwd, "parent.jsonl"), `${JSON.stringify({ type: "session", id: "parent", version: 3 })}\n`);
  const model = { provider: "test", id: "model" };
  let raw = {
    sessionId: "parent", sessionFile: join(cwd, "parent.jsonl"), isStreaming: false,
    model, thinkingLevel: "off", systemPrompt: "", messages: [], agent: { state: { messages: [] } },
    sessionManager: { getCwd: () => cwd, buildSessionContext: () => ({ messages: [] }), getBranch: () => [], getSessionName: () => "Parent" },
    modelRuntime: { getAvailableSnapshot: () => [model], getModel: () => model },
    getAvailableThinkingLevels: () => ["off"], setModel: vi.fn(async () => {}), setThinkingLevel: () => {}, setSessionName: vi.fn(),
    prompt: vi.fn(async (_text, options) => { options?.preflightResult?.(true); }),
    abort: vi.fn(async () => {}), subscribe: () => () => {},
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
  return { raw, service };
}
const prompt = { message: "Inspect workspace", mode: "steer", attachments: [], waitFor: "admission" as const };

describe("generic prompt admission and settled interruption", () => {
  it("confirms preflight, not whole-run completion, without decorating text", async () => {
    const { raw, service } = await fixture();
    let admit!: () => void; let finish!: () => void;
    raw.prompt = vi.fn((_text, options) => new Promise<void>(resolve => {
      admit = () => options?.preflightResult?.(true); finish = resolve;
    }));
    let settled = false;
    const request = service.prompt(raw.sessionId, prompt).then(result => { settled = true; return result; });
    await vi.waitFor(() => expect(raw.prompt).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    expect(vi.mocked(raw.prompt).mock.calls[0][0]).toBe(prompt.message);
    admit();
    expect(await request).toEqual({ sessionId: "parent", admission: "accepted" });
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(true);
    finish();
    await vi.waitFor(() => expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false));
  });

  it.each(["compaction in progress", "no model available"])("propagates preflight rejection: %s", async error => {
    const { raw, service } = await fixture();
    raw.prompt = vi.fn(async (_text, options) => { options?.preflightResult?.(false); throw new Error(error); });
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toThrow(error);
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false);
  });

  it("does not fabricate admission if a prompt settles without the SDK callback", async () => {
    const { raw, service } = await fixture();
    raw.prompt = vi.fn(async () => {});
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 503 });
  });

  it("keeps late preflight owned after Stop, while metadata/shell/compact retain baseline behavior", async () => {
    const { raw, service } = await fixture();
    let admit!: () => void;
    const run = vi.fn();
    raw.prompt = vi.fn((_text, options) => new Promise<void>((resolve, reject) => {
      admit = () => { try { options?.preflightResult?.(true); run(); resolve(); } catch (error) { reject(error); } };
    }));
    const rejected = expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 409 });
    await vi.waitFor(() => expect(raw.prompt).toHaveBeenCalledOnce());
    await service.abort(raw.sessionId);
    expect(service.hasActiveWorkForPath(raw.sessionFile)).toBe(false);
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 409, recoveryRequired: true });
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
    admit(); await rejected;
    expect(run).not.toHaveBeenCalled();
    expect(await stopped).toEqual({ sessionId: "parent", idle: true });
  });

  it("retains pending ownership after an idle timeout; never clears human steering", async () => {
    const { raw, service } = await fixture(10);
    let finish!: () => void;
    raw.clearQueue = vi.fn();
    raw.prompt = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    await service.prompt(raw.sessionId, { ...prompt, waitFor: undefined });
    await expect(service.abort(raw.sessionId, "idle")).rejects.toMatchObject({ status: 503, recoveryRequired: true });
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 409 });
    expect(raw.clearQueue).not.toHaveBeenCalled();
    finish();
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true });
  });

  it("keeps ambiguous late streaming enqueue pending until SDK idle and empty user queue", async () => {
    const { raw, service } = await fixture();
    raw.isStreaming = true; raw.pendingMessageCount = 1;
    let admit!: () => void;
    raw.prompt = vi.fn((_text, options) => new Promise<void>((resolve, reject) => {
      admit = () => { try { options?.preflightResult?.(true); resolve(); } catch (error) { reject(error); } };
    }));
    const rejected = expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 503 });
    await vi.waitFor(() => expect(raw.prompt).toHaveBeenCalledOnce());
    await service.abort(raw.sessionId);
    admit(); await rejected;
    await expect(service.abort(raw.sessionId, "idle")).rejects.toMatchObject({ status: 503 });
    Object.defineProperty(raw, "isIdle", { value: true }); raw.pendingMessageCount = 0;
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true });
  });

  it("waits for pending host preflight during disposal and gates only lifecycle-sensitive work", async () => {
    const { raw, service } = await fixture();
    let finish!: () => void;
    raw.prompt = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    await service.prompt(raw.sessionId, { ...prompt, waitFor: undefined });
    let disposed = false;
    const disposal = service.disposeAll().then(() => { disposed = true; });
    await Promise.resolve();
    expect(disposed).toBe(false);
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 409 });
    await service.rename(raw.sessionId, "Still mutable");
    await service.setModel(raw.sessionId, "test", "model");
    finish(); await disposal;
  });

  it("retains a timed-out retiring runtime until pending host prompt settlement", async () => {
    const { raw, service } = await fixture(10);
    let finish!: () => void;
    raw.prompt = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    await service.prompt(raw.sessionId, { ...prompt, waitFor: undefined });
    await expect(service.disposeAll()).rejects.toMatchObject({ status: 503, recoveryRequired: true });
    expect(await service.require(raw.sessionId)).toBe(raw);
    expect((await service.state(raw.sessionId)).sessionId).toBe(raw.sessionId);
    await expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 409 });
    await expect(service.disposeAll()).rejects.toMatchObject({ status: 503 });
    finish(); await service.disposeAll();
  });

  it("allows independent prompting after admitted Stop without abandoning the old host call", async () => {
    const { raw, service } = await fixture();
    let finish!: () => void; let first = true;
    raw.prompt = vi.fn((_text, options) => {
      options?.preflightResult?.(true);
      if (!first) return Promise.resolve();
      first = false;
      return new Promise<void>(resolve => { finish = resolve; });
    });
    await service.prompt(raw.sessionId, prompt);
    await service.abort(raw.sessionId);
    await expect(service.prompt(raw.sessionId, prompt)).resolves.toMatchObject({ admission: "accepted" });
    await expect(service.navigate(raw.sessionId, "earlier", {})).rejects.toMatchObject({ status: 409 });
    finish();
    await expect(service.abort(raw.sessionId, "idle")).resolves.toMatchObject({ idle: true });
  });

  it.each(["steer", "followUp"])("treats streaming %s admission as queue acceptance only", async mode => {
    const { raw, service } = await fixture(); raw.isStreaming = true;
    expect(await service.prompt(raw.sessionId, { ...prompt, mode })).toMatchObject({ admission: "accepted" });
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

  it("cancels a real SDK prompt delayed in public auth preflight after Stop", async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const providerRun = vi.fn(() => { throw new Error("must not start provider"); });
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
      session.agent.streamFn = providerRun;
      return session as unknown as PiWebSession;
    });
    const rejected = expect(service.prompt(raw.sessionId, prompt)).rejects.toMatchObject({ status: 409 });
    await checking;
    expect(raw.isIdle).toBe(true);
    const stopped = service.abort(raw.sessionId, "idle");
    await new Promise(resolve => setTimeout(resolve, 10));
    release();
    await rejected;
    expect(await stopped).toMatchObject({ idle: true });
    expect(providerRun).not.toHaveBeenCalled();
    expect(raw.sessionManager.getBranch?.().some((entry: any) => entry.message?.role === "user")).toBe(false);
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
