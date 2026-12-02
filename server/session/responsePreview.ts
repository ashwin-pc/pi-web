import { open } from "node:fs/promises";
import { buildSessionProjection, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { messageEntryRefs } from "./projection.js";
import { PREVIEW_BATCH_LIMIT, PREVIEW_PAYLOAD_BYTES, selectedAssistantPreview, type ResponsePreview } from "../shared/responsePreview.js";
import { selectPreviewSource } from "../shared/previewSource.js";
import { isSessionReferenceId } from "../shared/sessionReference.js";
import { messagePresentation, presentationMessage, visibleTranscriptMessage, type TranscriptRuntimeContext } from "../shared/transcriptPresentation.js";
import { publicMetadataId } from "../shared/publicPresentation.js";
import type { PiWebSession } from "../types.js";

export const PREVIEW_SCAN_BYTES = 512 * 1024;
export const PREVIEW_HTTP_BYTES = 1024 * 1024 + 16 * 1024;
export type PreviewSeeds = { previews: Record<string, ResponsePreview>; watermarks: Record<string, number>; retryIds: string[] };
export interface PreviewSequence {
  latest(): number;
  interval(id: string, start: number): "clean" | "changed" | "gap";
  context?(value: PiWebSession): TranscriptRuntimeContext;
}
export class PreviewRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// One process-wide admission bound covers locate AND scan, including queued jobs.
let reading = 0;
let reserved = 0;
const waiters: Array<{ start(): void }> = [];
function reserve(count: number) {
  if (reading + reserved + waiters.length + count > 36) throw new PreviewRequestError("Preview reader busy", 429);
  reserved += count;
}
async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (reading < 4) { reading++; return; }
  await new Promise<void>((resolve, reject) => {
    const waiter = { start: () => { signal?.removeEventListener("abort", abort); resolve(); } };
    const abort = () => {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      reject(signal?.reason);
    };
    waiters.push(waiter); signal?.addEventListener("abort", abort, { once: true });
  });
}
function release() { const next = waiters.shift(); if (next) next.start(); else reading--; }

/** Bounded saved branch, not a runtime activation or file cache. */
export async function savedResponsePreview(path: string, admitted = false, signal?: AbortSignal, slotHeld = false, unstable?: () => void): Promise<ResponsePreview> {
  if (!slotHeld) { if (!admitted) reserve(1); reserved--; await acquire(signal); }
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
        if (bytesRead !== chunk.length) { unstable?.(); return { status: "unavailable" }; }
        chunks.unshift(chunk); end = position;
      }
      signal?.throwIfAborted();
      const after = await file.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
        unstable?.(); return { status: "unavailable" };
      }
      const bytes = Buffer.concat(chunks);
      const boundary = start ? bytes.indexOf(10) + 1 : 0;
      if (start && !boundary) return { status: "unavailable" };
      const entries = new Map<string, SessionEntry>();
      let leaf: string | undefined;
      for (const line of bytes.subarray(boundary).toString("utf8").split("\n")) {
        if (!line.trim()) continue;
        let entry;
        try { entry = JSON.parse(line); } catch { return { status: "unavailable" }; }
        if (entry.type === "session") continue;
        if (!isSessionReferenceId(entry.id) || (entry.parentId !== null && typeof entry.parentId !== "string") || entries.has(entry.id)) return { status: "unavailable" };
        entries.set(entry.id, entry); leaf = entry.id;
      }
      if (!leaf) return start ? { status: "unavailable" } : { status: "empty" };
      const branch: SessionEntry[] = [];
      const seen = new Set<string>();
      let id: string | null = leaf;
      while (id !== null && branch.length < 256) {
        if (seen.has(id)) return { status: "unavailable" };
        seen.add(id);
        const entry = entries.get(id);
        if (!entry) break;
        if (entry.parentId === id) return { status: "unavailable" };
        branch.unshift(entry); id = entry.parentId;
      }
      if (id !== null && branch.some(entry => entry.id === id)) return { status: "unavailable" };
      if (id !== null && start === 0 && branch.length < 256) return { status: "unavailable" };
      if (!branch.length) return { status: "unavailable" };
      const compactionIndex = branch.findLastIndex(entry => entry.type === "compaction");
      const compaction = branch[compactionIndex];
      let missingContext = id !== null || compaction?.type === "compaction"
        && compaction.firstKeptEntryId !== compaction.id
        && !branch.slice(0, compactionIndex).some(kept => kept.id === compaction.firstKeptEntryId);
      // Pure SDK projection over ONLY the bounded branch: compaction retained
      // ranges, checkpoints, summaries and context edits use canonical policy.
      const projected = buildSessionProjection(branch, leaf);
      missingContext ||= projected.entries.some(({ sourceEntry }) => sourceEntry.type === "context_edit" && !entries.has(sourceEntry.targetId));
      const messages = projected.entries.flatMap(({ sourceEntry, messages }) => messages.map((message, ordinal) => ({
        ...message, entryId: sourceEntry.id, previewKey: `${sourceEntry.id}:${ordinal}`,
      })));
      const preview = savedProjection(messages, missingContext);
      if (missingContext && preview.status === "empty") return { status: "unavailable", uncertain: true };
      if (missingContext) preview.uncertain = true;
      return preview;
    } finally { await file.close(); }
  } catch { return { status: "unavailable" }; }
  finally { if (!slotHeld) release(); }
}

