import { readContentPart } from "./contentParts.js";
import {
retryableAssistantErrorInfo,visibleTranscriptMessage
} from "./transcriptPresentation.js";

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
export const PREVIEW_CONTEXT_BYTES = 512 * 1024;
// Only fields consulted by semantic classification. Tool arguments, signatures
// and unrelated private metadata are neither traversed nor serialized here.
const inspectedFields = [
  "role", "type", "display", "text", "content", "raw", "errorMessage", "stopReason", "isError",
  "id", "entryId", "previewKey", "toolName", "toolCallId", "name", "thinking", "command",
  "exitCode", "cancelled", "output", "summary", "tokensBefore", "details", "error", "message",
  "suggestion", "technical", "publicSummary", "presentation", "customType", "label", "preview",
  "tone", "workers", "sessions", "sessionRefs", "sessionId", "status",
  "result", "partialResult", "assistantMessageEvent", "partial", "delta",
];
export function inspectedSourceBytes(source: unknown, limit: number) {
  let bytes = 0, nodes = 0;
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number) => {
    if (bytes > limit) return;
    if (++nodes > 4096 || depth > 12) { bytes = limit + 1; return; }
    if (typeof value === "string") {
      if (value.length > limit - bytes) { bytes = limit + 1; return; }
      bytes += 2;
      for (let index = 0; index < value.length && bytes <= limit; index++) {
        const code = value.charCodeAt(index);
        if (code < 32) bytes += 6;
        else if (code === 34 || code === 92) bytes += 2;
        else if (code < 128) bytes++;
        else if (code < 2048) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
        else if (code >= 0xd800 && code <= 0xdfff) bytes += 6;
        else bytes += 3;
      }
    } else if (value && typeof value === "object") {
      if (seen.has(value)) { bytes = limit + 1; return; }
      seen.add(value); bytes += 2;
      if (Array.isArray(value)) {
        for (const item of value) { visit(item, depth + 1); bytes++; if (bytes > limit) break; }
      } else for (const key of inspectedFields) if (Object.hasOwn(value, key)) {
        bytes += key.length + 4; visit((value as Record<string, unknown>)[key], depth + 1);
        if (bytes > limit) break;
      }
      seen.delete(value);
    } else if (typeof value === "number") bytes += 32;
    else if (typeof value === "boolean" || value === null) bytes += 8;
  };
  visit(source, 0); return bytes;
}
/** Select source context before expensive semantic classification or public caps. */
export function selectPreviewSource(messages: readonly unknown[]) {
  const floor = Math.max(0, messages.length - 256);
  const indices: number[] = [];
  let remaining = PREVIEW_CONTEXT_BYTES, budgetExhausted = false;
  for (let index = messages.length - 1; index >= floor; index--) {
    if (!visibleTranscriptMessage(messages[index])) continue;
    const bytes = inspectedSourceBytes(messages[index], remaining);
    if (bytes > remaining) { budgetExhausted = true; break; }
    remaining -= bytes; indices.unshift(index);
  }
  let first = Math.max(0, indices.length - 64);
  while (first > 0 && retryableAssistantErrorInfo(messages[indices[first]]) && retryableAssistantErrorInfo(messages[indices[first - 1]])) first--;
  const needed = new Set<string>();
  for (const index of indices.slice(first)) {
    const message = record(messages[index]);
    if (message.role === "toolResult") {
      const id = message.toolCallId ?? record(message.raw).toolCallId;
      if (typeof id === "string") needed.add(id);
    }
  }
  // Extend only when an actual source call supplies context for retained results.
  for (let position = indices.length - 1; position >= 0 && needed.size; position--) {
    const message = record(messages[indices[position]]);
    if (message.role !== "assistant") continue;
    const content = record(message.raw).content ?? message.content;
    if (!Array.isArray(content)) continue;
    for (const raw of content) {
      const part = readContentPart(raw);
      if (part?.kind === "tool" && part.id && needed.delete(part.id)) first = Math.min(first, position);
    }
  }
  const retryStartKnown = first > 0
    && Boolean(retryableAssistantErrorInfo(messages[indices[first]]))
    && !retryableAssistantErrorInfo(messages[indices[first - 1]]);
  const startIndex = indices[first] ?? messages.length;
  return { messages: messages.slice(startIndex), startIndex, incomplete: startIndex > 0, retryStartKnown, budgetExhausted };
}
