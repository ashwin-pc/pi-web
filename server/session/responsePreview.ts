import { open } from "node:fs/promises";
import { entryMessage } from "./projection.js";

import { randomUUID } from "node:crypto";
import { assistantPreview, applyPreviewEvent, PREVIEW_BATCH_LIMIT, PREVIEW_PAYLOAD_BYTES, type PreviewEvent, type ResponsePreview } from "../shared/responsePreview.js";
import { isSessionReferenceId } from "../shared/sessionReference.js";
import type { PiWebSession } from "../types.js";
import { visibleTranscriptMessage } from "../shared/transcriptPresentation.js";
export const PREVIEW_SCAN_BYTES = 512 * 1024;

// Process-wide I/O budget, including concurrent HTTP requests. No file cache.
let reading = 0;
const waiters: Array<{ start(): void }> = [];
let reserved = 0;
export class PreviewRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
function reserve(count: number) {
  if (reading + reserved + waiters.length + count > 36) throw new PreviewRequestError("Preview reader busy", 429);
  reserved += count;
}
async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (reading >= 4) await new Promise<void>((resolve, reject) => {
    const waiter = { start: () => { signal?.removeEventListener("abort", abort); resolve(); } };
    const abort = () => { const index = waiters.indexOf(waiter); if (index >= 0) waiters.splice(index, 1); reject(signal?.reason); };
    waiters.push(waiter); signal?.addEventListener("abort", abort, { once: true });
  });
  else reading++;
}
function release() { const next = waiters.shift(); if (next) next.start(); else reading--; }

/**
 * SessionManager reconstructs the leaf as the last persisted entry with an id.
 * Walk the available branch inside the existing byte budget before classifying
 * retries/tool-result boundaries. Only the serialized display retains four messages.
 * Missing required ancestry, malformed records, concurrent writes, and exhausted budgets
 * deliberately yield unavailable. This does not load a session/runtime.
 */
export async function savedResponsePreview(path: string, admitted = false, signal?: AbortSignal, slotHeld = false): Promise<ResponsePreview> {
  if (!slotHeld) {
    if (!admitted) reserve(1);
    reserved--;
    await acquire(signal);
  }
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
      signal?.throwIfAborted();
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
  finally { if (!slotHeld) release(); }
}

export const PREVIEW_HTTP_BYTES = 1024 * 1024 + 16 * 1024;
export const PREVIEW_FRAME_BYTES = 33 * 1024;
export interface PreviewTarget {
  send(event: unknown): boolean;
  onClose(close: () => void): () => void;
}
interface Membership {
  revision: number;
  ids: Set<string>;
  pending: Map<string, ResponsePreview>;
  target: PreviewTarget;
  unbind: () => void;
  timer?: ReturnType<typeof setTimeout>;
  read?: AbortController;
}
interface Projection {
  session: PiWebSession;
  leaf: unknown;
  preview: ResponsePreview;
  retryStatus?: ResponsePreview["runtimeStatus"];
}

/** Passive projection and exact-socket delivery. Never a runtime/history cache. */
export class ResponsePreviewTracker {
  private readonly generation = randomUUID();
  private revision = 0;
  private readonly memberships = new Map<string, Membership>();
  private readonly projections = new Map<string, Projection>();
  private readonly reads = new Set<{ ids: Set<string>; invalid: Set<string> }>();
  constructor(private readonly sources: {
    loaded(id: string): PiWebSession | undefined;
    locate(id: string): Promise<{ path: string } | undefined>;
  }) {}

