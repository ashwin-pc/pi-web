import type { AppState, SessionLaneId, SessionViewState } from "../app/types.js";

/** Coalesce/serialize within one navigation-owned chain, never an obsolete one. */
export function queueNewSession(getCurrentCwd: () => string, start: (cwd?: string) => Promise<void>, getNavigationGeneration?: () => number) {
  type Chain = { owner: number | undefined };
  type Pending = { promise: Promise<void>; cwd: string; chain: Chain };
  let pending: Pending | undefined;
  let activeChain: Chain | undefined;
  const owns = (chain: Chain) => chain.owner === getNavigationGeneration?.();
  function run(cwd?: string, queuedChain?: Chain): Promise<void> {
    // A queued continuation must validate its original chain before it can see
    // (and accidentally join) a replacement operation after external navigation.
    if (queuedChain && !owns(queuedChain)) return Promise.resolve();
    const targetCwd = cwd || getCurrentCwd();
    // Keep a still-owned chain through the microtask gap after an entry clears;
    // a legitimate intervening New must not orphan its queued siblings.
    const chain = queuedChain || (activeChain && owns(activeChain) ? activeChain : { owner: getNavigationGeneration?.() });
    activeChain = chain;
    if (pending?.chain === chain) {
      if (pending.cwd === targetCwd) return pending.promise;
      return pending.promise.then(() => run(targetCwd, chain), () => run(targetCwd, chain));
    }
    const task = start(cwd);
    // start claims the existing generation synchronously. Only a legitimate
    // queued start advances this shared owner; asynchronous rollback never does.
    chain.owner = getNavigationGeneration?.();
    const entry: Pending = { promise: task, cwd: targetCwd, chain };
    entry.promise = task.finally(() => { if (pending === entry) pending = undefined; });
    pending = entry;
    return entry.promise;
  }
  return (cwd?: string) => run(cwd);
}

/** Eligible blank-tab candidates; cold candidates still need an authoritative snapshot. */
export function emptySessionCandidates(
  state: Pick<AppState, "currentSessionId" | "sessionsById" | "lanes" | "sessionOrigins">,
  cwd: string,
  hasDraft: (sessionId: string) => boolean,
  /** The window in front. A blank tab in any other window is not a candidate. */
  window: SessionLaneId,
  harnessId = 'pi',
): SessionViewState[] {
  const candidates = Array.from(new Set([
    state.currentSessionId,
    ...state.lanes.filter((entry) => entry.lane === window).map((entry) => entry.sessionId),
  ]), (id) => state.sessionsById[id]);
  return candidates.filter((session): session is SessionViewState => {
    if (!session || (session.harnessId || session.capabilities?.harness || 'pi') !== harnessId || session.cwd !== cwd || session.name || session.firstMessage?.trim()) return false;
    if (state.sessionOrigins.some((origin) => origin.sessionId === session.id)) return false;
    const lane = state.lanes.find((entry) => entry.sessionId === session.id)?.lane;
    if (lane && lane !== window) return false;
    const runtime = session.runtime;
    if (session.creationLocked || (session.capabilities && 'cwdChange' in session.capabilities && session.capabilities.cwdChange === false && !session.isCreationDraft)) return false;
    if (runtime?.isRunning || runtime?.isStreaming || runtime?.isRetrying || runtime?.isCompacting || runtime?.pendingMessageCount) return false;
    if (session.queue?.steering.length || session.queue?.followUp.length) return false;
    // conversationMessages is refreshed with every stats event. totalMessages
    // includes SDK branch metadata, so a legacy total only proves emptiness at
    // zero when no authoritative conversational count is available.
    const conversational = session.stats?.conversationMessages;
    // A fresh list count can arrive before the next stats event. Treat either
    // positive authoritative count as content rather than risking reuse.
    if ((conversational !== undefined && conversational !== 0)
      || (session.messageCount !== undefined && session.messageCount !== 0)) return false;
    if (conversational === undefined && session.messageCount === undefined
      && (session.stats?.totalMessages ?? 0) > 0) return false;
    return !hasDraft(session.id);
  });
}

/** Never infer emptiness merely from a missing first-message preview. */
export function reusableEmptySession(...args: Parameters<typeof emptySessionCandidates>): SessionViewState | undefined {
  return emptySessionCandidates(...args).find((session) => {
    const conversational = session.stats?.conversationMessages;
    if ((conversational !== undefined && conversational !== 0)
      || (session.messageCount !== undefined && session.messageCount !== 0)) return false;
    return conversational === 0 || session.messageCount === 0
      || (conversational === undefined && session.messageCount === undefined && session.stats?.totalMessages === 0);
  });
}
