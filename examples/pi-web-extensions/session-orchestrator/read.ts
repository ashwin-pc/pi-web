/**
 * The `read` action of the sessions tool: a compact, read-only tail of another
 * session's transcript, or one exact saved entry. It asks pi-web's
 * GET /api/session/reference and never opens, steers or changes the session.
 *
 * The reference rules below repeat server/shared/sessionReference.ts, because an
 * installed extension is a copied file and cannot import from pi-web's source.
 */
export type SessionReference = { sessionId: string; entryId?: string };
export type SessionReadEntry = { entryId?: string; text: string };
export type SessionReadResponse = { source?: string; entries?: SessionReadEntry[]; truncated?: boolean };

const referenceId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const isReferenceId = (value: string | null): boolean => value !== null && referenceId.test(value);

/** A session ID, or a pi-web session link (`/?sessionId=…&entryId=…`, relative or copied with its origin). */
export function parseSessionTarget(value: unknown): SessionReference | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  const input = value.trim();
  if (isReferenceId(input)) return { sessionId: input };
  if (!input || /[\\\u0000-\u001F\u007F]/.test(input)) return undefined;
  if (!(input.startsWith("/") && !input.startsWith("//")) && !/^https?:\/\//i.test(input)) return undefined;
  try {
    const url = new URL(input, "http://pi-web.invalid");
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" || url.hash) return undefined;
    if (url.searchParams.getAll("sessionId").length !== 1 || url.searchParams.getAll("entryId").length > 1) return undefined;
    const sessionId = url.searchParams.get("sessionId");
    const entryId = url.searchParams.get("entryId");
    if (sessionId === null || !isReferenceId(sessionId) || (entryId !== null && !isReferenceId(entryId))) return undefined;
    return { sessionId, ...(entryId === null ? {} : { entryId }) };
  } catch {
    return undefined;
  }
}

export function sessionHref(reference: SessionReference): string {
  return `/?sessionId=${encodeURIComponent(reference.sessionId)}${reference.entryId === undefined ? "" : `&entryId=${encodeURIComponent(reference.entryId)}`}`;
}

/** Entries to read: 20 unless asked, never fewer than 1 or more than 200. */
export function readTail(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0) return 20;
  return Math.max(1, Math.min(200, Math.floor(value)));
}

export function sessionReferencePath(reference: SessionReference, tail: number): string {
  const selector = reference.entryId === undefined ? `tail=${tail}` : `entryId=${encodeURIComponent(reference.entryId)}`;
  return `/api/session/reference?sessionId=${encodeURIComponent(reference.sessionId)}&${selector}`;
}

export function formatSessionRead(reference: SessionReference, response: SessionReadResponse) {
  const href = sessionHref(reference);
  const entries = Array.isArray(response.entries) ? response.entries : [];
  const lines = [
    `Read-only session ${href} (${response.source || "saved history"}).`,
    ...entries.map((entry) => `${entry.entryId ? `${sessionHref({ ...reference, entryId: entry.entryId })}\n` : ""}${entry.text}`),
    ...(response.truncated ? ["… Earlier or longer saved text was omitted."] : []),
  ];
  return { text: lines.join("\n"), href };
}

/** Run the read action. `get` is the extension's scoped GET against pi-web. */
export async function readSession(get: (path: string) => Promise<SessionReadResponse>, params: { id?: unknown; tail?: unknown }) {
  const reference = parseSessionTarget(params.id);
  if (!reference) throw new Error('sessions read: id must be a session ID or a pi-web session link.');
  const response = await get(sessionReferencePath(reference, readTail(params.tail)));
  const formatted = formatSessionRead(reference, response);
  return {
    content: [{ type: "text" as const, text: formatted.text }],
    details: {
      sessionId: reference.sessionId,
      ...(reference.entryId ? { entryId: reference.entryId } : {}),
      href: formatted.href,
      sessionRefs: [reference],
      ...(response.truncated ? { truncated: true } : {}),
    },
  };
}
