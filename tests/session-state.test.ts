import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  activeSessionStats,
  captureSessionSnapshotRequest,
  mergeSessionInfo,
  removeSessionState,
  type SessionSnapshotRequest,
  patchSessionRuntime,
  reduceSessionSnapshot,
  replaceSessionRuntime,
  selectSession,
  sessionRuntime,
  setSessionStats,
} from "../src/app/sessionState.js";
import type { AppState } from "../src/app/types.js";

function stateWithActive(sessionId = "session-a") {
  return { currentSessionId: sessionId, sessionsById: {} } as AppState;
}

function snapshot(sessionId: string, isCompacting: boolean, percent: number) {
  return {
    sessionId,
    sessionTitle: sessionId,
    cwd: `/tmp/${sessionId}`,
    model: { provider: "mock", id: "model", name: "Mock Model" },
    thinkingLevel: "off",
    stats: { contextUsage: { tokens: percent, contextWindow: 100, percent } },
    queue: { steering: [], followUp: [] },
    isStreaming: false,
    isRetrying: false,
    isCompacting,
    runtime: {
      loaded: true,
      isRunning: isCompacting,
      isStreaming: false,
      isRetrying: false,
      isCompacting,
      pendingMessageCount: 0,
    },
  };
}

describe("session state store", () => {
  it("rejects an older prepared-draft context as one whole snapshot", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, { ...snapshot('session-a', false, 0), harnessId: 'native', isCreationDraft: true, creationRevision: 2, modelSelectionInvalid: true });
    const accepted = state.sessionsById['session-a'];
    expect(reduceSessionSnapshot(state, { ...snapshot('session-a', true, 99), cwd: '/obsolete', isCreationDraft: true, creationRevision: 1, modelSelectionInvalid: false })).toBeUndefined();
    expect(state.sessionsById['session-a']).toBe(accepted);
  });
  it('clears a refused first receipt only on an authoritative unlocked snapshot', () => {
    const state = stateWithActive();
    const view = { ...snapshot('session-a', false, 0), isCreationDraft: false };
    const pending = { id: 'attempt', status: 'pending' };
    reduceSessionSnapshot(state, { ...view, creationLocked: true, creationSubmission: pending });
    reduceSessionSnapshot(state, { sessionId: 'session-a', isStreaming: false });
    expect(state.sessionsById['session-a'].creationSubmission).toEqual(pending);
    reduceSessionSnapshot(state, { ...view, creationLocked: false });
    expect(state.sessionsById['session-a'].creationSubmission).toBeUndefined();
  });
  it("cannot resurrect preparation from replay after native first admission", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, { ...snapshot('session-a', false, 0), isCreationDraft: false, activeExecution: { id: 'running' } });
    const admitted = state.sessionsById['session-a'];
    expect(reduceSessionSnapshot(state, { ...snapshot('session-a', false, 0), isCreationDraft: true, creationRevision: 3 })).toBeUndefined();
    expect(state.sessionsById['session-a']).toBe(admitted); expect(admitted.activeExecution?.id).toBe('running');
  });
  it("keeps complete stats and runtime projections keyed by session", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", true, 82));
    reduceSessionSnapshot(state, snapshot("session-b", false, 24));

    expect(state.sessionsById["session-a"].snapshotLoaded).toBe(true);
    expect(state.sessionsById["session-a"].runtime?.isCompacting).toBe(true);
    expect(state.sessionsById["session-b"].runtime?.isCompacting).toBe(false);

    selectSession(state, "session-b");
    expect(sessionRuntime(state).isCompacting).toBe(false);
    expect(activeSessionStats(state)?.contextUsage?.percent).toBe(24);

    selectSession(state, "session-a");
    expect(sessionRuntime(state).isCompacting).toBe(true);
    expect(activeSessionStats(state)?.contextUsage?.percent).toBe(82);
  });

  it("clears optional metadata omitted by a later complete snapshot", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, { ...snapshot("session-a", false, 20), sessionName: "Named session" });
    const { model: _model, ...withoutModel } = snapshot("session-a", false, 20);

    reduceSessionSnapshot(state, { ...withoutModel, sessionTitle: "Fallback title" });

    expect(state.sessionsById["session-a"].name).toBeUndefined();
    expect(state.sessionsById["session-a"].title).toBe("Fallback title");
    expect(state.sessionsById["session-a"].model).toBeUndefined();
  });

  it("treats legacy snapshots without queue data as complete", () => {
    const state = stateWithActive();
    const { queue: _queue, ...legacySnapshot } = snapshot("session-a", false, 20);

    reduceSessionSnapshot(state, {
      ...legacySnapshot,
      webContributions: [
        { version: 1, key: "footer", slot: "footer", kind: "static", view: { kind: "text", lines: ["ready"] } },
        { version: 1, key: "notes", slot: "panel", kind: "rendered", title: "Notes", label: "Notepad", icon: "notebook-pen" },
      ],
    });

    expect(state.sessionsById["session-a"].snapshotLoaded).toBe(true);
    expect(state.sessionsById["session-a"].queue).toEqual({ steering: [], followUp: [] });
    expect(state.sessionsById["session-a"].webContributions).toHaveLength(2);
  });

  it("updates a background runtime without changing the active projection", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    reduceSessionSnapshot(state, snapshot("session-b", false, 30));

    const transition = patchSessionRuntime(state, "session-b", {
      isStreaming: true,
      startedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(transition.isActive).toBe(false);
    expect(sessionRuntime(state, "session-b").isRunning).toBe(true);
    expect(sessionRuntime(state).isRunning).toBe(false);
  });

  it("updates stats without disturbing the session runtime", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", true, 82));

    setSessionStats(state, "session-a", {
      contextUsage: { tokens: 10, contextWindow: 100, percent: 10 },
      conversationMessages: 1,
    });

    expect(activeSessionStats(state)?.contextUsage?.percent).toBe(10);
    expect(activeSessionStats(state)?.conversationMessages).toBe(1);
    expect(sessionRuntime(state).isCompacting).toBe(true);
  });

  it("replaces completed runtime state instead of retaining stale flags or timestamps", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", true, 82));
    patchSessionRuntime(state, "session-a", { startedAt: "2026-01-01T00:00:00.000Z" });

    replaceSessionRuntime(state, "session-a", {
      loaded: true,
      isRunning: false,
      isStreaming: false,
      isRetrying: false,
      isCompacting: false,
      pendingMessageCount: 0,
    });

    expect(sessionRuntime(state)).toMatchObject({
      isRunning: false,
      isStreaming: false,
      isRetrying: false,
      isCompacting: false,
    });
    expect(sessionRuntime(state).startedAt).toBeUndefined();
  });
});

