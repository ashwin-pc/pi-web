import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelSettings } from "../src/models/modelSettings.js";
import { createSessions } from "../src/sessions/sessionDrawer.js";
import * as sessionInspector from "../src/sessions/sessionInspector.js";
import * as folderPicker from "../src/files/folderPicker.js";
import * as icons from "../src/app/icons.js";
import * as focus from "../src/app/focus.js";
import * as overviewGesture from "../src/sessions/overviewGesture.js";
import {
  activeSessionState, captureSessionSnapshotRequest, mergeSessionInfo, patchSessionRuntime,
  reduceSessionSnapshot, removeSessionState, replaceSessionRuntime,
  selectSession, setSessionStats, type SessionStateController,
} from "../src/app/sessionState.js";
import type { AppElements } from "../src/app/elements.js";
import type { ApiClient } from "../src/app/api.js";
import { createAppState, writeActiveSessionIdToUrl, type AppState } from "../src/app/types.js";

// Rootless FRONTEND component/dependency inputs, not SDK events/history/proof.
function componentState(): AppState {
  // The public frontend factory reads URL/history and legacy preferences, not a server/SDK.
  const location = new URL("http://frontend.invalid/?sessionId=owner-a");
  const history = { state: {} };
  const storage = { getItem: () => null, setItem: vi.fn() };
  vi.stubGlobal("location", location); vi.stubGlobal("history", history); vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { location, history, localStorage: storage });
  const state = createAppState();
  // Scenario-only controls; preserve every factory-created registry/default collection.
  // The factory shares default settings, so copy just the edited settings branch first.
  state.settings = { ...state.settings, defaults: { ...state.settings.defaults, pinNewSessions: true } };
  state.currentThinkingLevel = "balanced";
  state.currentModelKey = "replacement/model"; state.currentModelDisplay = "Replacement";
  reduceSessionSnapshot(state, {
    sessionId: "owner-a", sessionName: "original", cwd: "/kept",
    model: { provider: "replacement", id: "model", name: "Replacement" }, thinkingLevel: "balanced",
  });
  selectSession(state, "owner-a");
  // Main renderActiveSessionMetadata projects this same canonical public selector.
  Object.defineProperty(state, "currentCwd", { configurable: true, get: () => activeSessionState(state)?.cwd || "" });
  return state;
}
function controller(state: AppState): SessionStateController {
  return {
    activate: id => { selectSession(state, id); },
    captureSnapshotRequest: id => captureSessionSnapshotRequest(state, id),
    applySnapshot: (value, options) => {
      const view = reduceSessionSnapshot(state, value, state.currentSessionId, options?.request);
      // Main's canonical acceptance owner reduces FIRST and only then activates.
      if (view && options?.activate && state.mainView.kind === "conversation") selectSession(state, view.id);
      return view;
    },
    mergeSessionInfo: (value, request) => mergeSessionInfo(state, value, request),
    patchRuntime: (id, value) => patchSessionRuntime(state, id, value),
    replaceRuntime: (id, value) => replaceSessionRuntime(state, id, value),
    updateStats: (id, value) => { setSessionStats(state, id, value); },
    remove: id => removeSessionState(state, id),
  };
}
const api: ApiClient = { clientId: "frontend-unit", headers: () => ({}), wsUrl: async () => new URL("ws://frontend.invalid/ws") };
function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
function replaceOwner(state: AppState) {
  removeSessionState(state, "owner-a");
  reduceSessionSnapshot(state, { sessionId: "owner-a", sessionName: "replacement", cwd: "/kept" });
}
// Component-local element adapter for the REAL createSessions.init UI entry.
// It does not implement layout/SDK/history; unrelated icons/gesture surfaces are isolated.
class SessionElement {
  hidden = false; disabled = false; className = ""; title = ""; textContent = "";
  dataset: Record<string, string> = {}; children: SessionElement[] = [];
  style = { setProperty: vi.fn(), removeProperty: vi.fn() };
  private attrs = new Map<string, string>();
  private handlers = new Map<string, Array<(event: Event) => unknown>>();
  private classes = new Set<string>();
  classList = {
    add: (...names: string[]) => names.forEach(name => this.classes.add(name)),
    remove: (...names: string[]) => names.forEach(name => this.classes.delete(name)),
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, enabled?: boolean) => { const on = enabled ?? !this.classes.has(name); if (on) this.classes.add(name); else this.classes.delete(name); return on; },
  };
  addEventListener(name: string, handler: (event: Event) => unknown) { this.handlers.set(name, [...(this.handlers.get(name) || []), handler]); }
  removeEventListener() {}
  click() { return Promise.all((this.handlers.get("click") || []).map(handler => handler(new Event("click")))).then(() => undefined); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  append(...children: SessionElement[]) { this.children.push(...children); }
  appendChild(child: SessionElement) { this.children.push(child); return child; }
  prepend(...children: SessionElement[]) { this.children.unshift(...children); }
  replaceChildren(...children: SessionElement[]) { this.children = children; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(node: unknown): boolean { return node === this || this.children.some((child): boolean => child.contains(node)); }
  scrollIntoView() {}
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }; }
}
function sessionUi(state: AppState, pending: ReturnType<typeof deferredResponse>, initialUrl = "http://frontend.invalid/?sessionId=owner-a") {
  const inspector = { attach: vi.fn(), openAt: vi.fn(), close: vi.fn() } satisfies ReturnType<typeof sessionInspector.buildSessionInspector>;
  const buildInspector = vi.spyOn(sessionInspector, "buildSessionInspector").mockReturnValue(inspector);
  const events: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(() => pending.promise);
  const location = new URL(initialUrl); let historyState: unknown = {};
  const navigate = (value: unknown, url: string | URL | null | undefined) => {
    historyState = value; if (url !== undefined && url !== null) location.href = new URL(String(url), location).href;
    events.push("url");
  };
  const pushState = vi.fn((value: unknown, _unused: string, url?: string | URL | null) => { navigate(value, url); });
  const replaceState = vi.fn((value: unknown, _unused: string, url?: string | URL | null) => { navigate(value, url); });
  const setItem = vi.fn(() => { events.push("remember"); });
  const matchMedia = vi.fn((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(() => true),
  } satisfies MediaQueryList));
  vi.stubGlobal("fetch", fetch);
  const history = { get state() { return historyState; }, pushState, replaceState };
  const storage = { getItem: () => null, setItem };
  const requestFrame = vi.fn(() => 0);
  vi.stubGlobal("window", { location, history, localStorage: storage, matchMedia, requestAnimationFrame: requestFrame, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", history);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("MutationObserver", class { observe() {} });
  vi.stubGlobal("document", { body: new SessionElement(), activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), createElement: () => new SessionElement() });
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  vi.spyOn(icons, "setIcon").mockImplementation(() => {});
  vi.spyOn(icons, "iconElement").mockImplementation(() => new SessionElement() as unknown as ReturnType<typeof icons.iconElement>);
  vi.spyOn(focus, "blurActiveEditableOnMobile").mockImplementation(() => false);
  vi.spyOn(overviewGesture, "installOverviewGesture").mockImplementation(() => () => {});
  let picker: Parameters<typeof folderPicker.openFolderPicker>[0] | undefined;
  const pickerHandle = { close: vi.fn() } satisfies ReturnType<typeof folderPicker.openFolderPicker>;
  vi.spyOn(folderPicker, "openFolderPicker").mockImplementation(options => { picker = options; return pickerHandle; });
  const nodes = {
    sessionDrawer: new SessionElement(), sessionListEl: new SessionElement(), sessionBarEl: new SessionElement(), sessionButton: new SessionElement(), sessionBackdrop: new SessionElement(),
    sessionNewButton: new SessionElement(), sessionCloseButton: new SessionElement(), sessionDrawerSettingsButton: new SessionElement(), sessionDrawerInfoButton: new SessionElement(),
    currentSessionBucketButton: new SessionElement(), newSessionHeaderButton: new SessionElement(), emptyCwdButton: new SessionElement(),
    emptyCwdChooserEl: new SessionElement(), emptyCwdPathEl: new SessionElement(), messagesEl: new SessionElement(),
  };
  nodes.sessionDrawer.hidden = true; nodes.emptyCwdPathEl.textContent = "replacement path";
  const clearMessages = vi.fn(); const refreshState = vi.fn(async () => undefined);
  const refreshModels = vi.fn(async () => undefined); const refreshMessages = vi.fn(async () => undefined);
  const updateThinkingOptions = vi.fn(); const addMessage = vi.fn();
  const restoreTranscript = vi.fn(); const checkpointTranscript = vi.fn(() => ({ restore: restoreTranscript }));
  const canonical = controller(state);
  const applySnapshot = vi.fn<SessionStateController["applySnapshot"]>((value, options) => {
    const view = canonical.applySnapshot(value, options); events.push(view ? "snapshot:accepted" : "snapshot:rejected"); return view;
  });
  const hydrateConversation = vi.fn<Parameters<typeof createSessions>[0]["hydrateConversation"]>(async ownsNavigation => ownsNavigation());
  const presentOverview = vi.fn<Parameters<typeof createSessions>[0]["presentOverview"]>();
  const options = {
    state, sessionState: { ...canonical, applySnapshot }, api, elements: nodes as unknown as AppElements,
    clearMessages, refreshState, refreshModels, refreshMessages, updateThinkingOptions, addMessage,
    hydrateConversation, presentOverview, checkpointTranscript, hasSessionDraft: () => true,
  } satisfies Parameters<typeof createSessions>[0];
  const sessions = createSessions(options);
  sessions.init(); // registers actual emptyCwdButton and New handlers, not a private test facade
  // Setup may attach the current tab/paint UI. The operation's own effects start below.
  for (const spy of [pushState, replaceState, setItem, inspector.attach, inspector.openAt, inspector.close]) spy.mockClear();
  events.length = 0;
  return {
    sessions, nodes, events, fetch, applySnapshot, pushState, replaceState, setItem, clearMessages, refreshState, refreshModels, refreshMessages,
    updateThinkingOptions, addMessage, buildInspector, inspector, hydrateConversation, presentOverview, checkpointTranscript, restoreTranscript, location, path: nodes.emptyCwdPathEl,
    selectCwd(cwd: string) {
      const opened = nodes.emptyCwdButton.click(); // actual click listeners run synchronously, as browser dispatch does
      if (!picker) throw new Error("Public Cwd button did not open folder picker");
      return Promise.all([opened, picker.api.select(cwd)]).then(() => undefined);
    },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("whole-view HTTP rejection at existing public component boundaries", () => {
  it("does not rebuild model/thinking controls from a catalog rejected after same-ID recreation", async () => {
    const state = componentState();
    const pending = deferredResponse();
    const fetch = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", fetch);
    const model = { textContent: "replacement models", value: "replacement/model" };
    const thinking = { textContent: "replacement levels", value: "balanced" };
    const addMessage = vi.fn();
    const settings = createModelSettings({
      state, sessionState: controller(state), api, addMessage,
      elements: { modelSelectEl: model, thinkingSelectEl: thinking } as unknown as AppElements,
    });
    const work = settings.refreshModels(); // captures the OLD actual view lifetime
    replaceOwner(state);
    pending.resolve(new Response(JSON.stringify({
      cwd: "/old", current: { provider: "old", id: "model" }, thinkingLevel: "off",
      models: [{ provider: "old", id: "model" }], thinkingLevels: ["off"],
    }), { status: 200 }));
    await work;
    expect(model).toEqual({ textContent: "replacement models", value: "replacement/model" });
    expect(thinking).toEqual({ textContent: "replacement levels", value: "balanced" });
    expect(state.sessionsById["owner-a"].name).toBe("replacement");
    expect(state.sessionsById["owner-a"].cwd).toBe("/kept");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("does not write URL, clear transcript, pin or refresh from rejected New response", async () => {
    const state = componentState();
    const pending = deferredResponse();
    const ui = sessionUi(state, pending);
    const { fetch, clearMessages, pushState, replaceState, setItem, updateThinkingOptions, refreshState, refreshModels, refreshMessages, addMessage, path, buildInspector, inspector } = ui;
    const work = ui.nodes.newSessionHeaderButton.click(); // actual registered async public New handler
    replaceOwner(state);
    pending.resolve(new Response(JSON.stringify({
      sessionId: "owner-a", sessionName: "discarded", cwd: "/new", thinkingLevels: ["off"],
    }), { status: 200 }));
    await work;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(clearMessages).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled(); expect(replaceState).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(updateThinkingOptions).not.toHaveBeenCalled();
    expect(refreshState).not.toHaveBeenCalled(); expect(refreshModels).not.toHaveBeenCalled(); expect(refreshMessages).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
    expect(path.textContent).toBe("replacement path");
    expect(state.lanes).toEqual([]); expect(state.frontWindowSessions).toEqual([]);
    expect(state.sessionsById["owner-a"].name).toBe("replacement");
    expect(buildInspector).toHaveBeenCalledTimes(1);
    expect(inspector.attach).not.toHaveBeenCalled();
    expect(inspector.openAt).not.toHaveBeenCalled();
    expect(inspector.close).not.toHaveBeenCalled();
    expect(ui.hydrateConversation).not.toHaveBeenCalled(); expect(ui.presentOverview).not.toHaveBeenCalled();
  });
  it("rejects obsolete Cwd destination before URL, remembered cwd or active SID changes", async () => {
    const state = componentState();
    reduceSessionSnapshot(state, { sessionId: "owner-b", sessionName: "old target", cwd: "/old-target" });
    const pending = deferredResponse(); const ui = sessionUi(state, pending);
    const work = ui.selectCwd("/new");
    expect(ui.fetch).toHaveBeenCalledOnce();
    removeSessionState(state, "owner-b");
    reduceSessionSnapshot(state, { sessionId: "owner-b", sessionName: "replacement target", cwd: "/kept-target" });
    pending.resolve(new Response(JSON.stringify({ state: { sessionId: "owner-b", cwd: "/new" } }), { status: 200 }));
    await work;
    expect(ui.events).toEqual(["snapshot:rejected"]);
    expect(ui.pushState).not.toHaveBeenCalled(); expect(ui.replaceState).not.toHaveBeenCalled(); expect(ui.setItem).not.toHaveBeenCalled();
    expect(state.currentSessionId).toBe("owner-a"); expect(state.currentCwd).toBe("/kept");
    expect(state.sessionsById["owner-b"].name).toBe("replacement target");
    expect(ui.clearMessages).not.toHaveBeenCalled(); expect(ui.refreshState).not.toHaveBeenCalled();
    expect(ui.refreshModels).not.toHaveBeenCalled(); expect(ui.refreshMessages).not.toHaveBeenCalled();
    expect(ui.updateThinkingOptions).not.toHaveBeenCalled(); expect(ui.addMessage).not.toHaveBeenCalled();
    expect(ui.hydrateConversation).not.toHaveBeenCalled(); expect(ui.presentOverview).not.toHaveBeenCalled();
  });

  it("accepts a new Cwd SID through the canonical unbound ticket before remembering and URL effects", async () => {
    const state = componentState(); const pending = deferredResponse(); const ui = sessionUi(state, pending);
    const work = ui.selectCwd("/new");
    expect(ui.fetch).toHaveBeenCalledOnce();
    pending.resolve(new Response(JSON.stringify({ state: { sessionId: "owner-b", sessionName: "accepted", cwd: "/new" } }), { status: 200 }));
    await work;
    expect(ui.events).toEqual(["snapshot:accepted", "remember", "url"]);
    expect(state.currentSessionId).toBe("owner-b"); expect(state.currentCwd).toBe("/new");
    expect(ui.applySnapshot).toHaveBeenCalledOnce(); expect(ui.setItem).toHaveBeenCalledOnce();
    expect(ui.pushState).toHaveBeenCalledOnce(); expect(ui.replaceState).not.toHaveBeenCalled();
    expect(ui.refreshModels).toHaveBeenCalledOnce(); expect(ui.refreshMessages).toHaveBeenCalledOnce();
    expect(ui.clearMessages).not.toHaveBeenCalled(); expect(ui.addMessage).not.toHaveBeenCalled();
    expect(ui.hydrateConversation).not.toHaveBeenCalled(); expect(ui.presentOverview).not.toHaveBeenCalled();
  });

});

// Supplemental SOURCE contracts, explicitly NOT executed DOM/navigation paths.
// main boots the complete app on import; no new test-only app facade/export is
// introduced just to claim dynamic rerun/cwd/open coverage.
describe("owned foreground open recovery at the public session entry point", () => {
  it.each(["mismatched response", "recreated target"])("restores a ready origin after an owned %s", async kind => {
    const state = componentState(); state.initialSyncComplete = true;
    reduceSessionSnapshot(state, { sessionId: "owner-b", sessionName: "original target", cwd: "/target" });
    const pending = deferredResponse(); const ui = sessionUi(state, pending); ui.sessions.finishTranscriptLoading();
    ui.fetch.mockImplementation(input => String(input) === "/api/sessions/open"
      ? pending.promise : Promise.resolve(Response.json({ sessionId: "owner-a" })));
    const opening = ui.sessions.openSessionById("owner-b");
    const optimistic = { id: state.currentSessionId, url: ui.location.href };
    if (kind === "recreated target") {
      removeSessionState(state, "owner-b");
      reduceSessionSnapshot(state, { sessionId: "owner-b", sessionName: "replacement target", cwd: "/replacement" });
    }
    pending.resolve(Response.json({ sessionId: kind === "mismatched response" ? "unexpected-owner" : "owner-b", sessionName: "stale target", cwd: "/wrong" }));
    await opening; // Actual public handler, including owned rollback, has returned.
    expect(optimistic.id).toBe("owner-b"); expect(optimistic.url).toContain("sessionId=owner-b");
    expect(state.currentSessionId).toBe("owner-a"); expect(ui.location.href).toContain("sessionId=owner-a");
    expect(ui.checkpointTranscript).toHaveBeenCalledOnce(); expect(ui.restoreTranscript).toHaveBeenCalledOnce();
    expect(ui.addMessage).toHaveBeenCalledWith("system", "Unable to load session", "error");
    expect(ui.hydrateConversation).not.toHaveBeenCalled();
    expect(ui.fetch.mock.calls.filter(([input]) => String(input).includes("session-ui-state/read"))).toHaveLength(0);
    if (kind === "recreated target") expect(state.sessionsById["owner-b"].name).toBe("replacement target");
  });
  it("never restores the old origin over a newer canonical foreground selection", async () => {
    const state = componentState(); state.initialSyncComplete = true;
    const pending = deferredResponse(); const ui = sessionUi(state, pending);
    ui.fetch.mockImplementation(input => String(input) === "/api/sessions/open"
      ? pending.promise : Promise.resolve(Response.json({ sessionId: "owner-a" })));
    const opening = ui.sessions.openSessionById("owner-b");
    reduceSessionSnapshot(state, { sessionId: "owner-c", sessionName: "new foreground", cwd: "/chosen" });
    selectSession(state, "owner-c"); writeActiveSessionIdToUrl("owner-c", "push");
    pending.resolve(Response.json({ sessionId: "owner-b", sessionName: "old target" })); await opening;
    expect(state.currentSessionId).toBe("owner-c"); expect(ui.location.href).toContain("sessionId=owner-c");
    expect(ui.restoreTranscript).not.toHaveBeenCalled(); expect(ui.addMessage).not.toHaveBeenCalled();
    expect(ui.applySnapshot).not.toHaveBeenCalled();
  });
  it("retains the ready origin when a newer open starts during rollback", async () => {
    const state = componentState(); state.initialSyncComplete = true;
    const first = deferredResponse(), second = deferredResponse(), rollback = deferredResponse();
    const ui = sessionUi(state, first); ui.sessions.finishTranscriptLoading();
    let observedRollback!: () => void; const rollbackStarted = new Promise<void>(resolve => { observedRollback = resolve; });
    let reads = 0;
    ui.fetch.mockImplementation((input, init) => {
      if (String(input) === "/api/sessions/open") {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        return body.sessionId === "owner-b" ? first.promise : second.promise;
      }
      if (++reads === 1) { observedRollback(); return rollback.promise; }
      return Promise.resolve(Response.json({ sessionId: "owner-a" }));
    });
    const firstOpen = ui.sessions.openSessionById("owner-b");
    let secondOpen: ReturnType<typeof ui.sessions.openSessionById> | undefined;
    try {
      first.resolve(Response.json({ sessionId: "unexpected-first" }));
      await Promise.race([rollbackStarted, firstOpen.then(() => { throw new Error("Open returned before the required rollback read"); })]);
      secondOpen = ui.sessions.openSessionById("owner-c");
      rollback.resolve(Response.json({ sessionId: "owner-a" })); await firstOpen;
      expect(state.currentSessionId).toBe("owner-c"); expect(ui.restoreTranscript).not.toHaveBeenCalled();
      second.resolve(Response.json({ sessionId: "unexpected-second" })); await secondOpen;
      expect(state.currentSessionId).toBe("owner-a"); expect(ui.location.href).toContain("sessionId=owner-a");
      expect(ui.checkpointTranscript).toHaveBeenCalledOnce(); expect(ui.restoreTranscript).toHaveBeenCalledOnce();
      expect(ui.addMessage).toHaveBeenCalledTimes(1);
      expect(ui.addMessage).toHaveBeenCalledWith("system", "Unable to load session", "error");
    } finally {
      first.resolve(Response.json({ sessionId: "unexpected-first" }));
      second.resolve(Response.json({ sessionId: "unexpected-second" }));
      rollback.resolve(Response.json({ sessionId: "owner-a" }));
      await Promise.allSettled(secondOpen ? [firstOpen, secondOpen] : [firstOpen]);
    }
  });
});

describe("supplemental acceptance-propagation wiring contracts",  () => {
  const source = (path: string) => readFile(new URL(`../src/${path}`, import.meta.url), "utf8");
  it("gates model POST response effects inside try, retaining finally cleanup", async () => {
    const text = await source("models/modelSettings.ts");
    const post = text.slice(text.indexOf("  async function setModelFromControls("), text.indexOf("  function init("));
    expect(post).toContain("const view = sessionState.applySnapshot(data, { request });\n      if (!view) return;\n      if (sessionId !== state.currentSessionId) return;\n      updateThinkingOptions");
    expect(post).toContain("} finally {");
    expect(post).toContain("finish();");
    // Cleanup is now session-owned so an obsolete setup cannot unlock another
    // session's in-flight selection. It still clears the final owner's lock.
    expect(text).toContain("else pendingOperations.delete(key);");
    expect(text).toContain("else pendingSelections.delete(key);");
    expect(text).toContain("elements.modelSelectEl.disabled = busy;");
    expect(text).toContain("else delete elements.formEl.dataset.modelSelectionPending;");
  });
  it("accepts Cwd/New before URL/loading/pins and differentiates obsolete open from failed rollback", async () => {
    const text = await source("sessions/sessionDrawer.ts");
    const cwd = text.slice(text.indexOf("  async function selectSessionCwd("), text.indexOf("  function openFolderPicker("));
    expect(cwd).toMatch(/const view = sessionState\.applySnapshot\(nextState, \{ activate: true, request \}\);\s+if \(!view\) return;/);
    expect(cwd.indexOf("if (!view) return;")).toBeLessThan(cwd.indexOf("writeActiveSessionIdToUrl("));
    expect(cwd.indexOf("if (!view) return;")).toBeLessThan(cwd.indexOf("rememberSessionCwd("));
    const newRequest = text.indexOf('      const res = await fetch("/api/sessions/new"');
    expect(newRequest).toBeGreaterThan(-1);
    // Select the canonical creation branch, not the earlier cold-candidate scan.
    const start = text.slice(text.lastIndexOf("    if (!reusable) {", newRequest), text.indexOf("  function refreshSessions("));
    const rejection = start.indexOf("if (!view) return;");
    expect(rejection).toBeGreaterThan(-1);
    for (const effect of ["writeActiveSessionIdToUrl(", "rememberSessionCwd(", "markTranscriptLoading();", "clearMessages();", "pendingAutoPins.set(", "await refreshState();"]) {
      expect(start.indexOf(effect)).toBeGreaterThan(-1);
      expect(rejection).toBeLessThan(start.indexOf(effect));
    }
    const loading = text.slice(text.indexOf("  function markTranscriptLoading("), text.indexOf("  function updateEmptyCwdChooser("));
    expect(loading).toContain("transcriptLoading = true;");
    expect(loading).toContain("transcriptLoadGeneration += 1;");
    expect(loading).toContain("updateEmptyCwdChooser();");
    expect(text).toContain('if (!view) return "obsolete";');
    const open = text.slice(text.indexOf("  async function openSessionTab("), text.indexOf("  async function openSessionById("));
    const reject = open.indexOf('if (applied !== "applied") throw new Error("Unable to load session");');
    expect(reject).toBeGreaterThan(-1);
    expect(reject).toBeLessThan(open.indexOf("await startUiStateAfterAuth();"));
    const beforeReject = open.slice(open.indexOf("const applied = await applyOpenedSession"), reject);
    expect(beforeReject).not.toContain("pendingOpen = undefined;");
    expect(beforeReject).not.toContain("finishTranscriptLoading();");
    expect(open).not.toContain('return "cancelled";');
    expect(open).toContain("transaction.checkpoint.restore();"); // actual failures retain rollback
    expect(open).toContain("} finally {");
    expect(text).toContain('if (result === "failed") return;');
  });
  it("keeps Edit local and propagates rejected message navigation before rerun", async () => {
    const text = await source("main.ts");
    const navigate = text.slice(text.indexOf("async function navigateMessageActionTarget("), text.indexOf("async function handleMessageAction("));
    expect(navigate).toContain('if (data.state && !sessionState.applySnapshot(data.state, { request })) {\n    if (scope.owns()) messages.addMessage("system", unappliedServerNavigation, "error");\n    return undefined;');
    expect(navigate.indexOf("return undefined;")).toBeLessThan(navigate.indexOf("await refreshMessages();"));
    const handle = text.slice(text.indexOf("async function handleMessageAction("), text.indexOf("const quoteReplies ="));
    expect(handle).toContain("if (!scope.owns() || !data || data.cancelled) return;");
    expect(handle).toContain('if (context.editTarget) composer.stageEdit(context.editTarget, context.text);\n    return;');
    expect(handle.indexOf("composer.stageEdit(")).toBeLessThan(handle.indexOf("await navigateMessageActionTarget("));
    expect(handle).not.toContain("composer.setPromptText(");
    expect(handle.indexOf("if (!scope.owns() || !data || data.cancelled) return;")).toBeLessThan(handle.indexOf("await submitPromptFromMessageAction("));
  });
  it("gates nested command/tree state, not state-less commands or finally cleanup", async () => {
    const command = await source("composer/composer.ts");
    expect(command).toContain("if (data.state && !sessionState.applySnapshot(data.state, { activate: resetsSession, request })) return;\n    if (resetsSession) beginTranscriptLoading?.();");
    const tree = await source("tree/conversationTree.ts");
    expect(tree).toContain('if (data.state && !sessionState.applySnapshot(data.state, { request })) {\n        if (scope.owns()) setNavigationOutcome(unappliedServerNavigation);\n        return;\n      }\n      if (!scope.owns()) return;\n      composer.setPromptText');
    expect(tree).toContain("} finally {");
  });
});
