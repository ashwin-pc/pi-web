export type AutomaticReadRequest = {
  complete: (resolvedSessionId?: string) => Promise<void>;
  cancel: () => void;
};

/** One genuine automatic-read intent, not a projection of unread state. */
export function createAutomaticReadOwner(domain: {
  currentId: () => string;
  generation: () => number;
  visible: () => boolean;
  write: (id: string) => Promise<void>;
}) {
  type Token = { id: string; generation: number; ready: boolean };
  let pending: Token | undefined;
  function invalidate(id?: string) {
    if (!id || !pending?.id || pending.id === id) pending = undefined;
  }
  async function flush() {
    const token = pending;
    if (!token || !token.ready) return;
    if (token.generation !== domain.generation() || token.id !== domain.currentId()) {
      if (pending === token) pending = undefined;
      return;
    }
    if (!domain.visible()) return;
    // No await separates final ownership validation from the canonical enqueue.
    if (pending !== token) return;
    pending = undefined;
    await domain.write(token.id);
  }
  function begin(id?: string): AutomaticReadRequest {
    const ready = pending;
    if (id && ready?.ready && ready.id === id && id === domain.currentId() && ready.generation === domain.generation()) {
      // A later refresh borrows already-seen intent; its failure cannot revoke it.
      return {
        cancel() {},
        async complete(resolvedId) {
          if (pending !== ready || resolvedId && resolvedId !== ready.id || ready.id !== domain.currentId() || ready.generation !== domain.generation()) return;
          await flush();
        },
      };
    }
    const token: Token = { id: id ?? domain.currentId(), generation: domain.generation(), ready: false };
    pending = token;
    const cancel = () => { if (pending === token) pending = undefined; };
    return {
      cancel,
      async complete(resolvedId) {
        if (pending !== token) return;
        const target = token.id || resolvedId;
        if (!target || resolvedId && resolvedId !== target || token.generation !== domain.generation() || target !== domain.currentId()) {
          cancel(); return;
        }
        token.id = target;
        token.ready = true;
        await flush();
      },
    };
  }
  return { begin, flush, invalidate };
}
