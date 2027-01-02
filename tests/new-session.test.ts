import { describe, expect, it, vi } from "vitest";
import type { SessionViewState } from "../src/app/types.js";
import { emptySessionCandidates as candidatesIn, queueNewSession, reusableEmptySession as reusableIn } from "../src/sessions/newSession.js";

type State = Parameters<typeof reusableIn>[0];
const cwd = "/repo";
function empty(id: string): SessionViewState {
  return { id, cwd, stats: { totalMessages: 0 } };
}
function state(...sessions: SessionViewState[]): State {
  return {
    currentSessionId: sessions[0].id,
    sessionsById: Object.fromEntries(sessions.map((session) => [session.id, session])),
    lanes: sessions.slice(1).map(({ id }) => ({ sessionId: id, lane: "pinned", since: "2026-01-01T00:00:00Z" })),
    sessionOrigins: [],
  };
}
const noDraft = () => false;
// Most cases concern one window, the one the fixture keeps its sessions in.
const emptySessionCandidates = (value: State, folder: string, hasDraft: (id: string) => boolean, window = "pinned") => candidatesIn(value, folder, hasDraft, window);
const reusableEmptySession = (value: State, folder: string, hasDraft: (id: string) => boolean, window = "pinned") => reusableIn(value, folder, hasDraft, window);

it('never infers an owner for legacy tabs when a harness is explicitly selected', () => {
  const legacy = empty('legacy-pi');
  const native = { ...empty('codex-draft'), harnessId: 'codex', isCreationDraft: true };
  const app = state(legacy, native);
  expect(reusableIn(app, cwd, noDraft, 'pinned', 'codex')?.id).toBe(native.id);
  expect(reusableIn(app, cwd, noDraft, 'pinned', 'pi')).toBeUndefined();
  expect(reusableIn(app, cwd, noDraft, 'pinned')?.id).toBe(legacy.id);
  legacy.capabilities = { harness: 'pi' } as SessionViewState['capabilities'];
  expect(reusableIn(app, cwd, noDraft, 'pinned', 'pi')?.id).toBe(legacy.id);
  expect(reusableIn(app, cwd, noDraft, 'pinned', 'external')).toBeUndefined();
});

it('requires both the selected harness and the front window when reusing a draft', () => {
  const legacy = empty('legacy-pi');
  const native = { ...empty('codex-draft'), harnessId: 'codex', isCreationDraft: true };
  const app = state(legacy, native);
  app.lanes = [{ sessionId: native.id, lane: 'other-window', since: '2026-01-01T00:00:00Z' }];
  expect(reusableIn(app, cwd, noDraft, 'pinned', 'codex')).toBeUndefined();
  expect(reusableIn(app, cwd, noDraft, 'other-window', 'codex')?.id).toBe(native.id);
});