  private validate(ids: string[], empty = false) {
    if (!Array.isArray(ids) || (!empty && !ids.length) || ids.length > PREVIEW_BATCH_LIMIT || new Set(ids).size !== ids.length || ids.some(id => !isSessionReferenceId(id) || id.length > 256)) throw new PreviewRequestError("Invalid preview session IDs");
  }
  private stamp(value: ResponsePreview): ResponsePreview {
    const preview = { ...value, generation: this.generation, revision: ++this.revision };
    return Buffer.byteLength(JSON.stringify(preview)) <= PREVIEW_PAYLOAD_BYTES ? preview : { status: "unavailable", generation: this.generation, revision: this.revision };
  }
  private interested(id: string) { return [...this.memberships.values()].some(member => member.ids.has(id)); }
  private loaded(value: PiWebSession): ResponsePreview {
    const leaf = value.sessionManager.getLeafId?.();
    const projection = this.projections.get(value.sessionId);
    if (projection?.session === value && projection.leaf === leaf) return projection.preview;
    // SDK owns the live prefix even before this overview subscribed. No global
    // observer cache or full-history rescan per token is needed.
    const streaming = value.agent.state.streamingMessage;
    const messages = streaming ? [...value.messages, streaming] : value.messages;
    const preview = this.stamp({ ...assistantPreview(messages, false, { streaming: value.isStreaming, retrying: Boolean(value.isRetrying), settled: !value.isStreaming && !value.isRetrying }), ...(streaming ? { active: true } : {}) });
    if (this.interested(value.sessionId)) this.projections.set(value.sessionId, { session: value, leaf, preview });
    return preview;
  }
  async read(ids: string[], signal?: AbortSignal): Promise<Record<string, ResponsePreview>> {
    this.validate(ids);
    signal?.throwIfAborted();
    const cold = new Set(ids.filter(id => !this.sources.loaded(id)));
    // Reserve the entire cold batch BEFORE locate/file work. Locate shares the
    // same four active slots, not an unbounded pre-admission Promise.all.
    reserve(cold.size);
    const token = { ids: new Set(ids), invalid: new Set<string>() }; this.reads.add(token);
    const result: Record<string, ResponsePreview> = Object.create(null);
    try {
      const jobs = await Promise.allSettled(ids.map(async id => {
        if (!cold.has(id)) { result[id] = this.loaded(this.sources.loaded(id)!); return; }
        reserved--;
        await acquire(signal);
        try {
          const location = await this.sources.locate(id);
          signal?.throwIfAborted();
          const saved = location ? await savedResponsePreview(location.path, false, signal, true) : { status: "unavailable" as const };
          const live = this.sources.loaded(id);
          result[id] = token.invalid.has(id) ? { status: "unavailable", generation: this.generation, revision: 0 } : live ? this.loaded(live) : this.stamp(saved);
        } finally { release(); }
      }));
      const failed = jobs.find((job): job is PromiseRejectedResult => job.status === "rejected");
      if (failed) throw failed.reason;
      for (const id of token.invalid) result[id] = { status: "unavailable", generation: this.generation, revision: 0 };
    } finally { this.reads.delete(token); }
    if (Buffer.byteLength(JSON.stringify({ ok: true, previews: result })) > PREVIEW_HTTP_BYTES) throw new PreviewRequestError("Preview response exceeds budget", 413);
    return result;
  }

