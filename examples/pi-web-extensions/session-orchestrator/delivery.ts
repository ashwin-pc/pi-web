import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

export type CompletionMessage = { customType: string; content: string | Array<{ type: "text"; text: string }>; display: boolean; details: Record<string, unknown> };
export type CompletionInput = { deliveryId: string; message: CompletionMessage };
export type ParentIdentity = { sessionId: string; sessionFile?: string };
export type Receipt = { state: "saved" | "pending"; entryId?: string; reason?: string; read?: boolean };
type SavedProof = Receipt | { state: "absent" };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function signature(message: CompletionMessage): string {
  return createHash("sha256").update(canonical(message)).digest("hex");
}
const REGISTRY = Symbol.for("pi-web.session-orchestrator.delivery-claims.v1");
type Registry = { claims: Map<string, string>; saved?: Set<string> };
const globals = globalThis as typeof globalThis & { [REGISTRY]?: Registry };
// Never evict an acknowledged claim: an older journal can reappear after ACK.
// Capacity exhaustion fails closed until a FULL process restart, not /reload.
export const CLAIM_CAPACITY = 100_000;
const registry: Registry = globals[REGISTRY] ??= { claims: new Map() };
// Prior module versions did not distinguish ACKs: retain all existing claims
// conservatively. A known saved logical ID must never be released via an alias.
const savedClaims = registry.saved ??= new Set(registry.claims.keys());
function key(parent: ParentIdentity, deliveryId: string): string {
  // Public SDK paths may alias one file. Copies sharing a UUID are ambiguous
  // too: fail closed by sharing ownership, just like the journal namespace.
  return JSON.stringify([parent.sessionId, deliveryId]);
}
function stamp(s: Awaited<ReturnType<typeof stat>>): string {
  return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");
}

/** Read-only observer. Never opens SessionManager (which may repair the file).
 * A stable stat cache makes unchanged pending polls read zero transcript bytes.
 * Changed files are scanned fully; this deliberately avoids an incremental parser.
 */
export class SavedReceiptReader {
  private path?: string;
  private identity?: string;
  private size = 0;
  private cachedStamp?: string;
  private cached = new Map<string, SavedProof>();
  private uncertainIdentity = false;
  private reading: Promise<unknown> = Promise.resolve();

  read(parent: ParentIdentity, input: CompletionInput): Promise<Receipt | { state: "absent" }> {
    const next = this.reading.catch(() => {}).then(() => this.observe(parent, input));
    this.reading = next;
    return next;
  }
  private async observe(parent: ParentIdentity, input: CompletionInput): Promise<Receipt | { state: "absent" }> {
    if (!parent.sessionFile || !parent.sessionId || parent.sessionId === "unknown") return { state: "pending", reason: "Persistent parent session required" };
    const path = resolve(parent.sessionFile);
    if (this.path && this.path !== path) this.uncertainIdentity = true;
    this.path = path;
    let before;
    try { before = await stat(path); }
    catch (error: any) {
      // A known SDK filename may not exist until the first assistant flush.
      if (error?.code === "ENOENT" && !this.identity) return { state: "absent" };
      throw error;
    }
    const identity = `${before.dev}:${before.ino}`;
    if ((this.identity && this.identity !== identity) || before.size < this.size) this.uncertainIdentity = true;
    this.identity = identity; this.size = before.size;
    if (this.uncertainIdentity) return { state: "pending", reason: "Parent file replaced or truncated; saved evidence uncertain" };
    const requested = JSON.stringify([parent.sessionId, input.deliveryId, signature(input.message)]);
    const currentStamp = stamp(before);
    if (this.cachedStamp === currentStamp && this.cached.has(requested)) return this.cached.get(requested)!;
    const file = await open(path, "r");
    let bytes: Buffer;
    try {
      if (stamp(await file.stat()) !== currentStamp) return { state: "pending", reason: "Parent file changed during observation" };
      bytes = await file.readFile();
      if (stamp(await file.stat()) !== currentStamp || stamp(await stat(path)) !== currentStamp) return { state: "pending", reason: "Parent file changed during observation" };
    } finally { await file.close(); }
    let complete = bytes.length > 0 && bytes.at(-1) === 10;
    const end = bytes.lastIndexOf(10);
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end + 1)); }
    catch { return { state: "pending", reason: "Invalid UTF-8 in parent file" }; }
    const lines = text.split("\n"); lines.pop();
    let header: any;
    try { header = JSON.parse(lines.shift() || ""); } catch { return { state: "pending", reason: "Invalid session header" }; }
    if (header.type !== "session" || header.id !== parent.sessionId || header.version !== 3) return { state: "pending", reason: "Session identity uncertain" };
    let result: Receipt | { state: "absent" } | undefined;
    let read = false;
    for (const line of lines) {
      let entry: any;
      try { entry = JSON.parse(line); } catch { complete = false; continue; }
      if (!entry || Array.isArray(entry) || typeof entry.type !== "string" || typeof entry.id !== "string" || !entry.id) {
        complete = false; continue;
      }
      if (entry.type === "message" && (!entry.message || typeof entry.message.role !== "string")) {
        complete = false; continue;
      }
      if (input.message.customType === "agent-message" && entry.type === "custom" && entry.customType === "agent-message-read" && Array.isArray(entry.data?.deliveryIds) && entry.data.deliveryIds.includes(input.deliveryId)) read = true;
      const message = entry.type === "custom_message" ? entry : entry.type === "message" && entry.message?.role === "custom" ? entry.message : undefined;
      if (message?.details?.deliveryId !== input.deliveryId) continue;
      const saved = { customType: message.customType, content: message.content, display: message.display, details: message.details };
      if (signature(saved) !== signature(input.message)) throw new Error("Immutable delivery payload mismatch on disk");
      result = { state: "saved", entryId: entry.id };
    }
    if (result?.state === "saved" && read) result = { ...result, read: true };
    result ??= complete ? { state: "absent" } : { state: "pending", reason: "Incomplete or malformed parent JSONL; saved absence unknown" };
    if (this.cachedStamp !== currentStamp) this.cached.clear();
    this.cachedStamp = currentStamp;
    // Only pending journal items are queried; bound even hostile callers.
    if (this.cached.size < 4096) this.cached.set(requested, result);
    return result;
  }
}

