import type { FileAttachment } from "../app/types.js";

/** A message whose send has not been answered yet. */
export type PendingSend = {
  clientMessageId: string;
  sessionId: string;
  text: string;
  attachments: FileAttachment[];
  /** Quote replies stay in the session draft until the send is confirmed. */
  quoteIds: number[];
  sentAt: number;
  /** The page that sent it no longer waits for the answer: it is gone, or it gave up. */
  over?: boolean;
  /** The text was put back in the draft without knowing whether it was sent. */
  restored?: boolean;
};

const keyPrefix = "pi-web-pending-send-v1:";

function valid(value: unknown): value is PendingSend {
  if (!value || typeof value !== "object") return false;
  const send = value as Partial<PendingSend>;
  return typeof send.clientMessageId === "string" && Boolean(send.clientMessageId)
    && typeof send.sessionId === "string" && Boolean(send.sessionId)
    && typeof send.text === "string" && Array.isArray(send.attachments) && Array.isArray(send.quoteIds)
    && typeof send.sentAt === "number";
}

export type PendingSends = ReturnType<typeof createPendingSends>;

type PendingSendStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/**
 * Keeps unanswered sends across a reload, apart from the drafts: a draft is
 * shown at once, but whether this text is still unsent is only known once the
 * server has been asked. Each send has its own key, so tabs do not overwrite
 * each other's.
 */
export function createPendingSends(getStorage: () => PendingSendStorage = () => localStorage) {
  return {
    save(send: PendingSend) {
      try { getStorage().setItem(keyPrefix + send.clientMessageId, JSON.stringify(send)); } catch { /* Without storage the text is lost on reload, as before a send. */ }
    },
    get(clientMessageId: string): PendingSend | undefined {
      try {
        const value: unknown = JSON.parse(getStorage().getItem(keyPrefix + clientMessageId) || "null");
        return valid(value) ? value : undefined;
      } catch { return undefined; }
    },
    remove(clientMessageId: string) {
      try { getStorage().removeItem(keyPrefix + clientMessageId); } catch { /* Storage is unavailable, so nothing was kept. */ }
    },
    all(): PendingSend[] {
      const sends: PendingSend[] = [];
      try {
        const storage = getStorage();
        const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(key => key?.startsWith(keyPrefix));
        for (const key of keys) {
          try {
            const value: unknown = JSON.parse(storage.getItem(key!) || "null");
            if (valid(value)) sends.push(value);
            else storage.removeItem(key!);
          } catch { storage.removeItem(key!); }
        }
      } catch { /* Storage is unavailable, so nothing was kept. */ }
      return sends;
    },
  };
}
