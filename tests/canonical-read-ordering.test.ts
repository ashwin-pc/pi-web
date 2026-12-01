import { expect, it } from "vitest";
import { SessionUiCoordinator } from "../src/sessions/sessionUiSync.js";
import { defaultSessionUiState } from "../src/app/types.js";

it("canonical read and later manual unread retain the existing coordinator FIFO", async () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  let server = { ...structuredClone(defaultSessionUiState), initialized: true, revision: 1, sessionUnreadStates: [{ sessionId: "A", unreadAt: stamp, updatedAt: stamp }] };
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const seen = new Promise<void>(resolve => { started = resolve; });
  const calls: boolean[] = [];
  const ui = new SessionUiCoordinator({
    read: async () => structuredClone(server), patch: async () => { throw new Error("not used"); },
    async postUnread(id, unread) {
      calls.push(unread);
      server = { ...server, revision: server.revision + 1, sessionUnreadStates: unread ? [{ sessionId: id, unreadAt: stamp, updatedAt: stamp }] : [] };
      const response = structuredClone(server);
      if (!unread) { started(); await gate; }
      return { status: 200, state: response };
    },
  }, () => {}, message => { throw new Error(message); });
  await ui.start(structuredClone(defaultSessionUiState));
  const opened = ui.setUnread("A", false); await seen;
  const manual = ui.setUnread("A", true);
  expect(ui.projected?.sessionUnreadStates.map(entry => entry.sessionId)).toEqual(["A"]);
  release(); await opened; await manual;
  expect(calls).toEqual([false, true]);
  expect(server.sessionUnreadStates.map(entry => entry.sessionId)).toEqual(["A"]);
});