// Rootless frontend state/protocol inputs, NOT SDK history/lifecycle proof.
describe("HTTP snapshot runtime and pending-queue freshness", () => {
  function apply(state: AppState, value: unknown, request: SessionSnapshotRequest) {
    return reduceSessionSnapshot(state, value, state.currentSessionId, request);
  }
  function row(isCompacting: boolean) {
    return { id: "session-a", created: "", modified: "", isCurrent: true, runtime: snapshot("session-a", isCompacting, 20).runtime };
  }

  it("retains newer false runtime/queues but applies late metadata and ORIGINAL DTO completeness", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, { ...snapshot("session-a", true, 80), sessionName: "old", queue: { steering: ["old"], followUp: [] } });
    const request = captureSessionSnapshotRequest(state, "session-a");
    replaceSessionRuntime(state, "session-a", { pendingMessageCount: 0 });
    reduceSessionSnapshot(state, { sessionId: "session-a", queue: { steering: [], followUp: ["new"] } });
    const runtime = state.sessionsById["session-a"].runtime;
    const queue = state.sessionsById["session-a"].queue;
    const { model: _model, ...late } = snapshot("session-a", true, 17);
    apply(state, { ...late, sessionTitle: "late metadata", thinkingLevel: "high", capabilities: { queue: true }, webContributions: ["late"] }, request);
    const view = state.sessionsById["session-a"];
    expect(view.runtime).toBe(runtime);
    expect(view.queue).toBe(queue);
    expect(view.runtime?.isCompacting).toBe(false);
    expect(view.runtime?.pendingMessageCount).toBe(0);
    expect(view).toMatchObject({ title: "late metadata", cwd: "/tmp/session-a", thinkingLevel: "high", capabilities: { queue: true }, webContributions: ["late"], snapshotLoaded: true });
    expect(view.name).toBeUndefined();
    expect(view.model).toBeUndefined();
    expect(view.stats?.contextUsage?.percent).toBe(17);
  });

  it("allows a new true resync after false but equal-value local false invalidates an earlier request", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    const old = captureSessionSnapshotRequest(state, "session-a");
    replaceSessionRuntime(state, "session-a", snapshot("session-a", false, 20).runtime);
    apply(state, snapshot("session-a", true, 20), old);
    expect(sessionRuntime(state).isCompacting).toBe(false);
    const fresh = captureSessionSnapshotRequest(state, "session-a");
    apply(state, snapshot("session-a", true, 20), fresh);
    expect(sessionRuntime(state).isCompacting).toBe(true);
  });

  it("uses last APPLIED order: B then late A refuses A, but A then B accepts B", () => {
    for (const reverse of [false, true]) {
      const state = stateWithActive();
      reduceSessionSnapshot(state, snapshot("session-a", false, 20));
      const a = captureSessionSnapshotRequest(state, "session-a");
      const b = captureSessionSnapshotRequest(state, "session-a");
      if (reverse) {
        apply(state, snapshot("session-a", false, 20), b);
        apply(state, { ...snapshot("session-a", true, 20), sessionTitle: "A metadata" }, a);
        expect(state.sessionsById["session-a"].title).toBe("A metadata");
        expect(sessionRuntime(state).isCompacting).toBe(false);
      } else {
        apply(state, snapshot("session-a", false, 20), a);
        apply(state, snapshot("session-a", true, 20), b);
        expect(sessionRuntime(state).isCompacting).toBe(true);
      }
    }
  });

  it("does not let failed or metadata/stats-only B block A", () => {
    for (const metadataOnly of [false, true]) {
      const state = stateWithActive();
      reduceSessionSnapshot(state, snapshot("session-a", false, 20));
      const a = captureSessionSnapshotRequest(state, "session-a");
      const b = captureSessionSnapshotRequest(state, "session-a");
      // Failed B has no apply. Metadata-only B has no facet to advance.
      if (metadataOnly) apply(state, { sessionId: "session-a", sessionName: "B", stats: { cost: 1 } }, b);
      apply(state, snapshot("session-a", true, 20), a);
      expect(sessionRuntime(state).isCompacting).toBe(true);
    }
  });

  it("keeps local authority per inactive owner, not per active tab", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    reduceSessionSnapshot(state, snapshot("session-b", false, 30));
    const a = captureSessionSnapshotRequest(state, "session-a");
    const b = captureSessionSnapshotRequest(state, "session-b");
    patchSessionRuntime(state, "session-b", { isCompacting: false });
    apply(state, snapshot("session-a", true, 20), a);
    apply(state, { ...snapshot("session-b", true, 30), sessionName: "B metadata" }, b);
    expect(sessionRuntime(state).isCompacting).toBe(true);
    expect(sessionRuntime(state, "session-b").isCompacting).toBe(false);
    expect(state.sessionsById["session-b"].name).toBe("B metadata");
    expect(state.currentSessionId).toBe("session-a");
  });

  it("preserves one lifetime through every view-copy commit without accidentally accepting stale requests", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    const request = captureSessionSnapshotRequest(state, "session-a");
    selectSession(state, "session-b");
    selectSession(state, "session-a");
    reduceSessionSnapshot(state, { sessionId: "session-a", sessionName: "metadata copy" });
    mergeSessionInfo(state, { id: "session-a", created: "", modified: "", isCurrent: true });
    setSessionStats(state, "session-a", { cost: 2 });
    expect(apply(state, snapshot("session-a", true, 20), request)).toBeDefined();
    expect(sessionRuntime(state).isCompacting).toBe(true);
    const beforePatch = captureSessionSnapshotRequest(state, "session-a");
    patchSessionRuntime(state, "session-a", { isCompacting: false });
    expect(apply(state, { ...snapshot("session-a", true, 20), sessionTitle: "after patch" }, beforePatch)?.title).toBe("after patch");
    expect(sessionRuntime(state).isCompacting).toBe(false);
    const beforeReplace = captureSessionSnapshotRequest(state, "session-a");
    replaceSessionRuntime(state, "session-a", {});
    expect(apply(state, { ...snapshot("session-a", true, 20), sessionTitle: "after replace" }, beforeReplace)?.title).toBe("after replace");
    expect(sessionRuntime(state).isCompacting).toBe(false);
  });

  it("invalidates captures after unexpected direct replacement, including a later canonical copy", () => {
    for (const canonicalCopy of [false, true]) {
      const state = stateWithActive(); reduceSessionSnapshot(state, snapshot("session-a", false, 20));
      const request = captureSessionSnapshotRequest(state, "session-a");
      state.sessionsById["session-a"] = { id: "session-a" };
      if (canonicalCopy) setSessionStats(state, "session-a", { cost: 3 });
      expect(apply(state, snapshot("session-a", true, 30), request)).toBeUndefined();
      expect(JSON.stringify(request)).toBe("{}"); expect(Object.getOwnPropertySymbols(request)).toHaveLength(0);
    }
  });
  it("rejects the entire obsolete known lifetime after removal or same-ID recreation, including list rows", () => {
    for (const recreate of [false, true]) {
      const state = stateWithActive();
      reduceSessionSnapshot(state, snapshot("session-a", false, 20));
      const named = captureSessionSnapshotRequest(state, "session-a");
      const list = captureSessionSnapshotRequest(state);
      removeSessionState(state, "session-a");
      if (recreate) reduceSessionSnapshot(state, { ...snapshot("session-a", false, 20), sessionTitle: "new lifetime" });
      expect(apply(state, snapshot("session-a", true, 20), named)).toBeUndefined();
      expect(mergeSessionInfo(state, row(true), list)).toBeUndefined();
      if (recreate) expect(state.sessionsById["session-a"].title).toBe("new lifetime");
      else expect(state.sessionsById["session-a"]).toBeUndefined();
    }
  });

  it("hydrates cold HTTP and permits newer HTTP discovery without wire/local authority", () => {
    const state = stateWithActive();
    const a = captureSessionSnapshotRequest(state);
    const b = captureSessionSnapshotRequest(state);
    apply(state, snapshot("session-a", false, 20), a);
    apply(state, snapshot("session-a", true, 20), b);
    expect(sessionRuntime(state).isCompacting).toBe(true);
    apply(state, snapshot("session-a", false, 20), a);
    expect(sessionRuntime(state).isCompacting).toBe(true);
  });

  it("protects initially unknown owners when hello/runtime/queue arrives first, without discarding metadata", () => {
    for (const source of ["hello", "runtime", "queue"]) {
      const state = stateWithActive();
      const request = captureSessionSnapshotRequest(state);
      if (source === "hello") reduceSessionSnapshot(state, snapshot("session-a", false, 20));
      else if (source === "runtime") replaceSessionRuntime(state, "session-a", {});
      else reduceSessionSnapshot(state, { sessionId: "session-a", queue: { steering: ["wire"], followUp: [] } });
      const previous = state.sessionsById["session-a"];
      const view = apply(state, { ...snapshot("session-a", true, 20), sessionTitle: "HTTP metadata" }, request);
      expect(view?.title).toBe("HTTP metadata");
      expect(view?.runtime).toBe(previous.runtime);
      expect(view?.queue).toBe(previous.queue);
    }
  });

  it("preserves existing unknown-owner discovery after unrelated removal and documents unknown-removal residual", () => {
    const state = stateWithActive();
    const request = captureSessionSnapshotRequest(state);
    reduceSessionSnapshot(state, snapshot("session-b", false, 20));
    removeSessionState(state, "session-b");
    expect(apply(state, snapshot("session-a", true, 20), request)).toBeDefined();
    expect(sessionRuntime(state).isCompacting).toBe(true);
    // Owner was unknown at capture: no permanent ID deletion ledger is added.
    removeSessionState(state, "session-a");
    expect(apply(state, snapshot("session-a", false, 20), request)).toBeDefined();
  });

  it("invalidates on queue-only changes and never derives count from queue length", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    const request = captureSessionSnapshotRequest(state, "session-a");
    reduceSessionSnapshot(state, { sessionId: "session-a", queue: { steering: ["one", "two"], followUp: [] } });
    expect(sessionRuntime(state).pendingMessageCount).toBe(0);
    apply(state, { ...snapshot("session-a", true, 20), runtime: { ...snapshot("session-a", true, 20).runtime, pendingMessageCount: 9 } }, request);
    expect(sessionRuntime(state).pendingMessageCount).toBe(0);
    expect(state.sessionsById["session-a"].queue?.steering).toEqual(["one", "two"]);
    replaceSessionRuntime(state, "session-a", { pendingMessageCount: 2 });
    apply(state, snapshot("session-a", true, 20), request);
    expect(sessionRuntime(state).pendingMessageCount).toBe(2);
  });

  it("gates complete absent-queue fallback but preserves eligible full clear and partial preservation", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    const old = captureSessionSnapshotRequest(state, "session-a");
    reduceSessionSnapshot(state, { sessionId: "session-a", queue: { steering: ["keep"], followUp: [] } });
    const { queue: _queue, ...full } = snapshot("session-a", true, 20);
    apply(state, full, old);
    expect(state.sessionsById["session-a"].queue?.steering).toEqual(["keep"]);
    const fresh = captureSessionSnapshotRequest(state, "session-a");
    apply(state, { sessionId: "session-a", sessionTitle: "partial" }, fresh);
    expect(state.sessionsById["session-a"].queue?.steering).toEqual(["keep"]);
    apply(state, full, fresh);
    expect(state.sessionsById["session-a"].queue).toEqual({ steering: [], followUp: [] });
  });

  it("keeps stat/metadata-only copies eligible and does not add authority to serialized DTOs/state", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    const before = JSON.stringify(state);
    const request = captureSessionSnapshotRequest(state, "session-a");
    expect(JSON.stringify(state)).toBe(before);
    expect(JSON.stringify(request)).toBe("{}");
    setSessionStats(state, "session-a", { cost: 3 });
    reduceSessionSnapshot(state, { sessionId: "session-a", sessionName: "metadata" });
    apply(state, snapshot("session-a", true, 20), request);
    expect(sessionRuntime(state).isCompacting).toBe(true);
    expect(Object.getOwnPropertySymbols(state)).toHaveLength(0);
    expect(Object.getOwnPropertySymbols(state.sessionsById["session-a"])).toHaveLength(0);
    expect(Object.keys(state.sessionsById["session-a"])).not.toContain("authority");
  });

  it("binds missing response IDs to captured named owner, rejects foreign owners/state and unbound missing IDs", () => {
    const state = stateWithActive();
    reduceSessionSnapshot(state, snapshot("session-a", false, 20));
    const named = captureSessionSnapshotRequest(state, "session-a");
    selectSession(state, "session-b");
    expect(apply(state, { sessionName: "captured A" }, named)?.id).toBe("session-a");
    expect(state.currentSessionId).toBe("session-b");
    expect(apply(state, snapshot("session-b", true, 20), named)).toBeUndefined();
    const other = stateWithActive();
    expect(apply(other, snapshot("session-a", true, 20), named)).toBeUndefined();
    expect(apply(state, { sessionTitle: "ambiguous" }, captureSessionSnapshotRequest(state))).toBeUndefined();
    expect(apply(state, snapshot("session-a", true, 20), {} as SessionSnapshotRequest)).toBeUndefined();
  });

  it("returns accepted list runtime (including undefined) without a fabricated idle default", () => {
    const state = stateWithActive();
    const list = captureSessionSnapshotRequest(state);
    reduceSessionSnapshot(state, { sessionId: "session-a", queue: { steering: ["new"], followUp: [] } });
    expect(mergeSessionInfo(state, row(true), list)?.runtime).toBeUndefined();
    const fresh = captureSessionSnapshotRequest(state);
    expect(mergeSessionInfo(state, row(true), fresh)?.runtime?.isCompacting).toBe(true);
    const old = captureSessionSnapshotRequest(state);
    replaceSessionRuntime(state, "session-a", {});
    expect(mergeSessionInfo(state, row(true), old)?.runtime?.isCompacting).toBe(false);
  });

  it("wires drawer cache to accepted list runtime and does not replay cached runtime on a move", async () => {
    const source = await readFile(new URL("../src/sessions/sessionDrawer.ts", import.meta.url), "utf8");
    expect(source).toContain("sessionState.mergeSessionInfo(item, request)");
    expect(source).toContain("return view ? [{ ...item, runtime: view.runtime, isCurrent: item.id === state.currentSessionId }] : [];");
    // Keeping a session in a window is a preference change, not authority to replay that row's old runtime.
    const move = source.slice(source.indexOf("  function moveToLane("), source.indexOf("  function windowForNewSession("));
    expect(move).toContain("commitLanes(");
    expect(move).not.toContain("mergeSessionInfo(");
  });

  it("keeps one title per session, written by the list and by a snapshot alike", () => {
    const state = stateWithActive("session-b");
    const listed = { id: "session-a", name: "A name", firstMessage: "A first message", title: "Listed title", created: "", modified: "", isCurrent: false };
    expect(mergeSessionInfo(state, listed)?.title).toBe("Listed title");
    expect(reduceSessionSnapshot(state, { sessionId: "session-a", sessionName: "Renamed", sessionTitle: "Renamed" })?.title).toBe("Renamed");
    expect(mergeSessionInfo(state, { ...listed, title: "Listed again" })?.title).toBe("Listed again");
    // A list from a server that does not send titles yet leaves the known title alone.
    const { title: _title, ...untitled } = listed;
    expect(mergeSessionInfo(state, untitled)?.title).toBe("Listed again");
  });
});