function withCompletedKeys(preview: ResponsePreview, keys: string[]): ResponsePreview {
  if (keys.length) preview.completedKeys = keys;
  while (Buffer.byteLength(JSON.stringify(preview)) > PREVIEW_PAYLOAD_BYTES) {
    if (preview.status === "ready" && (preview.messages?.length ?? 0) > 1) {
      preview.messages = preview.messages!.slice(1); preview.incomplete = true;
    } else return { status: "unavailable", uncertain: true, completedKeys: keys };
  }
  return preview;
}
function savedProjection(messages: readonly unknown[], incomplete: boolean) {
  const selected = selectPreviewSource(messages);
  const preview = selectedAssistantPreview({ ...selected, incomplete: incomplete || selected.incomplete }, {
    streaming: false, retrying: false, settled: true,
  });
  const keys = selected.messages.flatMap(message => {
    const key = publicMetadataId((message as { previewKey?: unknown }).previewKey, 128);
    return key ? [key] : [];
  });
  return withCompletedKeys(preview, keys);
}

/** Synchronous capture: canonical source/identity and cursor cannot interleave. */
function loadedSeed(value: PiWebSession, sequence: PreviewSequence) {
  const streaming = value.agent.state.streamingMessage;
  const selected = selectPreviewSource(streaming ? [...value.messages, streaming] : value.messages);
  // Canonical mapping supports one entry producing multiple logical messages.
  // This SDK source mapping occurs once per seed, never per stream event.
  const refs = messageEntryRefs(value);
  const ordinals = new Map<string, number>();
  const keys = refs.map(ref => {
    if (!isSessionReferenceId(ref.entryId)) return undefined;
    const ordinal = ordinals.get(ref.entryId) ?? 0;
    ordinals.set(ref.entryId, ordinal + 1);
    return publicMetadataId(`${ref.entryId}:${ordinal}`, 128);
  });
  let unresolved = false;
  const messages = selected.messages.map((raw, index) => {
    const key = keys[selected.startIndex + index];
    if (selected.startIndex + index < value.messages.length && visibleTranscriptMessage(raw) && !key) unresolved = true;
    return { ...(raw as object), ...(key ? { previewKey: key } : {}) };
  });
  if (unresolved) return undefined;
  const context = sequence.context?.(value) ?? {
    streaming: value.isStreaming, retrying: Boolean(value.isRetrying),
    settled: !value.isStreaming && !value.isRetrying && !value.isCompacting,
  };
  const preview = selectedAssistantPreview({ ...selected, messages }, context);
  if (streaming) {
    preview.active = true;
    if (!selected.messages.includes(streaming)) preview.suppressDeltas = true;
    else {
      const plan = messagePresentation(presentationMessage(streaming));
      const diagnosticPart = plan.kind === "assistant" && plan.parts.some(part => part.kind === "text" && (part.errorFallback !== undefined || part.publicText !== undefined));
      if (plan.kind === "runtime-error" || plan.errorFallback !== undefined || diagnosticPart) preview.suppressDeltas = true;
    }
  }
  // Retention/grouping may remove every rendered message (e.g. terminal retry
  // summaries). Completed-source evidence is independent of those DOM parts.
  const completed = keys.slice(selected.startIndex).filter((key): key is string => Boolean(key));
  return { preview: withCompletedKeys(preview, completed), seq: sequence.latest() };
}

