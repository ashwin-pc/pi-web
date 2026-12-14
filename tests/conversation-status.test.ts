import { describe, expect, it } from "vitest";
import type { AppState } from "../src/app/types.js";
import { captureConversationNavigation, createConversationStatus, unappliedServerNavigation } from "../src/app/conversationNavigation.js";

function fixture() {
  const state: Pick<AppState, "currentSessionId" | "mainView"> = { currentSessionId: "a", mainView: { kind: "conversation" } };
  let generation = 0;
  return { state, nextGeneration: () => { generation++; }, policy: createConversationStatus(() => captureConversationNavigation(state, () => generation)) };
}

describe("owned conversation status priority", () => {
  it("retains refusal feedback when an independent generic read resolves later", async () => {
    const { policy } = fixture();
    let resolve!: () => void; const held = new Promise<void>(done => { resolve = done; });
    const read = held.then(() => policy.update("Follow the graph"));
    policy.update(unappliedServerNavigation, true);
    resolve();
    expect(await read).toEqual({ message: unappliedServerNavigation, isError: true });
  });
  it("replaces the notice with a genuine HTTP error and never resurrects it", async () => {
    const { policy } = fixture();
    policy.update(unappliedServerNavigation, true);
    expect(policy.update("HTTP 503: tree read failed", true)).toEqual({ message: "HTTP 503: tree read failed", isError: true });
    expect(policy.update("Loading tree…")).toEqual({ message: "HTTP 503: tree read failed", isError: true });
    expect(policy.update("Follow the graph")).toEqual({ message: "HTTP 503: tree read failed", isError: true });
  });
  it("clears the old outcome for an explicit new action", () => {
    const { policy } = fixture(); policy.update(unappliedServerNavigation, true);
    policy.beginAction();
    expect(policy.update("Navigating…")).toEqual({ message: "Navigating…", isError: false });
    expect(policy.update("Navigation cancelled.")).toEqual({ message: "Navigation cancelled.", isError: false });
  });
  it.each(["session", "overview", "view", "ABA"])("drops an old status owner after a newer %s", transition => {
    const { state, policy, nextGeneration } = fixture(); policy.update(unappliedServerNavigation, true);
    if (transition === "session") state.currentSessionId = "b";
    if (transition === "overview") state.mainView = { kind: "overview", returnSessionId: "a" };
    if (transition === "view") state.mainView = { kind: "conversation" };
    if (transition === "ABA") { nextGeneration(); nextGeneration(); }
    expect(policy.update("Current view status")).toEqual({ message: "Current view status", isError: false });
  });
});
