import { PREVIEW_BATCH_LIMIT, type ResponsePreview } from "../../server/shared/responsePreview.js";
import { applyPreviewEvent, isToolArgumentEvent } from "../../server/shared/previewFold.js";
import type { PreviewSeeds } from "../../server/session/responsePreview.js";

type Wire = { seq: number; type: string; sessionId?: string; event?: any; message?: any; entryId?: string; kind?: string };
type Member = { dirty: boolean; inFlight: boolean; cut: number; lostThrough: number; buffer: Array<{ wire: Wire; bytes: number }>; needsCommit: boolean; pendingEntries: Set<string>; seen: Set<string> };
const BUFFER_BYTES = 512 * 1024;
const BUFFER_EVENTS = 256;
const PER_ID_EVENTS = 64;

/** One visible-only consumer of the existing canonical socket, not another live channel. */
export class ResponsePreviews {
  readonly values = new Map<string, ResponsePreview>();
  private readonly members = new Map<string, Member>();
  private readonly requests = new Set<{ controller: AbortController; ids: string[] }>();
  private epoch = 0;
  private ready = false;
  private cursor = 0;
  private bytes = 0;
  private events = 0;
  private paint?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private reconcile?: ReturnType<typeof setTimeout>;
  constructor(private readonly changed: () => void, private readonly load: (ids: string[], signal: AbortSignal) => Promise<PreviewSeeds>) {}

  connection() {
    this.epoch++; this.ready = false; this.cursor = 0;
    for (const request of this.requests) request.controller.abort();
    this.requests.clear();
    for (const member of this.members.values()) {
      this.clearBuffer(member); member.dirty = true; member.inFlight = false;
      member.cut = member.lostThrough = 0; member.needsCommit = false;
      member.pendingEntries.clear(); member.seen.clear();
    }
    this.clearTimers();
  }
  hello(seq: number) {
    if (!Number.isSafeInteger(seq) || seq < 0) return;
    if (this.ready) this.connection();
    this.cursor = seq; this.ready = true; void this.hydrate();
  }
  open(ids: string[]) { this.close(); this.visible(ids); }
  visible(ids: string[]) {
    const next = new Set(ids.slice(0, PREVIEW_BATCH_LIMIT));
    for (const [id, member] of this.members) if (!next.has(id)) {
      this.clearBuffer(member); this.members.delete(id); this.values.delete(id);
    }
    for (const id of next) if (!this.members.has(id)) {
      this.members.set(id, { dirty: true, inFlight: false, cut: this.cursor, lostThrough: 0, buffer: [], needsCommit: false, pendingEntries: new Set(), seen: new Set() });
      this.values.set(id, { status: "loading" });
    }
    for (const request of this.requests) if (request.ids.every(id => !this.members.has(id))) request.controller.abort();
    if (!this.members.size) this.clearTimers();
    void this.hydrate(); this.refresh();
  }
  close() {
    for (const request of this.requests) request.controller.abort();
    this.requests.clear();
    for (const member of this.members.values()) this.clearBuffer(member);
    this.members.clear(); this.values.clear();
    this.bytes = this.events = 0; this.clearTimers();
  }
  private clearTimers() {
    for (const timer of [this.paint, this.retry, this.reconcile]) if (timer !== undefined) clearTimeout(timer);
    this.paint = this.retry = this.reconcile = undefined;
  }
  private clearBuffer(member: Member) {
    for (const event of member.buffer) { this.bytes -= event.bytes; this.events--; }
    member.buffer = [];
  }
  private invalidate(id: string, lostThrough = 0) {
    const member = this.members.get(id);
    if (!member) return;
    member.lostThrough = Math.max(member.lostThrough, lostThrough);
    member.dirty = true;
    const value = this.values.get(id);
    if (value) this.values.set(id, { ...value, uncertain: true });
    this.scheduleReconcile();
  }

