import type { AppState } from "./types.js";

export const unappliedServerNavigation = "Server navigation completed, but its result could not be applied to this view. Refresh this session to see the selected branch.";

/** Own the foreground outcome, not the already-committed server mutation. */
export function captureConversationNavigation(state: Pick<AppState, "currentSessionId" | "mainView">, navigationGeneration: () => number) {
  const sessionId = state.currentSessionId;
  const view = state.mainView;
  const generation = navigationGeneration();
  return {
    sessionId,
    owns: () => Boolean(sessionId) && view.kind === "conversation"
      && state.currentSessionId === sessionId && state.mainView === view
      && navigationGeneration() === generation,
  };
}

export type ConversationNavigationScope = ReturnType<typeof captureConversationNavigation>;
