import { entryMessage, simplifyMessage } from "./projection.js";
import { promptPresentations } from "./promptPresentation.js";
import type { MessageDto } from "./dto.js";
import { maxReferenceTail, type SessionReference } from "../shared/sessionReference.js";

/** Branch image indices cannot address compacted /api/messages images. Omit
 * structured image blocks wherever SDK/extension JSON nests them, not just in
 * direct content. Copy rather than altering live SDK messages or their details. */
function omitBranchImages(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitBranchImages);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (record.type === "image") return { type: "image", mimeType: record.mimeType, omitted: true };
  return Object.fromEntries(Object.entries(record).map(([key, nested]) => [key, omitBranchImages(nested)]));
}

/** Uncompacted active lineage, not a disk-flush receipt. */
export function branchMessages(branch: unknown[]): MessageDto[] {
  const presentations = promptPresentations(branch);
  return branch.flatMap(entry => {
    const message = entryMessage(entry);
    if (!message) return [];
    const { id, parentId } = entry as { id?: string; parentId?: string };
    const projected = simplifyMessage(omitBranchImages(message), { entryId: id, parentEntryId: parentId, presentation: presentations.get(id || "") });
    return projected ? [projected] : [];
  });
}

export type SessionReadText = { entryId?: string; text: string; truncated?: boolean };
/** Deliberately narrow, read-only data supplied by LocalSessionService and served by
 * GET /api/session/reference. Reading a session as a tool belongs to the
 * session-orchestrator extension, which calls that route. */
export type SessionReadResult = {
  reference: SessionReference;
  source: "active branch" | "saved history (may include alternate branches)";
  entries: SessionReadText[];
  truncated: boolean;
};
export function truncateSessionText(value: string, limit: number) {
  return value.length <= limit ? { text: value, truncated: false } : { text: `${value.slice(0, Math.max(0, limit - 1))}…`, truncated: true };
}

/** Entries to read: 20 unless asked, never fewer than 1 or more than `maxReferenceTail`. */
export function clampReadTail(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value) || value === 0) return 20;
  return Math.max(1, Math.min(maxReferenceTail, Math.floor(value)));
}
