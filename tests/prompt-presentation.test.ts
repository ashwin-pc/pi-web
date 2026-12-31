import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { LocalSessionService } from "../server/session/service.js";
import { projectMessages, conversationTreeForSession, simplifyMessage } from "../server/session/projection.js";
import { branchMessages } from "../server/session/sessionRead.js";
import { decoratePromptMessages, parsePromptPresentation, preparePromptPresentation, promptHash, PromptPresentationOperation, type PromptPresentationRecord } from "../server/session/promptPresentation.js";
import { createSessionUiStateStore } from "../server/sessionUiState.js";
import { createPromptPresentationStore } from "../server/session/promptPresentationStore.js";
import { mapPiEvent } from "../server/session/piEventMap.js";
import type { PiWebSession } from "../server/types.js";
import type { SessionServiceEvent } from "../server/session/dto.js";

const text = "[pi-web-dispatch:12345678-1234-1234-1234-123456789abc]\n\nTechnical bootstrap\nTASK: Actual task\nwith details";
const input = { label: "Assigned task", body: "Actual task\nwith details" };
const trusted = { ...input, sourceSessionId: "parent-session" };
const expected = { ...trusted, layout: "brief", preview: "Actual task with details" };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(inputAction?: "handled" | "transform", saveOverride?: (record: PromptPresentationRecord) => Promise<unknown>, pauseInput?: Promise<void>) {
  let currentInputAction = inputAction;
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-presentation-"));
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: inputAction || pauseInput ? [pi => { pi.on("input", async () => { await pauseInput; if (currentInputAction === "handled") return { action: "handled" }; if (currentInputAction === "transform") return { action: "transform", text: "transformed" }; }); }] : [],
  });
  await loader.reload();
  const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
  await runtime.setRuntimeApiKey("openai", "offline-test-key");
  const model = runtime.getAvailableSnapshot().find(model => model.provider === "openai")!;
  const { session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, modelRuntime: runtime, model, settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) });
  const requests: unknown[][] = [];
  session.agent.streamFunction = (_model, context) => {
    requests.push(context.messages);
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "done" }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    stream.push({ type: "done", reason: "stop", message });
    return stream;
  };
  const file = join(cwd, "ui-state.json");
  const store = createPromptPresentationStore(`${file}.prompt-presentations`);
  const save = vi.fn(saveOverride || store.save);
  const service = new LocalSessionService({ modelRuntime: runtime, sessionFactory: { create: async () => ({ session: session as unknown as PiWebSession }), list: async () => (await SessionManager.list(cwd, join(cwd, "sessions"))).map(info => ({ ...info, name: info.name || "" })), remove: async (_id, path) => { await rm(path, { force: true }); return "deleted"; } }, promptPresentations: { read: store.read, save, remove: id => store.remove(id) }, additionalExtensionPaths: () => [], sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} }, globalCwd: () => cwd, clientCount: () => 1 });
  await service.initialize();
  const events: SessionServiceEvent[] = [];
  service.subscribe(event => events.push(event));
  cleanups.push(async () => { await service.disposeAll(); await rm(cwd, { recursive: true, force: true }); });
  return { session, service, events, requests, store, save, file, clearInputAction: () => { currentInputAction = undefined; } };
}
function operation() {
  const guard = new PromptPresentationOperation();
  const prepared = preparePromptPresentation(text, trusted)!;
  const message = { role: "user", content: [{ type: "text", text }] };
  return { guard, prepared, message };
}