it('does not reuse locked host-owned drafts even for the same harness', () => {
  const draft = { ...empty('draft'), harnessId: 'external', isCreationDraft: true, creationLocked: true };
  expect(reusableIn(state(draft), cwd, noDraft, 'pinned', 'external')).toBeUndefined();
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("new-session creation queue", () => {
  it("shares one in-flight request across entrypoints in the same folder", async () => {
    const pending = gate();
    const start = vi.fn(() => pending.promise);
    const run = queueNewSession(() => cwd, start);
    const first = run();
    expect(run(cwd)).toBe(first);
    expect(run()).toBe(first);
    expect(start).toHaveBeenCalledTimes(1);
    pending.release();
    await first;
    await run();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("queues a different folder instead of dropping the user's request", async () => {
    const pending = gate();
    const start = vi.fn((path?: string) => path === "/other" ? Promise.resolve() : pending.promise);
    const run = queueNewSession(() => cwd, start);
    const first = run();
    const second = run("/other");
    expect(start).toHaveBeenCalledTimes(1);
    pending.release();
    await Promise.all([first, second]);
    expect(start.mock.calls).toEqual([[undefined], ["/other"]]);
  });

  it("releases a failed operation and still processes the queued folder", async () => {
    const start = vi.fn((path?: string) => path === "/other" ? Promise.resolve() : Promise.reject(new Error("offline")));
    const run = queueNewSession(() => cwd, start);
    const first = run();
    const second = run("/other");
    await expect(first).rejects.toThrow("offline");
    await second;
    expect(start.mock.calls).toEqual([[undefined], ["/other"]]);
  });
});

describe("navigation-owned new-session queue", () => {
  it("coalesces same-folder entrypoints after the synchronous generation claim", async () => {
    let generation = 0;
    const pending = gate();
    const start = vi.fn(() => { generation++; return pending.promise; });
    const run = queueNewSession(() => cwd, start, () => generation);
    const first = run();
    expect(generation).toBe(1);
    expect(run(cwd)).toBe(first);
    expect(start).toHaveBeenCalledTimes(1);
    pending.release(); await first;
  });

  it("starts fresh after external navigation and old cleanup cannot erase the replacement", async () => {
    let generation = 0;
    const old = gate(), replacement = gate();
    const start = vi.fn(() => { generation++; return start.mock.calls.length === 1 ? old.promise : replacement.promise; });
    const run = queueNewSession(() => cwd, start, () => generation);
    const first = run(); generation++;
    const second = run();
    expect(second).not.toBe(first);
    expect(start).toHaveBeenCalledTimes(2);
    old.release(); await first;
    expect(run()).toBe(second);
    expect(start).toHaveBeenCalledTimes(2);
    replacement.release(); await second;
  });

  it("does not let an old queued folder adopt a replacement navigation chain", async () => {
    let generation = 0;
    const old = gate(), replacement = gate();
    const start = vi.fn((_path?: string) => { generation++; return start.mock.calls.length === 1 ? old.promise : replacement.promise; });
    const run = queueNewSession(() => cwd, start, () => generation);
    const first = run(), queued = run("/obsolete"); generation++;
    const fresh = run("/fresh");
    old.release(); await first;
    replacement.release(); await Promise.all([queued, fresh]);
    expect(start.mock.calls).toEqual([[undefined], ["/fresh"]]);
  });

  it("serializes legitimate A/B/C starts while sharing each synchronous owner advance", async () => {
    let generation = 0;
    const steps = [gate(), gate(), gate()];
    const start = vi.fn((_path?: string) => { generation++; return steps[start.mock.calls.length - 1]!.promise; });
    const run = queueNewSession(() => cwd, start, () => generation);
    const first = run(), second = run("/B"), third = run("/C");
    expect(start).toHaveBeenCalledTimes(1);
    steps[0]!.release(); await first;
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    steps[1]!.release(); await second;
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
    steps[2]!.release(); await third;
    expect(start.mock.calls).toEqual([[undefined], ["/B"], ["/C"]]);
    expect(generation).toBe(3);
  });

  it("drains a rejected owned start into the next legitimate folder", async () => {
    let generation = 0;
    const pending = gate();
    const start = vi.fn(async (path?: string) => { generation++; if (!path) { await pending.promise; throw new Error("offline"); } });
    const run = queueNewSession(() => cwd, start, () => generation);
    const first = run(), second = run("/other");
    pending.release(); await expect(first).rejects.toThrow("offline"); await second;
    expect(start.mock.calls).toEqual([[undefined], ["/other"]]);
  });

  for (const owned of [false, true]) it(`keeps serialization when a legitimate New starts between completion and queued continuation (owned=${owned})`, async () => {
    let generation = 0;
    const steps = [gate(), gate(), gate()];
    const start = vi.fn((_path?: string) => { generation++; return steps[start.mock.calls.length - 1]!.promise; });
    const run = queueNewSession(() => cwd, start, owned ? () => generation : undefined);
    const first = run();
    const inserted = first.then(() => run("/C"));
    const queued = run("/B");
    steps[0]!.release(); await first;
    await vi.waitFor(() => expect(start.mock.calls).toEqual([[undefined], ["/C"]]));
    steps[1]!.release(); await inserted;
    await vi.waitFor(() => expect(start.mock.calls).toEqual([[undefined], ["/C"], ["/B"]]));
    steps[2]!.release(); await queued;
  });

  it("does not adopt an asynchronous rollback generation as legitimate queued progress", async () => {
    let generation = 0;
    const pending = gate();
    const start = vi.fn(async (path?: string) => { generation++; if (!path) { await pending.promise; generation++; throw new Error("rollback"); } });
    const run = queueNewSession(() => cwd, start, () => generation);
    const first = run(), queued = run("/obsolete");
    pending.release(); await expect(first).rejects.toThrow("rollback"); await queued;
    expect(start).toHaveBeenCalledTimes(1);
    await run("/fresh");
    expect(start.mock.calls).toEqual([[undefined], ["/fresh"]]);
  });
});

describe("empty new-session reuse", () => {
  it("prefers the active empty tab, even after an explicit unpin", () => {
    expect(reusableEmptySession(state(empty("active"), empty("other")), cwd, noDraft)?.id).toBe("active");
  });

  it("reuses an inactive pinned blank tab instead of making another", () => {
    const current = { ...empty("active"), stats: { totalMessages: 2 } };
    expect(reusableEmptySession(state(current, empty("other")), cwd, noDraft)?.id).toBe("other");
  });

  it("reuses a blank tab only from the window in front, so a new session never pulls the user to another window", () => {
    const current = { ...empty("active"), firstMessage: "Existing" };
    const value = state(current, empty("in-pinned"), empty("in-research"));
    value.lanes[1].lane = "lane-research";
    expect(reusableEmptySession(value, cwd, noDraft, "lane-research")?.id).toBe("in-research");
    expect(reusableEmptySession(value, cwd, noDraft, "pinned")?.id).toBe("in-pinned");
    expect(reusableEmptySession(value, cwd, noDraft, "lane-empty")).toBeUndefined();
  });

  it("does not reuse a draft or a different workspace", () => {
    expect(reusableEmptySession(state(empty("active")), cwd, () => true)).toBeUndefined();
    expect(reusableEmptySession(state(empty("active")), "/other", noDraft)).toBeUndefined();
  });

  it.each([
    { stats: undefined },
    { stats: { totalMessages: 1 } },
    { messageCount: 1 },
    { name: "Intentional blank" },
    { firstMessage: "Work" },
    { queue: { steering: ["Work"], followUp: [] } },
  ])("does not treat content, named sessions, or unknown history as empty: %j", (patch) => {
    expect(reusableEmptySession(state({ ...empty("active"), ...patch }), cwd, noDraft)).toBeUndefined();
  });

  it("keeps cold pinned candidates for authoritative validation without assuming they are empty", () => {
    const value = state({ ...empty("active"), stats: { totalMessages: 2 } }, { id: "cold", cwd });
    expect(emptySessionCandidates(value, cwd, noDraft, "pinned").map(({ id }) => id)).toEqual(["cold"]);
    expect(reusableEmptySession(value, cwd, noDraft, "pinned")).toBeUndefined();
    value.sessionsById.cold.stats = { totalMessages: 0 };
    expect(reusableEmptySession(value, cwd, noDraft, "pinned")?.id).toBe("cold");
  });

  it("reuses a metadata-only snapshot when its refreshed conversational count is zero", () => {
    expect(reusableEmptySession(state({
      id: "active",
      cwd,
      stats: { totalMessages: 2, conversationMessages: 0 },
    }), cwd, noDraft, "pinned")?.id).toBe("active");
  });

  it.each([
    { messageCount: 0, stats: { totalMessages: 3, conversationMessages: 1 } },
    { messageCount: 1, stats: { totalMessages: 2, conversationMessages: 0 } },
    { messageCount: 1, stats: { totalMessages: 1, conversationMessages: 1 } },
    { firstMessage: "Custom extension report", stats: { totalMessages: 1, conversationMessages: 0 } },
  ])("does not reuse a positive conversational count or visible content: %j", (patch) => {
    expect(reusableEmptySession(state({ ...empty("active"), ...patch }), cwd, noDraft)).toBeUndefined();
  });

  it("can use an exact empty list count without a loaded transcript", () => {
    expect(reusableEmptySession(state({ id: "active", cwd, messageCount: 0 }), cwd, noDraft, "pinned")?.id).toBe("active");
  });

  it.each(["isRunning", "isStreaming", "isRetrying", "isCompacting", "pendingMessageCount"] as const)("excludes busy tabs (%s)", (flag) => {
    const runtime = { loaded: true, isRunning: false, isStreaming: false, isRetrying: false, isCompacting: false, pendingMessageCount: 0, [flag]: flag === "pendingMessageCount" ? 1 : true };
    expect(reusableEmptySession(state({ ...empty("active"), runtime }), cwd, noDraft)).toBeUndefined();
  });

  it("excludes spawned workers and intentionally parked/bookmarked tabs", () => {
    const value = state(empty("worker"));
    value.sessionOrigins = [{ sessionId: "worker", originSessionId: "parent", kind: "spawn", updatedAt: "2026-01-01T00:00:00Z" }];
    expect(reusableEmptySession(value, cwd, noDraft, "pinned")).toBeUndefined();
    value.sessionOrigins = [];
    for (const lane of ["parked", "bookmarks"] as const) {
      value.lanes = [{ sessionId: "worker", lane, since: "2026-01-01T00:00:00Z" }];
      expect(reusableEmptySession(value, cwd, noDraft, "pinned")).toBeUndefined();
    }
  });
});
