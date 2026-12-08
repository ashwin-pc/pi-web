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
