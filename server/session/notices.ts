/**
 * What an extension said to the person that is not part of the conversation:
 * the answer of a command, a warning, a sign-in link. Pi does not save these,
 * so the server keeps them with the loaded session and hands them out next to
 * the transcript. Every browser then draws the same notices in the same place,
 * and a transcript reload cannot lose them. They last while the session stays
 * loaded: a server restart or unloading the session drops them.
 */
export type SessionNoticeLevel = "info" | "warning" | "error";

export type SessionNoticeDto = {
  id: string;
  /** Position among the session's notices; later notices have higher numbers. */
  order: number;
  /** "command" is the command the person ran; "notice" is what an extension said. */
  kind: "command" | "notice";
  level: SessionNoticeLevel;
  text: string;
  /** The last transcript entry when this was said; absent when the transcript was empty. */
  afterEntryId?: string;
  createdAt: string;
};

export const maxSessionNotices = 100;
export const maxSessionNoticeText = 8_000;

const levels = new Set<string>(["info", "warning", "error"]);

export function noticeLevel(value: unknown): SessionNoticeLevel {
  return typeof value === "string" && levels.has(value) ? value as SessionNoticeLevel : "info";
}

export class SessionNotices {
  private items: SessionNoticeDto[] = [];
  private nextOrder = 1;

  /**
   * Keep a notice. Saying the same thing again in the same place (same kind, level, text and
   * entry as the latest notice) keeps the one that is there, so an extension that repeats itself
   * does not fill the transcript. `added` is false in that case.
   */
  add(input: { id: string; kind: SessionNoticeDto["kind"]; level?: unknown; text: string; afterEntryId?: string }): { notice: SessionNoticeDto; added: boolean } | undefined {
    const text = input.text.length > maxSessionNoticeText ? `${input.text.slice(0, maxSessionNoticeText)}…` : input.text;
    if (!text.trim()) return undefined;
    const level = noticeLevel(input.level);
    const latest = this.items.at(-1);
    if (latest && latest.kind === input.kind && latest.level === level && latest.text === text && latest.afterEntryId === (input.afterEntryId || undefined)) {
      return { notice: { ...latest }, added: false };
    }
    const notice: SessionNoticeDto = {
      id: input.id,
      order: this.nextOrder++,
      kind: input.kind,
      level,
      text,
      ...(input.afterEntryId ? { afterEntryId: input.afterEntryId } : {}),
      createdAt: new Date().toISOString(),
    };
    this.items.push(notice);
    // Oldest first: a long-lived session keeps what was said most recently.
    if (this.items.length > maxSessionNotices) this.items.splice(0, this.items.length - maxSessionNotices);
    return { notice: { ...notice }, added: true };
  }

  list(): SessionNoticeDto[] {
    return this.items.map((notice) => ({ ...notice }));
  }

  dismiss(id: string): boolean {
    const index = this.items.findIndex((notice) => notice.id === id);
    if (index === -1) return false;
    this.items.splice(index, 1);
    return true;
  }
}

export type SessionNoticeEvent =
  | { type: "session_notice"; sessionId: string; sessionFile?: string; notice: SessionNoticeDto }
  | { type: "session_notice_removed"; sessionId: string; sessionFile?: string; id: string };

type NoticeSession = { sessionId: string; sessionFile?: string };

/**
 * The notices of every loaded session, and the events that tell browsers about
 * them. The session service owns one book and drops a session's notices when
 * it unloads the session.
 */
export class SessionNoticeBook {
  private readonly bySession = new Map<string, SessionNotices>();

  constructor(private readonly emit: (event: SessionNoticeEvent) => void, private readonly newId: () => string) {}

  /**
   * Keep a notice with the session and tell every browser. `afterEntryId` is the last transcript
   * entry of the moment, so a browser that rebuilds the transcript later, or opens the session on
   * another device, puts the notice in the same place.
   */
  add(session: NoticeSession, input: { kind: SessionNoticeDto["kind"]; level?: unknown; text: string }, afterEntryId?: string): SessionNoticeDto | undefined {
    let notices = this.bySession.get(session.sessionId);
    if (!notices) this.bySession.set(session.sessionId, notices = new SessionNotices());
    const result = notices.add({ id: this.newId(), ...input, ...(afterEntryId ? { afterEntryId } : {}) });
    if (result?.added) this.emit({ type: "session_notice", ...this.address(session), notice: result.notice });
    return result?.notice;
  }

  /** Oldest first. */
  list(sessionId: string): SessionNoticeDto[] {
    return this.bySession.get(sessionId)?.list() ?? [];
  }

  /** Remove one notice for every browser. False when the session has no such notice. */
  dismiss(session: NoticeSession, noticeId: string): boolean {
    const dismissed = this.bySession.get(session.sessionId)?.dismiss(noticeId) ?? false;
    if (dismissed) this.emit({ type: "session_notice_removed", ...this.address(session), id: noticeId });
    return dismissed;
  }

  /** Forget a session's notices; called when the session is unloaded. */
  drop(sessionId: string) {
    this.bySession.delete(sessionId);
  }

  private address(session: NoticeSession) {
    return { sessionId: session.sessionId, ...(session.sessionFile ? { sessionFile: session.sessionFile } : {}) };
  }
}
