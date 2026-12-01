import { PREVIEW_BATCH_LIMIT, type ResponsePreview } from "../../server/shared/responsePreview.js";

/** One projection per open drawer, fed by the application's shared socket. */
export class ResponsePreviews {
  readonly values = new Map<string, ResponsePreview>();
  private versions = new Map<string, number>();
  private generation = 0;
  private serverGeneration?: string;
  private retiredGenerations = new Set<string>();
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private socketId?: string;
  private membershipRevision = 0;
  private published = false;
  private retry?: ReturnType<typeof setTimeout>;
  constructor(private readonly changed: () => void, private readonly load: (ids: string[], signal: AbortSignal) => Promise<Record<string, ResponsePreview>>, private readonly subscribe?: (socketId: string, revision: number, ids: string[]) => Promise<void>) {}

  target(socketId?: string) {
    this.socketId = socketId; this.membershipRevision = 0; this.published = false;
    if (this.retry) clearTimeout(this.retry); this.retry = undefined;
    this.publish();
    if (socketId && this.versions.size) void this.hydrate();
  }
  envelope(revision: number, id: string, value: ResponsePreview) {
    if (revision === this.membershipRevision) this.snapshot(id, value);
  }
  private publish() {
    if (!this.socketId || !this.subscribe) return;
    const ids = [...this.versions.keys()];
    if (!ids.length && !this.published) return;
    this.published = ids.length > 0;
    const socket = this.socketId; const revision = ++this.membershipRevision;
    void this.subscribe(socket, revision, ids).catch(() => {
      if (socket !== this.socketId || revision !== this.membershipRevision || !ids.length) return;
      if (this.retry) clearTimeout(this.retry);
      this.retry = setTimeout(() => { this.retry = undefined; this.publish(); void this.hydrate(); }, 1000);
    });
  }

  open(ids: string[]) {
    this.close();
    for (const id of ids.slice(0, PREVIEW_BATCH_LIMIT)) { this.versions.set(id, 0); this.values.set(id, { status: "loading" }); }
    this.publish(); void this.hydrate();
  }
  /** Retain only cards intersecting the scroll viewport, not the entire drawer. */
  visible(ids: string[]) {
    ids = ids.slice(0, PREVIEW_BATCH_LIMIT);
    const next = new Set(ids);
    if (next.size === this.versions.size && ids.every((id) => this.versions.has(id))) return;
    for (const id of this.versions.keys()) if (!next.has(id)) { this.versions.delete(id); this.values.delete(id); }
    for (const id of ids) if (!this.versions.has(id)) { this.versions.set(id, 0); if (!this.values.has(id)) this.values.set(id, { status: "loading" }); }
    this.publish(); void this.hydrate();
    this.schedule();
  }
  close() {
    this.generation++;
    this.controller?.abort();
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.retry) clearTimeout(this.retry); this.retry = undefined;
    this.values.clear(); this.versions.clear(); this.publish();
  }
  snapshot(id: string, value: ResponsePreview) {
    if (!this.versions.has(id) || this.isOlder(id, value)) return;
    this.versions.set(id, this.versions.get(id)! + 1);
    this.acceptGeneration(value);
    this.values.set(id, value);
    this.schedule();
  }
  async hydrate() {
    this.controller?.abort();
    if (!this.versions.size) { this.generation++; return; }
    const controller = this.controller = new AbortController();
    const generation = ++this.generation;
    const ids = [...this.versions.keys()];
    for (let offset = 0; offset < ids.length; offset += PREVIEW_BATCH_LIMIT) {
      const batch = ids.slice(offset, offset + PREVIEW_BATCH_LIMIT);
      const versions = batch.map((id) => this.versions.get(id));
      const serverGeneration = this.serverGeneration;
      try {
        const values = await this.load(batch, controller.signal);
        if (generation !== this.generation) return;
        const observedGeneration = this.serverGeneration;
        for (let i = 0; i < batch.length; i++) {
          const id = batch[i];
          const value = values[id]; const current = this.values.get(id);
          if (!this.versions.has(id) || !value || this.isOlder(id, value)) continue;
          const versioned = value.generation && typeof value.revision === "number" && current?.generation && typeof current.revision === "number";
          // Publication revisions, not arrival order, decide within one server generation.
          const sameGeneration = versioned && value.generation === current!.generation;
          // A restart returned by HTTP is authoritative only if no newer generation
          // was observed on the socket while this request was in flight.
          const restarted = versioned && serverGeneration === observedGeneration && serverGeneration === current!.generation && value.generation !== current!.generation;
          if (sameGeneration || restarted || (versions[i] === this.versions.get(id) && (serverGeneration === observedGeneration || !value.generation || value.generation === observedGeneration))) {
            this.acceptGeneration(value); this.values.set(id, value);
          }
        }
        this.schedule();
      } catch (error) {
        if (controller.signal.aborted || generation !== this.generation) return;
        if ((error as { status?: number })?.status === 429) {
          if (this.retry) clearTimeout(this.retry);
          this.retry = setTimeout(() => { this.retry = undefined; void this.hydrate(); }, 1000);
          return;
        }
        for (let i = 0; i < batch.length; i++) if (versions[i] === this.versions.get(batch[i])) this.values.set(batch[i], { status: "error" });
        this.schedule();
      }
    }
  }
  private isOlder(id: string, value: ResponsePreview) {
    const current = this.values.get(id);
    if (value.generation && this.retiredGenerations.has(value.generation)) return true;
    return Boolean(current?.generation && current.generation === value.generation && typeof current.revision === "number" && typeof value.revision === "number" && value.revision < current.revision);
  }
  private acceptGeneration(value: ResponsePreview) {
    if (!value.generation || value.generation === this.serverGeneration) return;
    if (this.serverGeneration) this.retiredGenerations.add(this.serverGeneration);
    this.serverGeneration = value.generation;
    // Bound restart metadata; transport replay filtering is the outer guard.
    if (this.retiredGenerations.size > 8) this.retiredGenerations.delete(this.retiredGenerations.values().next().value!);
  }
  refresh() { this.schedule(); }
  private schedule() {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.changed(); }, 100);
  }
}
