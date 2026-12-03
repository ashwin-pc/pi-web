export type IsCurrent = () => boolean;

/** Per-controller, in-memory ownership. Automatic opens reuse a generation;
 * explicit refresh and metadata changes replace it, including in-flight work. */
export function createSystemInfoLifecycle(load: (isCurrent: IsCurrent) => Promise<void | false>) {
  let key = "";
  let generation = 0;
  let started = false;
  let pending: Promise<void> | undefined;

  function invalidate() {
    generation++;
    pending = undefined;
  }

  function ensure(force = false): Promise<void> {
    started = true;
    if (force) invalidate();
    if (!pending) {
      const ownGeneration = generation;
      const isCurrent = () => ownGeneration === generation;
      pending = Promise.resolve().then(async () => {
        if (!isCurrent()) return;
        const result = await load(isCurrent);
        // Failed automatic loads are shared until completion, not memoized.
        // An obsolete failure must never evict a newer generation's work.
        if (result === false && isCurrent()) pending = undefined;
      });
    }
    return pending;
  }

  function update(nextKey: string): Promise<void> | undefined {
    if (key === nextKey) return pending;
    key = nextKey;
    invalidate();
    return started ? ensure() : undefined;
  }

  return { ensure, update };
}

/** Each section sends every action; only its latest response may change DOM. */
export function createSystemInfoResponseOwner(isGenerationCurrent: IsCurrent) {
  let sequence = 0;
  return () => {
    const ownSequence = ++sequence;
    return () => isGenerationCurrent() && ownSequence === sequence;
  };
}
