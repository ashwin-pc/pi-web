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

/** Keep one owned navigation outcome visible across later successful tree reads.
 * Ordinary read status is never retained: a read error replaces the outcome, and
 * the next successful read replaces that error.
 */
export function createConversationStatus(capture: () => ConversationNavigationScope) {
  let retained: { scope: ConversationNavigationScope; message: string } | undefined;
  return {
    beginAction() { retained = undefined; },
    retainOutcome(message: string): { message: string; isError: boolean } {
      const scope = capture();
      retained = scope.owns() ? { scope, message } : undefined;
      return { message, isError: true };
    },
    update(message: string, isError = false): { message: string; isError: boolean } {
      if (isError || (retained && !retained.scope.owns())) retained = undefined;
      return retained ? { message: retained.message, isError: true } : { message, isError };
    },
  };
}
