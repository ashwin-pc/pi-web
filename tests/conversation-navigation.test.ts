import { describe, expect, it } from "vitest";
import type { AppState } from "../src/app/types.js";
import { captureConversationNavigation } from "../src/app/conversationNavigation.js";

describe("foreground ownership of a committed server navigation", () => {
  it.each(["different session", "overview", "same-session ABA", "recreated conversation view"])("rejects an old outcome after %s", transition => {
    const state: Pick<AppState, "currentSessionId" | "mainView"> = { currentSessionId: "a", mainView: { kind: "conversation" } };
    let generation = 0;
    const scope = captureConversationNavigation(state, () => generation);
    expect(scope.owns()).toBe(true); expect(scope.sessionId).toBe("a");
    if (transition === "different session") state.currentSessionId = "b";
    if (transition === "overview") state.mainView = { kind: "overview", returnSessionId: "a" };
    if (transition === "same-session ABA") generation += 2;
    if (transition === "recreated conversation view") state.mainView = { kind: "conversation" };
    expect(scope.owns()).toBe(false);
  });
  it("does not invalidate an owned outcome merely for a panel/history change", () => {
    const state: Pick<AppState, "currentSessionId" | "mainView"> = { currentSessionId: "a", mainView: { kind: "conversation" } };
    const scope = captureConversationNavigation(state, () => 1);
    expect(scope.owns()).toBe(true);
  });
});