  private scheduleReconcile() {
    if (!this.reconcile && this.ready) this.reconcile = setTimeout(() => {
      this.reconcile = undefined;
      for (const current of this.members.values()) if (current.needsCommit || current.pendingEntries.size) current.dirty = true;
      void this.hydrate();
    }, 100);
  }

  /** Inspect GLOBAL seq continuity before filtering IDs; per-session jumps are normal. */
  wire(wire: Wire, frame?: string) {
    if (!this.ready || !Number.isSafeInteger(wire.seq) || wire.seq <= this.cursor) return;
    if (wire.seq !== this.cursor + 1) {
      for (const [id, member] of this.members) { this.clearBuffer(member); this.invalidate(id, wire.seq); }
    }
    this.cursor = wire.seq;
    if (!wire.sessionId && ["agent_event", "committed_message", "state_changed", "session_deleted", "session_shutdown"].includes(wire.type)) {
      for (const id of this.members.keys()) this.invalidate(id, wire.seq);
      return;
    }
    const member = wire.sessionId ? this.members.get(wire.sessionId) : undefined;
    if (!member || !["agent_event", "committed_message", "state_changed", "session_deleted", "session_shutdown"].includes(wire.type)) return;
    // Observe the canonical sequence above, but never retain private argument fragments.
    if (wire.type === "agent_event" && wire.event && isToolArgumentEvent(wire.event)) return;
    if (member.dirty || member.inFlight) {
      // Short-lived existing authorized wire only. Never truncated, logged or painted.
      const bytes = frame !== undefined
        ? frame.length > BUFFER_BYTES ? Infinity : new TextEncoder().encode(frame).length
        : new TextEncoder().encode(JSON.stringify(wire)).length;
      if (this.bytes + bytes > BUFFER_BYTES || this.events >= BUFFER_EVENTS || member.buffer.length >= PER_ID_EVENTS) {
        this.clearBuffer(member); this.invalidate(wire.sessionId!, wire.seq); return;
      }
      member.buffer.push({ wire, bytes }); this.bytes += bytes; this.events++; return;
    }
    if (wire.seq > member.cut) this.fold(wire.sessionId!, member, wire);
  }

  private fold(id: string, member: Member, wire: Wire) {
    member.cut = wire.seq;
    if (wire.type === "committed_message") {
      if (!wire.message) {
        // entry_appended is metadata, not prose. A following canonical DTO can
        // satisfy it before the coalesced authoritative read is issued.
        if (["compaction", "branch_summary", "context_edit"].includes(wire.kind || "")) this.invalidate(id);
        else if (["message", "custom_message"].includes(wire.kind || "")) {
          if (wire.entryId && !member.seen.has(`${wire.entryId}:0`)) member.pendingEntries.add(wire.entryId);
          if (member.pendingEntries.size > 64) { member.pendingEntries.clear(); this.invalidate(id); }
          else this.scheduleReconcile();
        }
        return;
      }
      const message = wire.message;
      if (!message.entryId || ["compactionSummary", "branchSummary"].includes(message.role)) { this.invalidate(id); return; }
      const key = `${message.entryId}:0`;
      member.pendingEntries.delete(message.entryId);
      if (member.seen.has(key)) { member.needsCommit = false; return; }
      member.seen.add(key);
      if (member.seen.size > 256) member.seen.delete(member.seen.values().next().value!);
      const value = applyPreviewEvent(this.values.get(id), { type: "message_end", message: { ...message, previewKey: key } });
      if (value) this.values.set(id, value);
      member.needsCommit = false; this.refresh(); return;
    }
    if (wire.type !== "agent_event") { this.invalidate(id); return; }
    const event = wire.event;
    if (!event) return;
    if (event.type === "message_end") {
      // Only persisted-ID committed_message appends completed content. The
      // anonymous SDK end frame must not append the same message a second time.
      const value = applyPreviewEvent(this.values.get(id), { ...event, type: "message_finalize" });
      if (value) { this.values.set(id, value); this.refresh(); }
      member.needsCommit = true; this.scheduleReconcile(); return;
    }
    // Terminal ownership requires complete source, not the lossy live display
    // rows. The existing authoritative seed supplies the same projection as a cold read.
    if (["compaction_end", "agent_settled"].includes(event.type)) { this.invalidate(id); return; }
    if (event.type === "message_update") {
      const delta = event.assistantMessageEvent;
      if (delta?.type === "text_delta" || delta?.type === "thinking_delta") {
        const value = this.values.get(id);
        const type = delta.type === "thinking_delta" ? "thinking" : "text";
        const part = value?.status === "ready" ? value.messages?.at(-1)?.parts?.find(part => part.type === type && part.index === (delta.contentIndex ?? 0)) : undefined;
        if (!value?.active || !part) { this.invalidate(id, wire.seq); return; }
      }
    }
    const previous = this.values.get(id);
    const restartingStatus = event.type === "agent_start" && Boolean(previous?.runtimeStatus);
    const value = applyPreviewEvent(previous, event);
    if (value) { this.values.set(id, value); this.refresh(); }
    // A terminal seed can omit a row owned by its status. Once a run clears
    // that owner, recover current-response history from the existing reader,
    // not from redacted text. This adds one coalesced read only on such restarts.
    if (restartingStatus) this.invalidate(id);
  }