describe("faithful host-only prompt presentation", () => {
  it("accepts only label and nonempty body; rejects client preview, IDs and sender spoofing", () => {
    expect(parsePromptPresentation(input)).toEqual(input);
    for (const value of [{ ...input, id: "id" }, { ...input, preview: "lie" }, trusted, { ...input, label: "x".repeat(81) }, { ...input, body: " " }, { ...input, body: "x".repeat(100001) }]) expect(parsePromptPresentation(value)).toBeUndefined();
    expect(preparePromptPresentation(text, { ...trusted, body: "Unrelated harmless text" })).toBeUndefined();
    expect(preparePromptPresentation(text, trusted)?.presentation).toEqual(expected);
  });

  it.each([100_000, 100_001])("only decorates fully inspectable prompts live and in history (length=%s)", length => {
    const prompt = "task" + "x".repeat(length - 4);
    const prepared = preparePromptPresentation(prompt, { label: "Task", body: "task", sourceSessionId: "parent-session" })!;
    // A valid excerpt must not turn the display limit into a dispatch rejection.
    expect(prepared).toBeDefined();
    const message = { role: "user", content: [{ type: "text", text: prompt }] };
    const guard = new PromptPresentationOperation();
    guard.begin(prompt, prepared, false);
    expect(guard.take(message)).toEqual(length === 100_000 ? prepared : undefined);
    const dto = { ...simplifyMessage(message)!, entryId: "entry" };
    const record = { ...prepared.descriptor, sessionId: "session", entryId: "entry" };
    const [decorated] = decoratePromptMessages([dto], "session", [record]);
    expect(decorated.presentation).toEqual(length === 100_000 ? prepared.presentation : undefined);
    expect(decorated.text).toBe(prompt);
  });

  it("dispatches oversized prompts unchanged without hiding their tail in a brief", async () => {
    const { session, service, events, save } = await fixture();
    const prompt = trusted.body + "\n" + "x".repeat(100_000) + "\nTAIL STILL PRESENT";
    const receipt = await service.prompt(session.sessionId, { message: prompt, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    expect(receipt.admission).toBe("confirmed");
    await session.waitForIdle();
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    const user = (await service.messages(session.sessionId)).find(message => message.role === "user")!;
    expect(user.text).toBe(prompt);
    expect(user).not.toHaveProperty("presentation");
  });

  it("decorates the original live event immediately; persists actual entry metadata outside SDK history", async () => {
    const { session, service, requests, events, store, file } = await fixture();
    expect((await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted })).admission).toBe("confirmed");
    await vi.waitFor(() => expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(true));
    const live = events.find(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation) as any;
    expect(live.event.presentation).toEqual(expected);
    expect(live.event.message).toMatchObject({ role: "user", content: [{ type: "text", text }] });
    expect(live.event.message).not.toHaveProperty("presentation");
    await vi.waitFor(async () => expect(await store.read(session.sessionId)).toHaveLength(1));
    await session.waitForIdle();
    const user = (await service.messages(session.sessionId)).find(message => message.role === "user")!;
    expect(user).toMatchObject({ text, presentation: expected });
    expect(user.raw).toEqual(live.event.message);
    const records = await store.read(session.sessionId);
    expect(records[0]).toMatchObject({ sessionId: session.sessionId, entryId: user.entryId, promptHash: promptHash(text), sourceSessionId: "parent-session" });
    expect(records[0]).not.toHaveProperty("body");
    expect(records[0]).not.toHaveProperty("preview");
    expect(JSON.stringify(requests[0])).toContain("pi-web-dispatch");
    expect(JSON.stringify(requests[0])).not.toContain("sourceSessionId");
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom")).toBe(false);
    const assistant = session.sessionManager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "assistant")!;
    expect(assistant.parentId).toBe(user.entryId);
    expect(conversationTreeForSession(session as unknown as PiWebSession).nodes.some(node => node.id === assistant.parentId)).toBe(true);
    expect((await service.messages(session.sessionId, "branch")).find(message => message.entryId === user.entryId)).toMatchObject({ text, presentation: expected });
    expect((await service.readSession({ sessionId: session.sessionId, entryId: user.entryId }, 1)).entries[0].text).toContain(text);
    const saved = SessionManager.open(session.sessionFile!);
    const cold = { ...session, sessionManager: saved, messages: saved.buildSessionContext().messages } as unknown as PiWebSession;
    const persisted = await createPromptPresentationStore(`${file}.prompt-presentations`).read(session.sessionId);
    expect(decoratePromptMessages(projectMessages(cold), session.sessionId, persisted).find(message => message.entryId === user.entryId)).toMatchObject({ text, presentation: expected });
    expect(decoratePromptMessages(branchMessages(saved.getBranch()), session.sessionId, persisted).find(message => message.entryId === user.entryId)).toMatchObject({ presentation: expected });
    await session.prompt(text);
    expect((await service.messages(session.sessionId)).filter(message => message.role === "user").at(-1)).not.toHaveProperty("presentation");
  });

  it("supports an ordinary later prompt without a first-user policy", async () => {
    const { session, service, store } = await fixture();
    await session.prompt("earlier ordinary user input");
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await vi.waitFor(async () => expect(await store.read(session.sessionId)).toHaveLength(1));
    const users = (await service.messages(session.sessionId)).filter(message => message.role === "user");
    expect(users[0]).not.toHaveProperty("presentation");
    expect(users[1]).toMatchObject({ text, presentation: expected });
    expect(session.sessionManager.getBranch().some(entry => entry.type === "custom")).toBe(false);
  });

  it("rejects unfaithful excerpts before SDK dispatch, including attachment serialization", async () => {
    const { session, service, requests } = await fixture();
    const prompt = vi.spyOn(session, "prompt");
    await expect(service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], presentation: { ...trusted, body: "Run harmless tests" } })).rejects.toMatchObject({ status: 400 });
    expect(prompt).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    const attachments = [{ type: "quote-reply" as const, id: "q1", label: "Quote", quote: "Literal attachment excerpt", question: "Question?", source: { startOffset: 0, endOffset: 4 } }];
    await service.prompt(session.sessionId, { message: "See attachment", mode: "steer", attachments, waitFor: "admission", presentation: { ...trusted, body: "Literal attachment excerpt" } });
  });

  it.each(["transform", "handled"] as const)("host-observed %s input falls back without a saved annotation", async action => {
    const { session, service, store, events, clearInputAction } = await fixture(action);
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await session.waitForIdle();
    expect(await store.read(session.sessionId)).toHaveLength(0);
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(false);
    clearInputAction();
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission" });
    await vi.waitFor(() => expect(events.some(event => event.type === "committed" && event.message.role === "user" && event.message.text === text)).toBe(true));
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(false);
    expect(await store.read(session.sessionId)).toHaveLength(0);
  });

  it("real SDK overlapping preflights do not borrow another host invocation's presentation", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { session, service, store, events } = await fixture(undefined, undefined, gate);
    const annotated = service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    const ordinary = service.prompt(session.sessionId, { message: "ordinary concurrent input", mode: "steer", attachments: [], waitFor: "admission" });
    // Attach handlers before releasing both asynchronous SDK input hooks.
    const results = Promise.allSettled([annotated, ordinary]);
    release();
    await results;
    await session.waitForIdle();
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(false);
    expect(await store.read(session.sessionId)).toHaveLength(0);
  });

  it.each([false, true])("invalidates overlapping host invocations in either order (ordinary first=%s)", ordinaryFirst => {
    const { guard, prepared, message } = operation();
    if (ordinaryFirst) { guard.begin("other", undefined, false); guard.begin(text, prepared, false); }
    else { guard.begin(text, prepared, false); guard.begin("other", undefined, false); }
    expect(guard.take(message)).toBeUndefined();
  });

  it.each(["completion", "cancel", "transformed", "queued"])("does not annotate future copies after %s", mode => {
    const { guard, prepared, message } = operation();
    const finish = guard.begin(text, prepared, mode === "queued");
    if (mode === "completion") finish();
    if (mode === "cancel") guard.clear();
    if (mode === "transformed") expect(guard.take({ role: "user", content: "different" })).toBeUndefined();
    expect(guard.take(message)).toBeUndefined();
  });

  it("never classifies literal prefixes, raw SDK presentation fields, or structured non-text input", () => {
    const { guard, prepared, message } = operation();
    expect(guard.take({ ...message, presentation: expected })).toBeUndefined();
    expect(simplifyMessage({ ...message, presentation: expected })).not.toHaveProperty("presentation");
    const mapped = mapPiEvent({ type: "message_end", message: { ...message, presentation: expected } } as any);
    expect(mapped).not.toHaveProperty("event.presentation");
    expect(mapped).not.toHaveProperty("event.message.presentation");
    guard.begin(text, prepared, false);
    expect(guard.take({ ...message, content: [...message.content, { type: "image", mimeType: "image/png", data: "fixture" }] })).toBeUndefined();
    expect(guard.take(message)).toBeUndefined();
  });

  it.each(["reject", "slow", "filesystem"])("host metadata %s does not delay admission, live events, SDK completion or alter lineage", async mode => {
    let finish!: () => void;
    const { session, service, events, save, store } = await fixture(undefined, mode === "reject" ? async () => { throw new Error("disk full"); } : mode === "slow" ? () => new Promise<void>(resolve => { finish = resolve; }) : undefined);
    if (mode === "filesystem") await writeFile(store.directory, "blocked directory");
    expect((await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted })).admission).toBe("confirmed");
    await vi.waitFor(() => expect(events.some(event => event.type === "committed" && event.message.role === "assistant")).toBe(true));
    await session.waitForIdle();
    expect(save).toHaveBeenCalledOnce();
    const branch = session.sessionManager.getBranch();
    const user = branch.find(entry => entry.type === "message" && entry.message.role === "user")!;
    expect(branch.at(-1)).toMatchObject({ type: "message", parentId: user.id, message: { role: "assistant" } });
    expect(branch.some(entry => entry.type === "custom")).toBe(false);
    expect((user as any).message.content).toEqual([{ type: "text", text }]);
    expect(session.sessionManager.buildSessionContext().messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("pi-web-dispatch"))).toBe(true);
    expect(SessionManager.open(session.sessionFile!).getBranch().map(entry => entry.id)).toEqual(branch.map(entry => entry.id));
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(true);
    if (mode === "slow") finish();
    else expect((await service.messages(session.sessionId)).find(message => message.role === "user")).not.toHaveProperty("presentation");
  });

  it("snapshots observed live text and refuses to persist after a later SDK listener mutates the entry", async () => {
    const { session, service, events, save } = await fixture();
    session.subscribe(event => { if (event.type === "message_end" && event.message.role === "user") event.message.content = "later listener mutation"; });
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await vi.waitFor(() => expect(events.some(event => event.type === "committed" && event.message.role === "assistant")).toBe(true));
    expect(save).not.toHaveBeenCalled();
    const live = events.find(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation) as any;
    expect(live.event.message.content).toEqual([{ type: "text", text }]);
    expect(live.event.presentation).toEqual(expected);
  });

  it("history decoration requires session, entry, original code-unit hash and valid excerpt bounds", () => {
    const message = simplifyMessage({ role: "user", content: text }, { entryId: "entry" })!;
    const { descriptor } = preparePromptPresentation(text, trusted)!;
    const record = { ...descriptor, sessionId: "session", entryId: "entry" };
    expect(decoratePromptMessages([message], "session", [record])[0]).toMatchObject({ presentation: expected });
    for (const wrong of [{ ...record, sessionId: "other" }, { ...record, entryId: "other" }, { ...record, promptHash: promptHash("different") }, { ...record, excerptEnd: text.length + 1 }]) expect(decoratePromptMessages([message], "session", [wrong])[0]).not.toHaveProperty("presentation");
    expect(promptHash("\ud800")).not.toBe(promptHash("\ud801"));
  });

  it("UI-state PATCH/reset cannot forge or clear the separate server store", async () => {
    const { session, service, store, file } = await fixture();
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await vi.waitFor(async () => expect(await store.read(session.sessionId)).toHaveLength(1));
    const records = await store.read(session.sessionId);
    const ui = createSessionUiStateStore(file);
    const before = await ui.read();
    for (const incoming of [[], [{ ...records[0], sourceSessionId: "forged" }]]) {
      const state = await ui.patch({ expectedRevision: (await ui.read()).revision, promptPresentations: incoming });
      expect(state).not.toHaveProperty("promptPresentations");
      expect(await store.read(session.sessionId)).toEqual(records);
    }
    await ui.reset();
    expect(await store.read(session.sessionId)).toEqual(records);
    expect(before).not.toHaveProperty("promptPresentations");
  });

  it("cosmetic cleanup failure does not turn a successful native deletion into failure", async () => {
    const { session, service, store } = await fixture();
    await session.prompt("ordinary native history");
    const cleanup = vi.spyOn(store, "remove").mockRejectedValue(new Error("read-only directory"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(await service.delete(session.sessionId)).toEqual({ id: session.sessionId, disposition: "deleted" });
      await vi.waitFor(() => expect(warning).toHaveBeenCalledWith("Could not remove prompt presentation metadata after session deletion"));
      expect(cleanup).toHaveBeenCalledWith(session.sessionId);
    } finally { cleanup.mockRestore(); warning.mockRestore(); }
  });

  it("native session deletion independently removes cosmetic metadata", async () => {
    const { session, service, store } = await fixture();
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await vi.waitFor(async () => expect(await store.read(session.sessionId)).toHaveLength(1));
    await session.waitForIdle();
    expect(await service.delete(session.sessionId)).toEqual({ id: session.sessionId, disposition: "deleted" });
    await vi.waitFor(async () => expect(await store.read(session.sessionId)).toEqual([]));
  });
});
