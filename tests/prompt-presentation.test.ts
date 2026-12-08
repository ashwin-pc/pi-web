import { mkdtemp, rm } from "node:fs/promises";
import { renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { LocalSessionService } from "../server/session/service.js";
import { projectMessages, conversationTreeForSession, simplifyMessage } from "../server/session/projection.js";
import { branchMessages } from "../server/session/referenceTools.js";
import { parsePromptPresentation, PromptPresentationBinding, PROMPT_PRESENTATION_TYPE } from "../server/session/promptPresentation.js";
import type { PiWebSession } from "../server/types.js";
import type { SessionServiceEvent } from "../server/session/dto.js";

const id = "12345678-1234-1234-1234-123456789abc";
const presentation = { id, layout: "brief" as const, label: "Assigned task", preview: "Actual task", body: "Actual task\nwith details", sourceSessionId: "parent-session" };
const text = `[pi-web-dispatch:${id}]\n\nTechnical bootstrap\nTASK: ${presentation.body}`;
const { sourceSessionId, id: _id, ...display } = presentation;
const expected = { ...display, sourceSessionId };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(inputAction?: "handled" | "transform") {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-presentation-"));
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: inputAction ? [pi => { pi.on("input", () => inputAction === "handled" ? { action: "handled" } : { action: "transform", text: "transformed" }); }] : [],
  });
  await loader.reload();
  const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
  await runtime.setRuntimeApiKey("openai", "offline-test-key");
  const model = runtime.getAvailableSnapshot().find(model => model.provider === "openai")!;
  const { session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, modelRuntime: runtime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) });
  const requests: unknown[][] = [];
  const assistant = (): AssistantMessage => ({ role: "assistant", content: [{ type: "text", text: "done" }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  session.agent.streamFunction = (_model, context) => {
    requests.push(context.messages);
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "done", reason: "stop", message: assistant() });
    return stream;
  };
  const service = new LocalSessionService({ modelRuntime: runtime, sessionFactory: { create: async () => ({ session: session as unknown as PiWebSession }), list: async () => [] }, additionalExtensionPaths: () => [], sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} }, globalCwd: () => cwd, clientCount: () => 1 });
  await service.initialize();
  const events: SessionServiceEvent[] = [];
  service.subscribe(event => events.push(event));
  cleanups.push(async () => { await service.disposeAll(); await rm(cwd, { recursive: true, force: true }); });
  return { session, service, events, requests, assistant };
}

function bindingFixture() {
  const manager = SessionManager.inMemory();
  const session = { messages: [], isStreaming: false, isCompacting: false, sessionManager: manager } as unknown as PiWebSession;
  const binding = new PromptPresentationBinding();
  const commit = (content = text) => {
    const message = { role: "user" as const, content, timestamp: Date.now() };
    const entryId = manager.appendMessage(message);
    binding.commit(session, message, entryId);
    return branchMessages(manager.getBranch()).find(message => message.entryId === entryId);
  };
  return { manager, session, binding, commit };
}

