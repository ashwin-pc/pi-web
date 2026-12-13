export type IsCurrent = () => boolean;

/** One loader owns automatic activation, key replacement and explicit refresh.
 * Completed results are never cached across activations. Invalidation revokes
 * authority, not the underlying network request. */
export function createSystemInfoLifecycle(load: (isCurrent: IsCurrent) => Promise<void | false>) {
  let key = "";
  let active = false;
  let generation = 0;
  let pending: Promise<void> | undefined;

  function invalidate() {
    generation++;
    pending = undefined;
  }

  function start(): Promise<void> {
    invalidate();
    const ownGeneration = generation;
    const isCurrent = () => ownGeneration === generation;
    const ownPromise: Promise<void> = Promise.resolve().then(async () => {
      if (isCurrent()) await load(isCurrent);
    }).finally(() => {
      // Old completion (including rejection) cannot evict newer work.
      if (generation === ownGeneration && pending === ownPromise) pending = undefined;
    });
    pending = ownPromise;
    return ownPromise;
  }

  function setActive(value: boolean): Promise<void> | undefined {
    if (value === active) {
      if (!value) invalidate();
      return pending;
    }
    active = value;
    if (active) return start();
    invalidate();
    return undefined;
  }

  function update(nextKey: string): Promise<void> | undefined {
    if (key === nextKey) return pending;
    key = nextKey;
    if (active) return start();
    invalidate();
    return undefined;
  }

  // An intentional refresh may run while inactive; it never activates automatic
  // metadata loading. A subsequent close/key change still revokes its authority.
  return { setActive, update, refresh: start };
}

/** Each section sends every action; only its latest response may change DOM. */
export function createSystemInfoResponseOwner(isGenerationCurrent: IsCurrent) {
  let sequence = 0;
  return () => {
    const ownSequence = ++sequence;
    return () => isGenerationCurrent() && ownSequence === sequence;
  };
}
