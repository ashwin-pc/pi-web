import { describe, expect, it, vi } from "vitest";
import { createAutomaticReadOwner } from "../src/sessions/automaticRead.js";
import { SessionUiCoordinator } from "../src/sessions/sessionUiSync.js";
import { defaultSessionUiState } from "../src/app/types.js";
function setup() {
  const state = { id: "A", generation: 0, visible: true }; const write = vi.fn(async (_id: string) => {});
  const owner = createAutomaticReadOwner({ currentId: () => state.id, generation: () => state.generation, visible: () => state.visible, write });
  return { state, owner, write };
}
describe("one genuine automatic-read owner", () => {
  it("retry/reveal signals cannot manufacture a read", async () => {
    const { state, owner, write } = setup();
    for (const visible of [false, true, false, true]) { state.visible = visible; await owner.flush(); }
    expect(write).not.toHaveBeenCalled();
  });
  it("genuine completion waits for visibility and consumes exactly once", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    const request = owner.begin(); await request.complete(); await owner.flush(); expect(write).not.toHaveBeenCalled();
    state.visible = true; await owner.flush(); await owner.flush(); await request.complete(); expect(write.mock.calls).toEqual([["A"]]);
  });
  it("manual unread invalidates before a held refresh completes; later activity can create a new request", async () => {
    const { owner, write } = setup(); const held = owner.begin(); owner.invalidate("A");
    await held.complete(); await owner.flush(); expect(write).not.toHaveBeenCalled();
    await owner.begin().complete(); expect(write.mock.calls).toEqual([["A"]]);
  });
  it("bootstrap requires its explicit response id, canonical current and existing generation", async () => {
    const { state, owner, write } = setup();
    await owner.begin("").complete(); expect(write).not.toHaveBeenCalled();
    await owner.begin("").complete("other-response"); expect(write).not.toHaveBeenCalled();
    const obsolete = owner.begin(""); state.generation++; await obsolete.complete("A"); expect(write).not.toHaveBeenCalled();
    const manualCanceled = owner.begin(""); owner.invalidate("A"); await manualCanceled.complete("A"); expect(write).not.toHaveBeenCalled();
    await owner.begin("").complete("A"); expect(write.mock.calls).toEqual([["A"]]);
  });
  it("A/B/A generations and failed target cancellation cannot revive old A debt", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    const a = owner.begin(); await a.complete();
    state.generation++; owner.invalidate(); state.id = "B"; const b = owner.begin();
    b.cancel(); state.id = "A"; state.visible = true; await owner.flush(); await a.complete(); expect(write).not.toHaveBeenCalled();
    state.generation++; await owner.begin().complete(); expect(write.mock.calls).toEqual([["A"]]);
  });
  it("a nonmatching manual action does not cancel another session's real request", async () => {
    const { owner, write } = setup(); const request = owner.begin("A"); owner.invalidate("B"); await request.complete(); expect(write.mock.calls).toEqual([["A"]]);
  });
  it("a failed later explicit same-session refresh cannot discard an already-ready covered read", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    await owner.begin("A").complete(); const later = owner.begin("A"); later.cancel();
    state.visible = true; await owner.flush(); expect(write.mock.calls).toEqual([["A"]]);
  });
  it("manual invalidation defeats canceled and completed borrowers without touching a later genuine owner", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    await owner.begin("A").complete(); const borrower = owner.begin("A"); owner.invalidate("A"); borrower.cancel();
    state.visible = true; await borrower.complete("A"); await owner.flush(); expect(write).not.toHaveBeenCalled();
    const next = owner.begin("A"); borrower.cancel(); await borrower.complete("A"); await next.complete();
    expect(write.mock.calls).toEqual([["A"]]);
  });
  it("different session or generation replaces rather than saves a prior ready owner", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    await owner.begin("A").complete(); const borrower = owner.begin("A");
    state.id = "B"; state.generation++; const b = owner.begin("B"); b.cancel();
    state.id = "A"; state.generation++; state.visible = true; await borrower.complete("A"); await owner.flush();
    expect(write).not.toHaveBeenCalled();
    state.visible = false; await owner.begin("A").complete(); state.generation++; const newer = owner.begin("A"); newer.cancel();
    state.visible = true; await owner.flush(); expect(write).not.toHaveBeenCalled();
  });
  it("nested borrower cancellation and wrong response IDs never rebind or destroy the ready owner", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    await owner.begin("A").complete(); const first = owner.begin("A"), second = owner.begin("A");
    first.cancel(); second.cancel(); await second.complete("wrong-response"); expect(write).not.toHaveBeenCalled();
    state.visible = true; await first.complete("A"); await second.complete("A"); await owner.flush();
    expect(write.mock.calls).toEqual([["A"]]);
  });
  it("not-ready, implicit and unbound requests do not borrow or resurrect a prior token", async () => {
    const { state, owner, write } = setup(); state.visible = false;
    const notReady = owner.begin("A"), replacing = owner.begin("A"); replacing.cancel(); await notReady.complete("A");
    state.visible = true; await owner.flush(); expect(write).not.toHaveBeenCalled();
    for (const target of [undefined, ""]) {
      state.visible = false; await owner.begin("A").complete(); const ambiguous = owner.begin(target); ambiguous.cancel();
      state.visible = true; await owner.flush();
    }
    expect(write).not.toHaveBeenCalled();
  });
  it("existing coordinator FIFO preserves later manual unread after an automatic read is already enqueued", async () => {
    const stamp = "2026-01-01T00:00:00.000Z";
    let server = { ...structuredClone(defaultSessionUiState), initialized: true, revision: 1, sessionUnreadStates: [{ sessionId: "A", unreadAt: stamp, updatedAt: stamp }] };
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), seen = new Promise<void>(resolve => { started = resolve; }); const calls: boolean[] = [];
    const ui = new SessionUiCoordinator({
      read: async () => structuredClone(server), patch: async () => { throw new Error("not used"); },
      async postUnread(id, unread) {
        calls.push(unread); server = { ...server, revision: server.revision + 1, sessionUnreadStates: unread ? [{ sessionId: id, unreadAt: stamp, updatedAt: stamp }] : [] };
        const response = structuredClone(server); if (!unread) { started(); await gate; }
        return { status: 200, state: response };
      },
    }, () => {}, message => { throw new Error(message); });
    await ui.start(structuredClone(defaultSessionUiState));
    const owner = createAutomaticReadOwner({ currentId: () => "A", generation: () => 1, visible: () => true, write: async id => { await ui.setUnread(id, false); } });
    const automatic = owner.begin("A").complete(); await seen;
    owner.invalidate("A"); const manual = ui.setUnread("A", true);
    expect(ui.projected?.sessionUnreadStates.map(entry => entry.sessionId)).toEqual(["A"]);
    release(); await automatic; await manual; await owner.flush();
    expect(calls).toEqual([false, true]); expect(server.sessionUnreadStates.map(entry => entry.sessionId)).toEqual(["A"]);
    expect(ui.projected?.sessionUnreadStates.map(entry => entry.sessionId)).toEqual(["A"]);
  });
});