describe("explicit first-prompt presentation", () => {
  it("validates bounded generic request data and disallows source spoofing", () => {
    const { sourceSessionId: _source, ...request } = presentation;
    expect(parsePromptPresentation(request)).toEqual(request);
    for (const bad of [{ ...request, sourceSessionId: "forged" }, { ...request, label: "x".repeat(81) }, { ...request, preview: "x".repeat(321) }, { ...request, body: "x".repeat(100001) }, { ...request, layout: "other" }, { ...request, id: "bad" }]) expect(parsePromptPresentation(bad)).toBeUndefined();
  });

  it("binds the real SDK user entry without changing its prompt, admission or context", async () => {
    const { session, service, requests, events } = await fixture();
    const receipt = await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation });
    expect(receipt.admission).toBe("confirmed");
    await vi.waitFor(() => expect(events.some(event => event.type === "committed" && event.message.role === "user" && event.message.presentation)).toBe(true));
    await session.waitForIdle();
    const user = (await service.messages(session.sessionId)).find(message => message.role === "user")!;
    expect(user).toMatchObject({ role: "user", text, presentation: expected });
    expect(user.raw).toMatchObject({ role: "user", content: [{ type: "text", text }] });
    expect((user.raw as any).presentation).toBeUndefined();
    expect(JSON.stringify(requests[0])).toContain(id);
    expect(JSON.stringify(requests[0])).not.toContain(PROMPT_PRESENTATION_TYPE);
    expect(JSON.stringify(session.sessionManager.buildSessionContext())).not.toContain(PROMPT_PRESENTATION_TYPE);
    expect((await service.readSession({ sessionId: session.sessionId, entryId: user.entryId }, 1)).entries[0].text).toContain(text);
    expect((await service.messages(session.sessionId, "branch")).find(message => message.entryId === user.entryId)).toMatchObject({ presentation: expected, text });
    const saved = SessionManager.open(session.sessionFile);
    const cold = { ...session, sessionManager: saved, messages: saved.buildSessionContext().messages } as unknown as PiWebSession;
    expect(projectMessages(cold).find(message => message.entryId === user.entryId)).toMatchObject({ presentation: expected, text });
    expect(branchMessages(saved.getBranch()).find(message => message.entryId === user.entryId)).toMatchObject({ presentation: expected });
    expect(conversationTreeForSession(cold).nodes.some(node => node.preview.includes(PROMPT_PRESENTATION_TYPE))).toBe(false);
    // A later literal copy is not classified from its prefix or annotation ID.
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [] });
    await vi.waitFor(async () => expect((await service.messages(session.sessionId)).filter(message => message.role === "user")).toHaveLength(2));
    await session.waitForIdle();
    expect((await service.messages(session.sessionId)).filter(message => message.role === "user").at(-1)).not.toHaveProperty("presentation");
  });

  it.each(["transform", "handled"] as const)("falls back when an SDK input extension returns %s", async action => {
    const { session, service } = await fixture(action);
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation });
    await session.waitForIdle();
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom" && entry.customType === PROMPT_PRESENTATION_TYPE)).toBe(false);
    expect((await service.messages(session.sessionId)).every(message => !(message.role === "user" && message.presentation))).toBe(true);
  });

  it("does not mistake compacted-away users for an empty first-prompt history", () => {
    const { manager, session, binding, commit } = bindingFixture();
    manager.appendMessage({ role: "user", content: "earlier task", timestamp: Date.now() });
    manager.appendCompaction("Earlier task summarized", null, 100);
    session.messages = manager.buildSessionContext().messages;
    expect(session.messages.some(message => (message as any).role === "user")).toBe(false);
    expect(manager.getBranch().some(entry => entry.type === "message" && entry.message.role === "user")).toBe(true);
    binding.begin(session, text, presentation);
    expect(commit()).not.toHaveProperty("presentation");
    expect(manager.getBranch().some(entry => entry.type === "custom")).toBe(false);
  });

  it("rolls back a real SDK failed append before later assistant persistence and reopen", async () => {
    const { session, service, events, assistant } = await fixture();
    const manager = session.sessionManager;
    // Start disk persistence without adding a prior user: the SDK otherwise
    // defers the first file flush until its first assistant message.
    const seedId = manager.appendMessage(assistant());
    session.refreshContext();
    const append = manager.appendCustomEntry.bind(manager);
    const directory = dirname(session.sessionFile!);
    const unavailable = `${directory}-unavailable`;
    let failedLeaf: string | null = null;
    let failedParent: string | null = null;
    const spy = vi.spyOn(manager, "appendCustomEntry").mockImplementation((type, data) => {
      failedParent = manager.getLeafId();
      renameSync(directory, unavailable);
      try { return append(type, data); }
      finally {
        // The real SDK mutated its tree/leaf, but appendFileSync failed ENOENT.
        failedLeaf = manager.getLeafId();
        renameSync(unavailable, directory);
      }
    });
    try {
      expect((await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation })).admission).toBe("confirmed");
      await vi.waitFor(() => expect(events.some(event => event.type === "committed" && event.message.role === "assistant")).toBe(true));
      await session.waitForIdle();
    } finally { spy.mockRestore(); }
    expect(failedLeaf).not.toBe(failedParent);
    expect(manager.getEntry(failedLeaf!)?.type).toBe("custom"); // Orphan is retained, never privately removed.
    const active = manager.getBranch();
    expect(active.some(entry => entry.id === failedLeaf)).toBe(false);
    const user = active.find(entry => entry.type === "message" && entry.message.role === "user")!;
    expect(failedParent).toBe(user.id);
    expect(active.at(-1)).toMatchObject({ type: "message", parentId: user.id, message: { role: "assistant" } });
    expect((await service.messages(session.sessionId)).find(message => message.role === "user")).toMatchObject({ text });
    expect((await service.messages(session.sessionId)).find(message => message.role === "user")).not.toHaveProperty("presentation");
    const reopened = SessionManager.open(session.sessionFile!);
    expect(reopened.getBranch().map(entry => entry.id)).toEqual(active.map(entry => entry.id));
    expect(reopened.getBranch().map(entry => entry.id)).toContain(seedId);
    const ids = new Set(reopened.getBranch().map(entry => entry.id));
    for (const entry of reopened.getBranch()) if (entry.parentId) expect(ids.has(entry.parentId)).toBe(true);
    expect(branchMessages(reopened.getBranch()).map(message => [message.role, message.text])).toEqual(branchMessages(active).map(message => [message.role, message.text]));
    expect(branchMessages(reopened.getBranch()).find(message => message.role === "user")).not.toHaveProperty("presentation");
  });

  it("never classifies ordinary prefix text or arbitrary raw user presentation", () => {
    const { commit } = bindingFixture();
    expect(commit()).not.toHaveProperty("presentation");
    expect(simplifyMessage({ role: "user", content: text, presentation })).not.toHaveProperty("presentation");
  });

  it.each([false, true])("invalidates overlapping invocations instead of FIFO attribution (ordinary first=%s)", ordinaryFirst => {
    const { session, binding, commit, manager } = bindingFixture();
    if (ordinaryFirst) {
      binding.begin(session, "ordinary concurrent prompt");
      binding.begin(session, text, presentation);
    } else {
      binding.begin(session, text, presentation);
      binding.begin(session, "ordinary concurrent prompt");
    }
    expect(commit()).not.toHaveProperty("presentation");
    expect(manager.getBranch().some(entry => entry.type === "custom")).toBe(false);
  });

  it.each(["finish", "cancel", "timeout", "transform"])("does not annotate future copies after %s", mode => {
    vi.useFakeTimers();
    const { session, binding, commit } = bindingFixture();
    const finish = binding.begin(session, text, presentation);
    if (mode === "finish") finish();
    if (mode === "cancel") binding.clear();
    if (mode === "timeout") vi.advanceTimersByTime(60000);
    if (mode === "transform") expect(commit("different text")).not.toHaveProperty("presentation");
    expect(commit()).not.toHaveProperty("presentation");
  });

  it.each([false, true])("degrades when annotation persistence throws (tree already updated=%s)", mutated => {
    const { session, binding, commit, manager } = bindingFixture();
    const append = manager.appendCustomEntry.bind(manager);
    session.sessionManager.appendCustomEntry = (type, data) => { if (mutated) append(type, data); throw new Error("disk full"); };
    binding.begin(session, text, presentation);
    const user = commit();
    expect(user).toMatchObject({ role: "user", text });
    expect(user).not.toHaveProperty("presentation");
    expect(branchMessages(manager.getBranch()).find(message => message.entryId === user?.entryId)).not.toHaveProperty("presentation");
    expect(commit()).not.toHaveProperty("presentation");
  });

  it("consumes a binding exactly once and hides only its state node from conversation navigation", () => {
    const { session, binding, commit, manager } = bindingFixture();
    binding.begin(session, text, presentation);
    const first = commit()!;
    expect(first).toMatchObject({ presentation: expected });
    const second = commit()!;
    expect(second).not.toHaveProperty("presentation");
    const tree = conversationTreeForSession({ ...session, sessionId: "test" });
    expect(tree.nodes).toHaveLength(2);
    expect(tree.nodes.find(node => node.id === second.entryId)).toMatchObject({ parentId: first.entryId });
    expect(tree.nodes.find(node => node.id === first.entryId)).toMatchObject({ childCount: 1 });
    expect(manager.buildSessionContext().messages).toHaveLength(2);
  });
});
