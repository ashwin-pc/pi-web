import type { PendingSend, PendingSends } from "./pendingSends.js";
import type { SessionDraftStore } from "./sessionDraftStore.js";

/** The server answers once it has handled the send, which can include opening a saved session. */
const receiptTimeoutMs = 15_000;
/** Without Web Locks, how long a send is taken to be in progress unless its page said that it was leaving. */
const inProgressMs = 120_000;
/** Between an unsent message and the newer draft it is put in front of. */
const separator = "\n\n";

type Outcome = "accepted" | "refused" | "unknown";
type Locks = Pick<LockManager, "request">;

/** Only an explicit HTTP refusal can release a native admission checkpoint. */
export class PromptSubmissionError extends Error {
  readonly notSubmitted: boolean;

  constructor(text: string) {
    super(text);
    try {
      this.notSubmitted = JSON.parse(text)?.submitted === false;
    } catch {
      this.notSubmitted = false;
    }
  }
}

/**
 * Decides what happens to a message when its page is reloaded, or loses its
 * connection, before the server has answered the send. A cancelled request does
 * not say whether the message arrived, so the server is asked, and the message
 * is put back in the composer only when it did not arrive.
 *
 * The page that sends a message owns its record until the send is over. Other
 * pages settle it only once that page is gone.
 */
export function createSendRecovery(options: {
  pendingSends: PendingSends;
  drafts: Pick<SessionDraftStore, "get" | "update">;
  headers: () => Record<string, string>;
  /** Puts an unsent message back in its session's composer, in front of a newer draft or giving way to it. */
  restore: (send: PendingSend, newerDraft: "keep-both" | "keep-newer") => void;
  /** Called for a message that arrived although this page did not send it. */
  confirm: (send: PendingSend) => void;
  /** Web Locks need a secure context, so they are missing on plain HTTP addresses. */
  locks?: Locks;
}) {
  const { pendingSends, drafts, headers, restore, confirm } = options;
  const locks = "locks" in options ? options.locks : globalThis.navigator?.locks;
  const inProgress = new Map<string, PendingSend>();
  const lockName = (id: string) => `pi-web-pending-send:${id}`;

  async function ask(clientMessageId: string): Promise<Outcome> {
    try {
      const response = await fetch(`/api/prompt/receipt?${new URLSearchParams({ clientMessageId })}`, {
        headers: headers(),
        signal: AbortSignal.timeout(receiptTimeoutMs),
      });
      const { accepted } = await response.json() as { accepted?: unknown };
      if (!response.ok || typeof accepted !== "boolean") return "unknown";
      return accepted ? "accepted" : "refused";
    } catch { return "unknown"; }
  }

  /** Resolves once the server has the message. Rejects if it does not, or if that is unknown. */
  async function deliver(send: PendingSend, post: () => Promise<Response>) {
    const giveBack = (outcome: "refused" | "unknown", error: unknown) => {
      restore(send, "keep-newer");
      // A page that is being reloaded also ends up here in some browsers, unable
      // to ask. The record then lets the next page take the text back and ask again.
      if (outcome === "unknown") pendingSends.save({ ...send, restored: true, over: true });
      else pendingSends.remove(send.clientMessageId);
      throw error;
    };
    let response: Response;
    try { response = await post(); }
    catch (error) {
      // Only the answer is missing. The message itself may have arrived.
      const outcome = await ask(send.clientMessageId);
      if (outcome !== "accepted") return giveBack(outcome, error);
      pendingSends.remove(send.clientMessageId);
      return;
    }
    if (!response.ok) return giveBack("refused", new PromptSubmissionError(await response.text().catch(() => response.statusText)));
    pendingSends.remove(send.clientMessageId);
  }

  async function settleAbandoned(listed: PendingSend) {
    const send = pendingSends.get(listed.clientMessageId);
    // The page that sent it, or another page, has settled it in the meantime.
    if (!send || (send.restored && !listed.restored)) return;
    const outcome = await ask(send.clientMessageId);
    // Browsers pass on another page's storage changes a moment after its lock.
    if (!pendingSends.get(send.clientMessageId)) return;
    if (outcome === "accepted") {
      pendingSends.remove(send.clientMessageId);
      confirm(send);
      return;
    }
    // Text that could not be withdrawn was edited or removed by the user.
    if (!send.restored) restore(send, "keep-both");
    if (outcome === "unknown") pendingSends.save({ ...send, restored: true, over: true });
    else pendingSends.remove(send.clientMessageId);
  }

  return {
    /** Sends a message, and rejects once it has been put back if it was not accepted. */
    track(message: Omit<PendingSend, "sentAt" | "over" | "restored">, post: () => Promise<Response>): Promise<void> {
      const send: PendingSend = { ...message, sentAt: Date.now() };
      let release!: () => void;
      const over = new Promise<void>((resolve) => { release = resolve; });
      // Requested before the record exists, so no other page can be first. The
      // browser releases it when this page goes away. The send does not wait for it.
      locks?.request(lockName(send.clientMessageId), () => over).catch(() => undefined);
      pendingSends.save(send);
      inProgress.set(send.clientMessageId, send);
      return deliver(send, post).finally(() => {
        inProgress.delete(send.clientMessageId);
        release();
      });
    },

    /** Tells the next page, when this one goes away, that it can settle these sends at once. */
    leave() {
      for (const send of inProgress.values()) pendingSends.save({ ...send, over: true });
    },

    /**
     * Takes back text that was restored without knowing whether it was sent, so
     * it is not shown before the server has been asked. A draft written after it
     * stays, and text the user has edited is their own.
     */
    withdraw() {
      for (const send of pendingSends.all()) {
        if (!send.restored) continue;
        const draft = drafts.get(send.sessionId);
        const inFront = send.text + separator;
        let text: string;
        if (draft.text === send.text) text = "";
        else if (send.text && draft.text.startsWith(inFront)) text = draft.text.slice(inFront.length);
        else continue;
        const sentIds = new Set(send.attachments.map(({ id }) => id));
        drafts.update(send.sessionId, { text, attachments: draft.attachments.filter(({ id }) => !sentIds.has(id)) }, true);
        pendingSends.save({ ...send, restored: false });
      }
    },

    /** Settles the sends that earlier pages left behind. */
    async settle() {
      await Promise.all(pendingSends.all().map(async (send) => {
        if (locks) {
          await locks.request(lockName(send.clientMessageId), () => settleAbandoned(send));
          return;
        }
        // A page that crashed could not say that it was leaving.
        const remaining = send.over ? 0 : send.sentAt + inProgressMs - Date.now();
        if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
        await settleAbandoned(send);
      }));
    },
  };
}

/** Joins an unsent message and a newer draft so that `withdraw` can part them again. */
export function putInFront(unsent: string, draft: string) {
  return unsent && draft ? unsent + separator + draft : unsent || draft;
}
