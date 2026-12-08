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

  add(input: { id: string; kind: SessionNoticeDto["kind"]; level?: unknown; text: string; afterEntryId?: string }): SessionNoticeDto | undefined {
    const text = input.text.length > maxSessionNoticeText ? `${input.text.slice(0, maxSessionNoticeText)}…` : input.text;
    if (!text.trim()) return undefined;
    const notice: SessionNoticeDto = {
      id: input.id,
      order: this.nextOrder++,
      kind: input.kind,
      level: noticeLevel(input.level),
      text,
      ...(input.afterEntryId ? { afterEntryId: input.afterEntryId } : {}),
      createdAt: new Date().toISOString(),
    };
    this.items.push(notice);
    // Oldest first: a long-lived session keeps what was said most recently.
    if (this.items.length > maxSessionNotices) this.items.splice(0, this.items.length - maxSessionNotices);
    return notice;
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