  async hydrate() {
    if (!this.ready) return;
    const ids = [...this.members].filter(([, member]) => member.dirty && !member.inFlight).map(([id]) => id);
    if (!ids.length) return;
    const epoch = this.epoch; const start = this.cursor;
    const owners = new Map(ids.map(id => [id, this.members.get(id)!]));
    for (const member of owners.values()) member.inFlight = true;
    const request = { ids, controller: new AbortController() }; this.requests.add(request);
    try {
      const seeds = await this.load(ids, request.controller.signal);
      if (epoch !== this.epoch || request.controller.signal.aborted) return;
      for (const id of ids) {
        const member = owners.get(id)!;
        if (this.members.get(id) !== member) continue;
        const value = seeds.previews[id], cut = seeds.watermarks[id];
        if (!value || !Number.isSafeInteger(cut) || cut < start || cut < member.lostThrough) continue;
        this.values.set(id, value); member.cut = cut; member.dirty = false; member.needsCommit = false; member.pendingEntries.clear();
        member.seen = new Set(value.completedKeys ?? (value.status === "ready" ? value.messages?.flatMap(message => message.id ? [message.id] : []) : []));
        const buffered = member.buffer; this.clearBuffer(member);
        for (const event of buffered) if (event.wire.seq > cut) {
          this.fold(id, member, event.wire);
          if (member.dirty) {
            // No subsequent delta may fold against known-invalid context. The
            // next seed must cover every remaining discarded buffered frame.
            member.lostThrough = Math.max(member.lostThrough, ...buffered.map(item => item.wire.seq));
            break;
          }
        }
      }
      this.refresh();
    } catch (error) {
      if (epoch !== this.epoch || request.controller.signal.aborted) return;
      // Admission/consistency retries never poison a previously useful value.
      if ((error as { status?: number }).status !== 429) for (const id of ids) {
        if (this.members.get(id) === owners.get(id) && this.values.get(id)?.status === "loading") this.values.set(id, { status: "error" });
      }
      this.refresh();
    } finally {
      this.requests.delete(request);
      if (epoch === this.epoch) for (const [id, member] of owners) if (this.members.get(id) === member) member.inFlight = false;
      if (this.ready && [...this.members.values()].some(member => member.dirty) && !this.retry) this.retry = setTimeout(() => {
        this.retry = undefined; void this.hydrate();
      }, 1000);
    }
  }
  refresh() {
    if (!this.paint && this.members.size) this.paint = setTimeout(() => { this.paint = undefined; this.changed(); }, 100);
  }
}
