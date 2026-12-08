import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelSettings } from "../src/models/modelSettings.js";
import { createSessions } from "../src/sessions/sessionDrawer.js";
import * as sessionInspector from "../src/sessions/sessionInspector.js";
import {
  captureSessionSnapshotRequest, mergeSessionInfo, patchSessionRuntime,
  reduceSessionSnapshot, removeSessionState, replaceSessionRuntime,
  selectSession, setSessionStats, type SessionStateController,
} from "../src/app/sessionState.js";
import type { AppElements } from "../src/app/elements.js";
import type { ApiClient } from "../src/app/api.js";
import type { AppState } from "../src/app/types.js";

// Rootless FRONTEND component/dependency inputs, not SDK events/history/proof.
function componentState(): AppState {
  const state = {
    currentSessionId: "owner-a", currentCwd: "/kept", currentThinkingLevel: "balanced",
    currentModelKey: "replacement/model", currentModelDisplay: "Replacement",
    sessionsById: {}, lanes: [], pinnedSessions: [], sessionNotes: [],
    pinnedFolders: [], favoriteFolders: [], sessionMarkers: [], sessionUnreadStates: [], sessionOrigins: [],
    settings: { defaults: { pinNewSessions: true } },
  } as unknown as AppState;
  reduceSessionSnapshot(state, { sessionId: "owner-a", sessionName: "original", cwd: "/kept" });
  return state;
}
function controller(state: AppState): SessionStateController {
  return {
    activate: id => { selectSession(state, id); },
    captureSnapshotRequest: id => captureSessionSnapshotRequest(state, id),
    applySnapshot: (value, options) => reduceSessionSnapshot(state, value, state.currentSessionId, options?.request),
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
    // Isolate the unrelated inspector widget's eager document listener. Keep
    // createSessions and canonical capture/reduce/remove REAL under test.
    const inspector = { attach: vi.fn(), openAt: vi.fn(), close: vi.fn() } satisfies ReturnType<typeof sessionInspector.buildSessionInspector>;
    const buildInspector = vi.spyOn(sessionInspector, "buildSessionInspector").mockReturnValue(inspector);
    const state = componentState();
    const pending = deferredResponse();
    const fetch = vi.fn(() => pending.promise);
    const pushState = vi.fn(); const replaceState = vi.fn(); const setItem = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("window", { location: { search: "?sessionId=owner-a" } });
    vi.stubGlobal("location", { href: "http://frontend.invalid/?sessionId=owner-a" });
    vi.stubGlobal("history", { state: {}, pushState, replaceState });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem });
    vi.stubGlobal("MutationObserver", class { observe() {} });
    const clearMessages = vi.fn(); const refreshState = vi.fn(async () => undefined);
    const refreshModels = vi.fn(async () => undefined); const refreshMessages = vi.fn(async () => undefined);
    const updateThinkingOptions = vi.fn(); const addMessage = vi.fn();
    const path = { textContent: "replacement path" };
    const sessions = createSessions({
      state, sessionState: controller(state), api,
      elements: { sessionDrawer: { hidden: true }, emptyCwdChooserEl: {}, emptyCwdPathEl: path, messagesEl: { children: [] } } as unknown as AppElements,
      clearMessages, refreshState, refreshModels, refreshMessages, updateThinkingOptions, addMessage,
      refreshSessionTitle: async () => undefined, checkpointTranscript: () => ({ restore: vi.fn() }),
      hasSessionDraft: () => true,
    });
    const work = sessions.startNewSession("/new");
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
    expect(state.lanes).toEqual([]); expect(state.pinnedSessions).toEqual([]);
    expect(state.sessionsById["owner-a"].name).toBe("replacement");
    expect(buildInspector).toHaveBeenCalledTimes(1);
    expect(inspector.attach).not.toHaveBeenCalled();
    expect(inspector.openAt).not.toHaveBeenCalled();
    expect(inspector.close).not.toHaveBeenCalled();
  });
});

