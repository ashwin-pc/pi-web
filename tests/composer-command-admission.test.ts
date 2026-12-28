import { afterEach, describe, expect, it, vi } from "vitest";
import { createComposer } from "../src/composer/composer.js";
import { captureSessionSnapshotRequest, reduceSessionSnapshot } from "../src/app/sessionState.js";

// Only unrelated DOM collaborators are stubbed. The actual submit listener,
// command parser, HTTP/error handling and state-ticket reducer run unchanged.
vi.mock("../src/composer/composerCapture.js", () => ({
  capturedTextInsertion: vi.fn(),
  createComposerCapture: () => ({ cancel: vi.fn(), setContributions: vi.fn() }),
}));
vi.mock("../src/composer/attachmentPreviews.js", () => ({
  createAttachmentPreviews: () => ({ reset: vi.fn(), reconcile: vi.fn() }),
}));
vi.mock("../src/composer/compactInteractions.js", () => ({ bindCompactInactiveAction: () => () => false }));
vi.mock("../src/app/focus.js", () => ({ focusIfKeyboardFriendly: () => true, shouldAvoidProgrammaticKeyboardFocus: () => false }));
vi.mock("../src/app/debugDiagnostics.js", () => ({ recordDebugEvent: vi.fn() }));

type Options = Parameters<typeof createComposer>[0];
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
class ElementStub {
  value = "";
  hidden = false;
  textContent = "";
  disabled = false;
  title = "";
  style = { display: "" };
  classList = { toggle: vi.fn(), contains: () => false };
  listeners = new Map<string, (event: Event) => unknown>();
  addEventListener(type: string, listener: (event: Event) => unknown) { this.listeners.set(type, listener); }
  setAttribute = vi.fn();
  contains = () => false;
}
function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}
function setup() {
  const form = new ElementStub(); const prompt = new ElementStub();
  const elements = {
    emptyCwdChooserEl: { hidden: true },
    formEl: form, promptEl: prompt, primaryButton: new ElementStub(), stopButton: new ElementStub(),
    slashCommandsEl: new ElementStub(), modelControl: new ElementStub(), attachmentsEl: new ElementStub(),
    attachButton: new ElementStub(), imageInput: new ElementStub(), queueToggle: new ElementStub(),
    expandButton: new ElementStub(), composerExtensionInputs: new ElementStub(), pendingMessagesEl: new ElementStub(),
  } as unknown as Options["elements"];
  const state = {
    currentSessionId: "session-a", sessionsById: { "session-a": { id: "session-a", capabilities: { compaction: true } } },
    attachedImages: [], initialSyncComplete: true, wsHasOpened: true, queueMode: "steer",
  } as unknown as Options["state"];
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("window", { addEventListener: vi.fn(), requestAnimationFrame: vi.fn() });
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: vi.fn() });
  const command = deferred<Response>(); const commandStarted = deferred<void>();
  const models = deferred<void>(); const modelsStarted = deferred<void>();
  const history = deferred<void>(); const historyApplied = vi.fn();
  // Opaque existing terminal-refresh dependency boundary, not fake SDK history,
  // events or a reimplementation of MessageList's serial-admission algorithm.
  const refreshMessages = vi.fn(async () => { await history.promise; historyApplied(); });
  const refreshModels = vi.fn(async () => { modelsStarted.resolve(undefined); await models.promise; });
  const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const path = String(input);
    if (path.startsWith("/api/commands?")) return response({ commands: [
      { name: "compact", source: "web" }, { name: "model", source: "web" },
      { name: "reload", source: "web" }, { name: "commands", source: "web" },
    ] });
    if (path === "/api/command") { commandStarted.resolve(undefined); return command.promise; }
    throw new Error(`Unexpected frontend request: ${path}`);
  });
  vi.stubGlobal("fetch", fetcher);
  const messages = vi.fn();
  const sessionState = {
    captureSnapshotRequest: vi.fn((id?: string) => captureSessionSnapshotRequest(state, id)),
    applySnapshot: vi.fn((value: unknown, options?: Parameters<Options["sessionState"]["applySnapshot"]>[1]) =>
      reduceSessionSnapshot(state, value, state.currentSessionId, options?.request)),
  } as unknown as Options["sessionState"];
  const composer = createComposer({
    state, elements, api: { headers: () => ({}) } as Options["api"], addMessage: messages,
    sessionState, updateThinkingOptions: vi.fn(), refreshModels, refreshMessages,
    refreshState: vi.fn(async () => undefined), startNewSession: vi.fn(async () => undefined),
    onSessionUiStateWarning: vi.fn(),
    quoteReplies: { prepareSubmission: () => undefined, hasDrafts: () => false } as unknown as Options["quoteReplies"],
    drafts: { attachInitialSession: vi.fn(), get: () => ({ text: "", attachments: [], quoteReplies: [] }),
      update: vi.fn(), discard: vi.fn() } as unknown as Options["drafts"],
  });
  composer.init();
  function submit(text: string) {
    prompt.value = text;
    const listener = form.listeners.get("submit");
    if (!listener) throw new Error("Actual composer submit listener missing");
    return Promise.resolve(listener(new Event("submit", { cancelable: true })));
  }
  return { state, submit, messages, fetcher, command, commandStarted, models, modelsStarted,
    refreshModels, refreshMessages, history, historyApplied, sessionState };
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("background compaction admission presentation ownership", () => {
  it.each(["pending", "applied"] as const)("does not append late admission when canonical refresh is %s", async (phase) => {
    const h = setup(); const text = "/compact Preserve evidence";
    const submitting = h.submit(text); await h.commandStarted.promise;
    const reconciling = h.refreshMessages(); // Existing terminal consumer seam; no SDK event fabrication.
    if (phase === "applied") { h.history.resolve(undefined); await reconciling; }
    h.command.resolve(response({ ok: true, state: { sessionId: "session-a" }, message: "Admission response" }));
    await h.modelsStarted.promise;
    expect(h.messages.mock.calls).toEqual([["system", `› ${text}`]]);
    h.models.resolve(undefined); await submitting;
    // addMessage is the actual transcript-mutation/scroll dependency. No call
    // may invalidate a pending refresh OR append after its canonical apply.
    expect(h.messages.mock.calls).toEqual([["system", `› ${text}`]]);
    expect(h.refreshModels).toHaveBeenCalledTimes(1);
    expect(h.refreshMessages).toHaveBeenCalledTimes(1); // Only the existing terminal seam invoked above.
    expect(h.fetcher.mock.calls.map(([path]) => String(path))).toEqual(["/api/commands?sessionId=session-a", "/api/command"]);
    if (phase === "pending") { expect(h.historyApplied).not.toHaveBeenCalled(); h.history.resolve(undefined); await reconciling; }
    expect(h.historyApplied).toHaveBeenCalledTimes(1);
  });

  it("classifies the parsed command name, never admission-message text", async () => {
    const h = setup(); const submitting = h.submit("///CoMpAcT Preserve evidence");
    await h.commandStarted.promise;
    h.command.resolve(response({ ok: true, message: "Arbitrary translated admission" }));
    await h.modelsStarted.promise; h.models.resolve(undefined); await submitting;
    expect(h.messages.mock.calls).toEqual([["system", "› ///CoMpAcT Preserve evidence"]]);
  });

  it.each(["/model fixture/model", "/reload", "/commands"])("preserves noncompact success and existing refresh ordering: %s", async (text) => {
    const h = setup(); const submitting = h.submit(text); await h.commandStarted.promise;
    h.command.resolve(response({ ok: true, message: "Compaction started." }));
    await h.modelsStarted.promise;
    expect(h.messages).toHaveBeenCalledTimes(1);
    h.models.resolve(undefined); await submitting;
    expect(h.messages.mock.calls).toEqual([["system", `› ${text}`], ["system", "Compaction started."]]);
    expect(h.refreshModels).toHaveBeenCalledTimes(1); expect(h.refreshMessages).not.toHaveBeenCalled();
    expect(h.fetcher.mock.calls.filter(([path]) => String(path).startsWith("/api/commands?")))
      .toHaveLength(text === "/model fixture/model" ? 1 : 2);
  });

  it.each([500, 200])("keeps actual response failure feedback (HTTP status %s)", async (status) => {
    const h = setup(); const submitting = h.submit("/compact"); await h.commandStarted.promise;
    h.command.resolve(response({ ok: false, error: "Compaction admission rejected" }, status)); await submitting;
    expect(h.messages).toHaveBeenLastCalledWith("system", "Compaction admission rejected", "error");
    expect(h.refreshModels).not.toHaveBeenCalled(); expect(h.refreshMessages).not.toHaveBeenCalled();
  });

  it("keeps unsupported capability feedback before command admission", async () => {
    const h = setup(); h.state.sessionsById["session-a"].capabilities!.compaction = false;
    await h.submit("/compact");
    expect(h.messages).toHaveBeenLastCalledWith("system", "Compaction is not supported by this harness.", "error");
    expect(h.fetcher.mock.calls.map(([path]) => String(path))).toEqual(["/api/commands?sessionId=session-a"]);
    expect(h.refreshModels).not.toHaveBeenCalled();
  });

  it("preserves model-refresh failure feedback rather than treating it as admission success", async () => {
    const h = setup(); const submitting = h.submit("/compact"); await h.commandStarted.promise;
    h.command.resolve(response({ ok: true, message: "Admission response" })); await h.modelsStarted.promise;
    h.models.reject(new Error("Model presentation failed")); await submitting;
    expect(h.messages).toHaveBeenLastCalledWith("system", "Model presentation failed", "error");
    expect(h.refreshMessages).not.toHaveBeenCalled();
  });

  it("keeps actual obsolete-session-lifetime rejection before model refresh or any response message", async () => {
    const h = setup(); const submitting = h.submit("/compact"); await h.commandStarted.promise;
    // Same id, different view lifetime: exercise the real captured-ticket reducer.
    h.state.sessionsById["session-a"] = { id: "session-a" };
    h.command.resolve(response({ ok: true, state: { sessionId: "session-a" }, message: "Admission response" }));
    await submitting;
    expect(h.sessionState.applySnapshot).toHaveReturnedWith(undefined);
    expect(h.refreshModels).not.toHaveBeenCalled();
    expect(h.messages.mock.calls).toEqual([["system", "› /compact"]]);
  });
});