/** Positive acknowledgement from the typed host route that it did not invoke
 * the SDK. Never use this for native SDK throws or ambiguous HTTP failures. */
export class SubmissionNotAttempted extends Error {}

export class CompletionDelivery {
  constructor(private readonly reader = new SavedReceiptReader()) {}
  /** Only unattempted extension-owned intents may be replaced. */
  submitted(identity: ParentIdentity, deliveryId: string): boolean {
    return registry.claims.has(key(identity, deliveryId));
  }
  async deliver(identity: ParentIdentity, request: CompletionInput, send: (message: CompletionMessage) => unknown, active: () => boolean): Promise<Receipt> {
    const parent = { ...identity };
    // Snapshot exactly the JSON payload the fsync'd journal can replay, before
    // the first await. Neither caller mutation nor SDK mutation changes it.
    const input = JSON.parse(JSON.stringify(request)) as CompletionInput;
    const claimKey = key(parent, input.deliveryId);
    const digest = signature(input.message);
    const previous = registry.claims.get(claimKey);
    if (previous && previous !== digest) throw new Error("Immutable delivery payload mismatch");
    const saved = await this.reader.read(parent, input);
    if (!active()) return { state: "pending", reason: "Orchestrator instance replaced" };
    const latest = registry.claims.get(claimKey);
    if (latest && latest !== digest) throw new Error("Immutable delivery payload mismatch");
    if (saved.state === "saved") {
      if (!latest && registry.claims.size >= CLAIM_CAPACITY) throw new Error("Delivery claim capacity exhausted; full pi-web process restart required");
      registry.claims.set(claimKey, digest);
      savedClaims.add(claimKey);
      return saved;
    }
    if (saved.state !== "absent") return saved;
    // Synchronous final check + claim + invocation. No await may split these.
    if (!active()) return { state: "pending" };
    const existing = registry.claims.get(claimKey);
    if (existing && existing !== digest) throw new Error("Immutable delivery payload mismatch");
    if (existing) return { state: "pending", reason: "Submission unconfirmed (may be queued); reload cannot retry. If stuck, full pi-web process restart required" };
    if (registry.claims.size >= CLAIM_CAPACITY) throw new Error("Delivery claim capacity exhausted; full pi-web process restart required");
    registry.claims.set(claimKey, digest);
    // Throw, rejection, void and enqueue all consume the claim. No refusal proof.
    try {
      const returned = send(JSON.parse(JSON.stringify(input.message)) as CompletionMessage);
      if (returned && typeof (returned as PromiseLike<unknown>).then === "function") await returned;
    } catch (error) {
      if (!(error instanceof SubmissionNotAttempted)) throw error;
      // Only the explicit host pre-submission rejection contract can release
      // this fresh claim. Native throws/rejections/void still retain it forever.
      if (!savedClaims.has(claimKey)) registry.claims.delete(claimKey);
      return { state: "pending", reason: `Not submitted: ${error.message}` };
    }
    if (!active()) return { state: "pending", reason: "Orchestrator instance replaced" };
    const confirmed = await this.reader.read(parent, input);
    if (!active()) return { state: "pending", reason: "Orchestrator instance replaced" };
    if (confirmed.state === "saved") { savedClaims.add(claimKey); return confirmed; }
    return { state: "pending", reason: "Submitted; awaiting saved confirmation (normal SDK queueing may delay this)" };
  }
}
