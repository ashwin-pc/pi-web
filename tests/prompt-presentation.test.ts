import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { LocalSessionService } from "../server/session/service.js";
import { projectMessages, conversationTreeForSession, simplifyMessage } from "../server/session/projection.js";
import { branchMessages } from "../server/session/referenceTools.js";
import { decoratePromptMessages, parsePromptPresentation, preparePromptPresentation, promptHash, PromptPresentationOperation, type PromptPresentationRecord } from "../server/session/promptPresentation.js";
import { createSessionUiStateStore } from "../server/sessionUiState.js";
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
  const store = createSessionUiStateStore(file);
  const save = vi.fn(saveOverride || (async record => store.setPromptPresentation(record)));
  const service = new LocalSessionService({ modelRuntime: runtime, sessionFactory: { create: async () => ({ session: session as unknown as PiWebSession }), list: async () => [] }, promptPresentations: { read: async id => (await store.read()).promptPresentations?.filter(record => record.sessionId === id) || [], save }, additionalExtensionPaths: () => [], sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} }, globalCwd: () => cwd, clientCount: () => 1 });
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

  it("decorates the original live event immediately; persists actual entry metadata outside SDK history", async () => {
    const { session, service, requests, events, store, file } = await fixture();
    expect((await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted })).admission).toBe("confirmed");
    await vi.waitFor(() => expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(true));
    const live = events.find(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation) as any;
    expect(live.event.presentation).toEqual(expected);
    expect(live.event.message).toMatchObject({ role: "user", content: [{ type: "text", text }] });
    expect(live.event.message).not.toHaveProperty("presentation");
    await vi.waitFor(async () => expect((await store.read()).promptPresentations).toHaveLength(1));
    await session.waitForIdle();
    const user = (await service.messages(session.sessionId)).find(message => message.role === "user")!;
    expect(user).toMatchObject({ text, presentation: expected });
    expect(user.raw).toEqual(live.event.message);
    const records = (await store.read()).promptPresentations!;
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
    const persisted = (await createSessionUiStateStore(file).read()).promptPresentations!;
    expect(decoratePromptMessages(projectMessages(cold), session.sessionId, persisted).find(message => message.entryId === user.entryId)).toMatchObject({ text, presentation: expected });
    expect(decoratePromptMessages(branchMessages(saved.getBranch()), session.sessionId, persisted).find(message => message.entryId === user.entryId)).toMatchObject({ presentation: expected });
    await session.prompt(text);
    expect((await service.messages(session.sessionId)).filter(message => message.role === "user").at(-1)).not.toHaveProperty("presentation");
  });

  it("supports an ordinary later prompt without a first-user policy", async () => {
    const { session, service, store } = await fixture();
    await session.prompt("earlier ordinary user input");
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await vi.waitFor(async () => expect((await store.read()).promptPresentations).toHaveLength(1));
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
    expect((await store.read()).promptPresentations || []).toHaveLength(0);
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(false);
    clearInputAction();
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission" });
    await vi.waitFor(() => expect(events.some(event => event.type === "committed" && event.message.role === "user" && event.message.text === text)).toBe(true));
    expect(events.some(event => event.type === "agent" && event.event.type === "message_end" && event.event.presentation)).toBe(false);
    expect((await store.read()).promptPresentations || []).toHaveLength(0);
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
    expect((await store.read()).promptPresentations || []).toHaveLength(0);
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

  it.each(["reject", "slow"])("host metadata %s does not delay admission, live events, SDK completion or alter lineage", async mode => {
    let finish!: () => void;
    const { session, service, events, save } = await fixture(undefined, mode === "reject" ? async () => { throw new Error("disk full"); } : () => new Promise<void>(resolve => { finish = resolve; }));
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

  it("browser PATCH cannot spoof/remove records; unrelated, concurrent and reset operations preserve them", async () => {
    const { session, service, store, file } = await fixture();
    await service.prompt(session.sessionId, { message: text, mode: "steer", attachments: [], waitFor: "admission", presentation: trusted });
    await vi.waitFor(async () => expect((await store.read()).promptPresentations).toHaveLength(1));
    const before = await store.read();
    for (const records of [[], [{ ...before.promptPresentations![0], sourceSessionId: "forged" }]]) await expect(store.patch({ expectedRevision: before.revision, promptPresentations: records })).rejects.toMatchObject({ status: 400 });
    await store.patch({ expectedRevision: before.revision, pinnedFolders: ["/tmp/project"], sessionOrigins: [] });
    const record = before.promptPresentations![0];
    const snapshot = await store.read();
    const results = await Promise.allSettled([store.setPromptPresentation({ ...record, entryId: "another-entry" }), store.patch({ expectedRevision: snapshot.revision, favoriteFolders: ["/tmp/other"] })]);
    expect(results[0].status).toBe("fulfilled");
    expect((await store.read()).promptPresentations).toHaveLength(2);
    await store.reset();
    expect((await createSessionUiStateStore(file).read()).promptPresentations).toHaveLength(2);
  });
});
