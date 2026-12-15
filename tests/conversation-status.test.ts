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
    expect(policy.retainOutcome(unappliedServerNavigation)).toEqual({ message: unappliedServerNavigation, isError: true });
    expect(policy.update("Loading tree…")).toEqual({ message: unappliedServerNavigation, isError: true });
    resolve();
    expect(await read).toEqual({ message: unappliedServerNavigation, isError: true });
  });
  it("replaces the notice with a genuine read error and never resurrects it", () => {
    const { policy } = fixture();
    policy.retainOutcome(unappliedServerNavigation);
    expect(policy.update("HTTP 503: tree read failed", true)).toEqual({ message: "HTTP 503: tree read failed", isError: true });
    expect(policy.update("Loading tree…")).toEqual({ message: "Loading tree…", isError: false });
    expect(policy.update("Follow the graph")).toEqual({ message: "Follow the graph", isError: false });
  });
  it("does not keep an ordinary read error after a later read succeeds", () => {
    const { policy } = fixture();
    expect(policy.update("HTTP 503: tree read failed", true)).toEqual({ message: "HTTP 503: tree read failed", isError: true });
    expect(policy.update("Loading tree…")).toEqual({ message: "Loading tree…", isError: false });
    expect(policy.update("Follow the graph")).toEqual({ message: "Follow the graph", isError: false });
  });
  it("clears the old outcome for an explicit new action", () => {
    const { policy } = fixture(); policy.retainOutcome(unappliedServerNavigation);
    policy.beginAction();
    expect(policy.update("Navigating…")).toEqual({ message: "Navigating…", isError: false });
    expect(policy.update("Navigation cancelled.")).toEqual({ message: "Navigation cancelled.", isError: false });
  });
  it.each(["session", "overview", "view", "ABA"])("drops an old status owner after a newer %s", transition => {
    const { state, policy, nextGeneration } = fixture(); policy.retainOutcome(unappliedServerNavigation);
    if (transition === "session") state.currentSessionId = "b";
    if (transition === "overview") state.mainView = { kind: "overview", returnSessionId: "a" };
    if (transition === "view") state.mainView = { kind: "conversation" };
    if (transition === "ABA") { nextGeneration(); nextGeneration(); }
    expect(policy.update("Current view status")).toEqual({ message: "Current view status", isError: false });
  });
  it("does not retain an outcome for a view that no longer owns the conversation", () => {
    const { state, policy } = fixture(); state.mainView = { kind: "overview", returnSessionId: "a" };
    policy.retainOutcome(unappliedServerNavigation);
    expect(policy.update("Current view status")).toEqual({ message: "Current view status", isError: false });
  });
});
