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

/** Generic reads cannot erase a newer owned outcome or resurrect an older one. */
export function createConversationStatus(capture: () => ConversationNavigationScope) {
  let retained: { scope: ConversationNavigationScope; message: string } | undefined;
  return {
    beginAction() { retained = undefined; },
    update(message: string, isError = false): { message: string; isError: boolean } {
      if (retained && !retained.scope.owns()) retained = undefined;
      if (isError) {
        const scope = capture();
        if (scope.owns()) retained = { scope, message };
      }
      return retained ? { message: retained.message, isError: true } : { message, isError };
    },
  };
}