// Supplemental SOURCE contracts, explicitly NOT executed DOM/navigation paths.
// main boots the complete app on import; no new test-only app facade/export is
// introduced just to claim dynamic rerun/cwd/open coverage.
describe("supplemental acceptance-propagation wiring contracts", () => {
  const source = (path: string) => readFile(new URL(`../src/${path}`, import.meta.url), "utf8");
  it("gates model POST response effects inside try, retaining finally cleanup", async () => {
    const text = await source("models/modelSettings.ts");
    const post = text.slice(text.indexOf("  async function setModelFromControls("), text.indexOf("  function init("));
    expect(post).toContain("const view = sessionState.applySnapshot(data, { request });\n      if (!view) return;\n      updateThinkingOptions");
    expect(post).toContain("} finally {");
    expect(post).toContain("elements.modelSelectEl.disabled = false;");
  });
  it("accepts Cwd/New before URL/loading/pins and differentiates obsolete open from failed rollback", async () => {
    const text = await source("sessions/sessionDrawer.ts");
    const cwd = text.slice(text.indexOf("  async function selectSessionCwd("), text.indexOf("  function openFolderPicker("));
    expect(cwd).toContain("const view = sessionState.applySnapshot(nextState, { activate: true, request });\n    if (!view) return;");
    expect(cwd.indexOf("if (!view) return;")).toBeLessThan(cwd.indexOf("writeActiveSessionIdToUrl("));
    expect(cwd.indexOf("if (!view) return;")).toBeLessThan(cwd.indexOf("rememberSessionCwd("));
    const start = text.slice(text.indexOf("    if (!reusable) {"), text.indexOf("  function refreshSessions("));
    const rejection = start.indexOf("if (!view) return;");
    expect(rejection).toBeGreaterThan(-1);
    for (const effect of ["writeActiveSessionIdToUrl(", "beginTranscriptLoading();", "clearMessages();", "pendingAutoPins.set(", "await refreshState();"])
      expect(rejection).toBeLessThan(start.indexOf(effect));
    expect(text).toContain('if (!view) return "obsolete";');
    const open = text.slice(text.indexOf("  async function openSessionTab("), text.indexOf("  async function openSessionById("));
    const cancel = open.slice(open.indexOf('if (applied === "obsolete")'), open.indexOf('if (applied !== "applied")'));
    expect(cancel).toContain('return "cancelled";');
    expect(cancel).toContain("pendingOpen = undefined;");
    expect(cancel).not.toContain("checkpoint.restore");
    expect(cancel).not.toContain("writeActiveSessionIdToUrl");
    expect(open).toContain('if (applied !== "applied") throw new Error("Unable to load session");');
    expect(open).toContain("transaction.checkpoint.restore();"); // actual failures retain rollback
    expect(open).toContain("} finally {");
    expect(text).toContain('if (result === "failed" || result === "cancelled") return;');
  });
  it("propagates rejected message navigation through caller before edit/rerun", async () => {
    const text = await source("main.ts");
    const navigate = text.slice(text.indexOf("async function navigateMessageActionTarget("), text.indexOf("async function handleMessageAction("));
    expect(navigate).toContain("if (data.state && !sessionState.applySnapshot(data.state, { request })) return undefined;");
    expect(navigate.indexOf("return undefined;")).toBeLessThan(navigate.indexOf("await refreshMessages();"));
    const handle = text.slice(text.indexOf("async function handleMessageAction("), text.indexOf("const quoteReplies ="));
    expect(handle).toContain("if (!data || data.cancelled) return;");
    expect(handle.indexOf("if (!data || data.cancelled) return;")).toBeLessThan(handle.indexOf("composer.setPromptText("));
    expect(handle.indexOf("if (!data || data.cancelled) return;")).toBeLessThan(handle.indexOf("await submitPromptFromMessageAction("));
  });
  it("gates nested command/tree state, not state-less commands or finally cleanup", async () => {
    const command = await source("composer/composer.ts");
    expect(command).toContain("if (data.state && !sessionState.applySnapshot(data.state, { activate: resetsSession, request })) return;\n    if (resetsSession) beginTranscriptLoading?.();");
    const tree = await source("tree/conversationTree.ts");
    expect(tree).toContain('if (data.state && !sessionState.applySnapshot(data.state, { request })) {\n        setStatus("Navigation cancelled.");\n        return;\n      }\n      composer.setPromptText');
    expect(tree).toContain("} finally {");
  });
});
