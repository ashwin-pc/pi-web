import { open } from "node:fs/promises";
import { entryMessage } from "./projection.js";

import { assistantPreview, type ResponsePreview } from "../shared/responsePreview.js";
import { visibleTranscriptMessage } from "../shared/transcriptPresentation.js";
export const PREVIEW_SCAN_BYTES = 512 * 1024;

// Process-wide I/O budget, including concurrent HTTP requests. No file cache.
let reading = 0;
const waiters: Array<() => void> = [];
async function acquire() {
  if (reading >= 4) await new Promise<void>((resolve) => waiters.push(resolve));
  else reading++;
}
function release() { const next = waiters.shift(); if (next) next(); else reading--; }

/**
 * SessionManager reconstructs the leaf as the last persisted entry with an id.
 * Walk the available branch inside the existing byte budget before classifying
 * retries/tool-result boundaries. Only the serialized display retains four messages.
 * Missing required ancestry, malformed records, concurrent writes, and exhausted budgets
 * deliberately yield unavailable. This does not load a session/runtime.
 */
export async function savedResponsePreview(path: string): Promise<ResponsePreview> {
  await acquire();
  try {
    const file = await open(path, "r");
    try {
      const before = await file.stat();
      const size = Math.min(before.size, PREVIEW_SCAN_BYTES);
      const start = before.size - size;
      const chunks: Buffer[] = [];
      for (let end = before.size; end > start;) {
        const position = Math.max(start, end - 32 * 1024);
        const chunk = Buffer.alloc(end - position);
        const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
        if (bytesRead !== chunk.length) return { status: "unavailable" };
        chunks.unshift(chunk);
        end = position;
      }
      const after = await file.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return { status: "unavailable" };
      const bytes = Buffer.concat(chunks);
      // Decode only after joining chunks, including split UTF-8 sequences.
      const boundary = start ? bytes.indexOf(10) + 1 : 0;
      if (start && !boundary) return { status: "unavailable" };
      const lines = bytes.subarray(boundary).toString("utf8").split("\n");
      const entries = new Map<string, { parentId: string | null; message?: unknown }>();
      let leaf: string | undefined;
      for (const line of lines) {
        if (!line.trim()) continue;
        let entry;
        try { entry = JSON.parse(line); } catch { return { status: "unavailable" }; }
        if (entry.type === "session") continue;
        if (typeof entry.id !== "string") return { status: "unavailable" };
        if (entry.parentId !== null && typeof entry.parentId !== "string") return { status: "unavailable" };
        if (entries.has(entry.id)) return { status: "unavailable" };
        entries.set(entry.id, entry); leaf = entry.id;
      }
      if (!leaf) return start ? { status: "unavailable" } : { status: "empty" };
      const messages: unknown[] = [];
      const seen = new Set<string>();
      let id: string | null = leaf;
      while (id !== null) {
        if (seen.has(id)) return { status: "unavailable" };
        seen.add(id);
        const entry = entries.get(id);
        if (!entry) return start > 0 && messages.length ? assistantPreview(messages.reverse(), true) : { status: "unavailable" };
        // A self-parent is never a legitimate leaf, even if it contains text.
        if (entry.parentId === id) return { status: "unavailable" };
        const message = entryMessage(entry);
        if (message) {
          if (visibleTranscriptMessage(message)) messages.push({ ...message, entryId: id });
        }
        id = entry.parentId;
      }
      return assistantPreview(messages.reverse());
    } finally { await file.close(); }
  } catch { return { status: "unavailable" }; }
  finally { release(); }
}