  async subscribe(socketId: string, revision: number, ids: string[], target: PreviewTarget) {
    this.validate(ids, true);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new PreviewRequestError("Invalid preview subscription revision");
    let member = this.memberships.get(socketId);
    if (member && revision <= member.revision) return { revision: member.revision };
    if (!member) {
      member = { revision, ids: new Set(), pending: new Map(), target, unbind: () => {} };
      this.memberships.set(socketId, member);
      member.unbind = target.onClose(() => this.unsubscribeSocket(socketId));
    }
    member.read?.abort(); member.read = undefined;
    if (member.timer) clearTimeout(member.timer);
    member.timer = undefined;
    member.revision = revision; member.ids = new Set(ids); member.pending.clear();
    for (const id of this.projections.keys()) if (!this.interested(id)) this.projections.delete(id);
    // Empty membership is a tombstone until this exact socket closes.
    if (!ids.length) return { revision };
    try {
      const controller = member.read = new AbortController();
      const previews = await this.read(ids, controller.signal);
      if (this.memberships.get(socketId) !== member || member.revision !== revision) return { revision };
      for (const id of ids) {
        // Zero is a fenced/disposed read, never a publication revision.
        if (previews[id].revision === 0) continue;
        const current = member.pending.get(id);
        if (!current || (current.revision ?? 0) < (previews[id].revision ?? 0)) member.pending.set(id, previews[id]);
      }
      this.schedule(member);
    } catch (error) {
      if (this.memberships.get(socketId) !== member || member.revision !== revision) return { revision };
      // Membership remains live on admission failure; client may rehydrate/retry.
      throw error;
    }
    return { revision };
  }
  private appended(value: PiWebSession, previous: unknown) {
    if (typeof previous !== "string") return false;
    let leaf = value.sessionManager.getLeafId?.();
    for (let count = 0; leaf && count < 64; count++) {
      if (leaf === previous) return true;
      const entry = value.sessionManager.getEntry?.(leaf) as { parentId?: unknown } | undefined;
      if (!entry || typeof entry.parentId !== "string" || entry.parentId === leaf) return false;
      leaf = entry.parentId;
    }
    return false;
  }
  observe(value: PiWebSession, event: PreviewEvent) {
    const id = value.sessionId;
    if (!this.interested(id)) return;
    const cached = this.projections.get(id);
    // On first event seed from SDK state. message_end is already persisted;
    // settled/branch changes must recompute canonical status, never double append.
    const reset = !cached || cached.session !== value || cached.leaf !== value.sessionManager.getLeafId?.() || ["agent_settled", "compaction_end"].includes(event.type || "");
    let preview: ResponsePreview;
    if (reset) {
      this.projections.delete(id);
      preview = this.loaded(value);
      if (value.isRetrying && cached?.retryStatus && this.appended(value, cached.leaf)) preview = this.stamp({ ...preview, runtimeStatus: cached.retryStatus });
      // Snapshot already owns committed/start/update message content. Event-only
      // retry/backoff/tool output state is not represented in SDK messages.
      if (event.type?.startsWith("auto_retry_") || event.type?.startsWith("tool_execution_") || event.type === "agent_start") {
        const folded = applyPreviewEvent(preview, event);
        if (folded) preview = this.stamp(folded);
        this.projections.set(id, { session: value, leaf: value.sessionManager.getLeafId?.(), preview });
      }
    } else {
      const next = applyPreviewEvent(cached.preview, event);
      if (!next) return;
      preview = this.stamp(next);
      this.projections.set(id, { session: value, leaf: value.sessionManager.getLeafId?.(), preview });
    }
    const projection = this.projections.get(id);
    if (projection) {
      projection.preview = preview;
      projection.retryStatus = value.isRetrying ? event.type?.startsWith("auto_retry_") ? preview.runtimeStatus : cached?.retryStatus && (cached.leaf === projection.leaf || this.appended(value, cached.leaf)) ? cached.retryStatus : undefined : undefined;
    }
    for (const member of this.memberships.values()) if (member.ids.has(id)) {
      member.pending.set(id, preview); this.schedule(member);
    }
  }
  private schedule(member: Membership) {
    if (member.timer || !member.pending.size) return;
    member.timer = setTimeout(() => {
      member.timer = undefined;
      let count = 0;
      for (const [id, preview] of member.pending) {
        if (++count > 4) break;
        const event = { type: "session_response_preview", subscriptionRevision: member.revision, sessionId: id, preview };
        if (Buffer.byteLength(JSON.stringify(event)) > PREVIEW_FRAME_BYTES) { member.pending.delete(id); continue; }
        if (!member.target.send(event)) break;
        member.pending.delete(id);
      }
      this.schedule(member);
    }, 100);
    member.timer.unref?.();
  }
  private unsubscribeSocket(id: string) {
    const member = this.memberships.get(id);
    if (!member) return;
    member.read?.abort();
    if (member.timer) clearTimeout(member.timer);
    member.pending.clear(); member.unbind(); this.memberships.delete(id);
    for (const sessionId of this.projections.keys()) if (!this.interested(sessionId)) this.projections.delete(sessionId);
  }
  disposeSession(id: string) {
    this.projections.delete(id);
    for (const token of this.reads) if (token.ids.has(id)) token.invalid.add(id);
    for (const member of this.memberships.values()) member.pending.delete(id);
  }
  dispose() {
    for (const token of this.reads) for (const id of token.ids) token.invalid.add(id);
    for (const id of this.memberships.keys()) this.unsubscribeSocket(id);
    this.projections.clear();
  }
}
