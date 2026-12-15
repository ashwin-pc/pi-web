/**
 * Notices: what an extension said outside the conversation (a command's answer,
 * a warning, a sign-in link). The server keeps them with the session and names
 * the transcript entry each one follows; these helpers decide where they go and
 * turn their text into safe parts. Nothing here touches the page.
 */
export type SessionNotice = {
  id: string;
  order: number;
  kind: "command" | "notice";
  level: "info" | "warning" | "error";
  text: string;
  afterEntryId?: string;
  createdAt?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Accept only well-formed notices from the wire; anything else is ignored. */
export function parseNotice(value: unknown): SessionNotice | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id || typeof value.text !== "string" || !value.text) return undefined;
  return {
    id: value.id,
    order: typeof value.order === "number" && Number.isFinite(value.order) ? value.order : 0,
    kind: value.kind === "command" ? "command" : "notice",
    level: value.level === "warning" || value.level === "error" ? value.level : "info",
    text: value.text,
    ...(typeof value.afterEntryId === "string" && value.afterEntryId ? { afterEntryId: value.afterEntryId } : {}),
    ...(typeof value.createdAt === "string" ? { createdAt: value.createdAt } : {}),
  };
}

export function parseNotices(value: unknown): SessionNotice[] {
  return Array.isArray(value) ? value.flatMap((item) => parseNotice(item) ?? []) : [];
}

export type NoticePlacement = {
  /** Notices said before the transcript had any entry. */
  top: SessionNotice[];
  /** Notices to draw after the message at each index. */
  afterIndex: Map<number, SessionNotice[]>;
};

/**
 * Where each notice goes in a transcript: after the last message of the entry
 * it names. A notice whose entry is not in this transcript belongs to another
 * branch, or to context that has since been compacted away, and is left out.
 */
export function placeNotices(notices: readonly SessionNotice[], messages: ReadonlyArray<{ entryId?: string }>): NoticePlacement {
  const lastIndex = new Map<string, number>();
  messages.forEach((message, index) => { if (message.entryId) lastIndex.set(message.entryId, index); });
  const placement: NoticePlacement = { top: [], afterIndex: new Map() };
  for (const notice of [...notices].sort((a, b) => a.order - b.order)) {
    if (!notice.afterEntryId) { placement.top.push(notice); continue; }
    const index = lastIndex.get(notice.afterEntryId);
    if (index === undefined) continue;
    const group = placement.afterIndex.get(index) ?? [];
    group.push(notice);
    placement.afterIndex.set(index, group);
  }
  return placement;
}

export type NoticeSegment = { text: string; href?: string };

const urlPattern = /https?:\/\/[^\s<>"'`]+/g;
const sentenceEnd = /[.,;:!?)\]}]/;

/** Drop punctuation that ends the sentence, not the address. A bracket the address opened stays. */
function trimAddress(candidate: string): string {
  let end = candidate.length;
  while (end > 0 && sentenceEnd.test(candidate[end - 1]!)) {
    const head = candidate.slice(0, end - 1);
    if (candidate[end - 1] === ")" && head.split("(").length > head.split(")").length) break;
    end--;
  }
  return candidate.slice(0, end);
}

/**
 * Split a notice into plain text and web addresses, so an address can be made a
 * link without treating the notice as markup. Only http and https addresses
 * that the browser can parse become links.
 */
export function noticeSegments(text: string): NoticeSegment[] {
  const segments: NoticeSegment[] = [];
  let cursor = 0;
  const push = (value: string, href?: string) => {
    if (!value) return;
    const last = segments.at(-1);
    if (!href && last && !last.href) last.text += value;
    else segments.push(href ? { text: value, href } : { text: value });
  };
  for (const match of text.matchAll(urlPattern)) {
    const candidate = trimAddress(match[0]);
    let href: string | undefined;
    try {
      const url = new URL(candidate);
      if (url.protocol === "http:" || url.protocol === "https:") href = url.href;
    } catch { /* not an address after all */ }
    push(text.slice(cursor, match.index));
    push(candidate, href);
    cursor = match.index + candidate.length;
  }
  push(text.slice(cursor));
  return segments;
}

/**
 * One browser's view of the notices of the session on screen. The server owns
 * the notices; this keeps what a transcript rebuild needs to stay right:
 * a notice that arrived while the rebuild's snapshot was being fetched is kept,
 * a notice the server no longer has is dropped, and a dismissed notice does not
 * come back out of an older snapshot.
 */
export function createNoticeCache() {
  let sessionId = "";
  const known = new Map<string, SessionNotice>();
  const dismissed = new Set<string>();
  // When each notice arrived as a live event, on a counter that a rebuild reads as its fetch
  // starts. The server's own order cannot tell a notice that arrived during the fetch from one the
  // server no longer has: after a server restart the snapshot is empty and its numbering starts again.
  let clock = 0;
  const arrivals = new Map<string, number>();

  function use(id: string) {
    if (id === sessionId) return;
    sessionId = id;
    known.clear();
    dismissed.clear();
    arrivals.clear();
  }

  return {
    sessionId: () => sessionId,
    /** The value a rebuild reads before it asks the server for its snapshot. */
    clock: () => clock,
    /** A notice that arrived as a live event. False when it is already known or was dismissed here. */
    add(notice: SessionNotice, forSession: string): boolean {
      use(forSession);
      if (known.has(notice.id) || dismissed.has(notice.id)) return false;
      known.set(notice.id, notice);
      arrivals.set(notice.id, ++clock);
      return true;
    },
    /** A notice dismissed here or in another browser. False when it belongs to another session. */
    remove(noticeId: string, forSession: string): boolean {
      if (forSession !== sessionId) return false;
      dismissed.add(noticeId);
      known.delete(noticeId);
      arrivals.delete(noticeId);
      return true;
    },
    /**
     * The notices to draw in a rebuild. `placed` are the server's, to be put after the entries they
     * name; `newer` arrived after the fetch began (`startedAt` is the clock from then) and go at the end.
     */
    reconcile(forSession: string, snapshot: readonly SessionNotice[], startedAt: number): { placed: SessionNotice[]; newer: SessionNotice[] } {
      use(forSession);
      const listed = new Set(snapshot.map((notice) => notice.id));
      // Known before the fetch began and absent from the snapshot: the server no longer has it.
      // It was dismissed in another browser, or the server restarted.
      for (const id of [...known.keys()]) {
        if (listed.has(id) || (arrivals.get(id) ?? 0) > startedAt) continue;
        known.delete(id);
        arrivals.delete(id);
      }
      for (const notice of snapshot) if (!dismissed.has(notice.id)) known.set(notice.id, notice);
      const all = [...known.values()];
      return { placed: all.filter((notice) => listed.has(notice.id)), newer: all.filter((notice) => !listed.has(notice.id)).sort((a, b) => a.order - b.order) };
    },
  };
}
