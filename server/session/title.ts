/** What a session with no name and no user message is called. */
export const UNTITLED_SESSION = "New session";

const TITLE_LENGTH = 80;

/** The text of a user message, on one line. Empty for any other message and for a message without text. */
export function userMessageText(message: unknown): string {
  const { role, content } = (message ?? {}) as { role?: unknown; content?: unknown };
  if (role !== "user") return "";
  const text = typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n")
      : "";
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The only place that decides what a session is called: its name, else the start
 * of its first user message, else "New session". The session list and an open
 * session both call this, so they cannot show different titles for one session.
 */
export function sessionTitle(name: string | undefined, firstUserMessage: string | undefined): string {
  const text = firstUserMessage?.trim() ?? "";
  return name?.trim() || (text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1)}…` : text) || UNTITLED_SESSION;
}
