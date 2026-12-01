export type SessionRef = { sessionId: string; name?: string; status?: string };
export const maxSessionRefs = 8;
export const maxSessionRefLabel = 60;
const sessionIdPattern = /^[A-Za-z0-9._:-]{1,100}$/;
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function cleanLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  return cleaned ? cleaned.slice(0, maxSessionRefLabel) : undefined;
}
/** Only explicit reference lists are visible; incidental sessionId metadata is private. */
export function sessionRefsFromDetails(details: unknown): SessionRef[] {
  if (!isRecord(details)) return [];
  const lists = [details.sessionRefs, details.sessions, details.workers].filter(Array.isArray) as unknown[][];
  const refs: SessionRef[] = []; const seen = new Set<string>();
  for (const list of lists) for (const entry of list) {
    if (refs.length >= maxSessionRefs) return refs;
    if (!isRecord(entry)) continue;
    const sessionId = typeof entry.sessionId === "string" ? entry.sessionId.trim() : "";
    if (!sessionIdPattern.test(sessionId) || seen.has(sessionId)) continue;
    seen.add(sessionId);
    refs.push({ sessionId, name: cleanLabel(entry.name), status: typeof entry.status === "string" ? entry.status.slice(0, 24) : undefined });
  }
  return refs;
}