/** One-shot seed reader. No memberships, live projections, observers or timers. */
export class ResponsePreviewReader {
  private readonly reads = new Set<{ ids: Set<string>; invalid: Set<string> }>();
  constructor(private readonly sources: {
    loaded(id: string): PiWebSession | undefined;
    locate(id: string): Promise<{ path: string } | undefined>;
  }) {}
  async read(ids: string[], sequence: PreviewSequence, signal?: AbortSignal): Promise<PreviewSeeds> {
    if (!ids.length || ids.length > PREVIEW_BATCH_LIMIT || new Set(ids).size !== ids.length || ids.some(id => !isSessionReferenceId(id))) throw new PreviewRequestError("Invalid preview session IDs");
    signal?.throwIfAborted();
    const token = { ids: new Set(ids), invalid: new Set<string>() }; this.reads.add(token);
    const result: PreviewSeeds = { previews: Object.create(null), watermarks: Object.create(null), retryIds: [] };
    const accept = (id: string, seed: ReturnType<typeof loadedSeed>) => {
      if (!seed || token.invalid.has(id)) { result.retryIds.push(id); return; }
      result.previews[id] = seed.preview; result.watermarks[id] = seed.seq;
    };
    try {
      // Drain already-queued committed DTOs before the atomic capture. Tokens
      // remain owned during this boundary, including global disposal.
      await Promise.resolve(); signal?.throwIfAborted();
      if (token.invalid.size) return { ...result, retryIds: ids };
      const cold = new Set(ids.filter(id => !this.sources.loaded(id)));
      reserve(cold.size);
      const jobs = await Promise.allSettled(ids.map(async id => {
        if (!cold.has(id)) {
          const live = this.sources.loaded(id);
          accept(id, live ? loadedSeed(live, sequence) : undefined); return;
        }
        reserved--; await acquire(signal);
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            const start = sequence.latest();
            const location = await this.sources.locate(id);
            let unstable = false;
            const preview = location ? await savedResponsePreview(location.path, false, signal, true, () => { unstable = true; }) : { status: "unavailable" as const };
            signal?.throwIfAborted();
            if (token.invalid.has(id)) { accept(id, undefined); return; }
            // No await between final loaded recheck, interval proof and cut.
            const live = this.sources.loaded(id);
            if (live) { accept(id, loadedSeed(live, sequence)); return; }
            if (!unstable && sequence.interval(id, start) === "clean") {
              accept(id, { preview, seq: sequence.latest() }); return;
            }
          }
          accept(id, undefined);
        } finally { release(); }
      }));
      const failed = jobs.find((job): job is PromiseRejectedResult => job.status === "rejected");
      if (failed) throw failed.reason;
      for (const id of token.invalid) {
        delete result.previews[id]; delete result.watermarks[id];
        if (!result.retryIds.includes(id)) result.retryIds.push(id);
      }
    } finally { this.reads.delete(token); }
    if (Buffer.byteLength(JSON.stringify({ ok: true, ...result })) > PREVIEW_HTTP_BYTES) throw new PreviewRequestError("Preview response exceeds budget", 413);
    return result;
  }
  disposeSession(id: string) { for (const read of this.reads) if (read.ids.has(id)) read.invalid.add(id); }
  dispose() { for (const read of this.reads) for (const id of read.ids) read.invalid.add(id); }
}
