import { randomUUID } from "node:crypto";
import { CompletionDelivery, SubmissionNotAttempted, type CompletionMessage } from "./delivery.js";

export const MESSAGE_KINDS = ["task", "question", "answer", "handoff", "notice"] as const;
export type MessageKind = typeof MESSAGE_KINDS[number];
export type PeerMessage = {
  deliveryId: string; targetId: string; kind: MessageKind; text: string;
  state: "queued" | "delivered" | "read";
  sessionFile?: string; reason?: string; supersededBy?: string;
};
type Dependencies = {
  owner(): string;
  api(method: string, path: string, body?: Record<string, unknown>): Promise<any>;
  active(): boolean;
  persist(): void;
};

/** Wire contract mirrored by the host's fixed envelope; covered by contract tests.
 * This helper remains installable beside delivery.ts, with no runtime package
 * import or dependency on Notepad or the pi-web source checkout.
 */
export function peerEnvelope(sender: string, entry: PeerMessage): CompletionMessage {
  return {
    customType: "agent-message", display: true,
    content: [{ type: "text", text: `[Agent ${sender} · ${entry.kind} · ${entry.deliveryId}]\n\n${entry.text}` }],
    details: { deliveryId: entry.deliveryId, senderSessionId: sender, kind: entry.kind },
  };
}

/** Sender-owned durable intents. Reuses completion submission claims and saved
 * record verification; the host does not acquire a second durable queue.
 */
export class PeerMessaging {
  private entries: PeerMessage[] = [];
  private coordinators = new Map<string, CompletionDelivery>();
  private targetCursor = 0;
  constructor(private readonly deps: Dependencies) {}
  snapshot() { return this.entries; }
  get pending() { return this.entries.some(entry => !entry.supersededBy && entry.state !== "read"); }
  queued(id: string) { return this.entries.some(entry => entry.deliveryId === id && !entry.supersededBy && entry.state === "queued"); }
  private coordinator(entry: PeerMessage) {
    let value = this.coordinators.get(entry.deliveryId);
    if (!value) { value = new CompletionDelivery(); this.coordinators.set(entry.deliveryId, value); }
    return value;
  }
  replaceable(entry: PeerMessage) {
    return entry.state === "queued" && !entry.supersededBy && !this.coordinator(entry).submitted({ sessionId: entry.targetId }, entry.deliveryId);
  }
  restore(entries: PeerMessage[] = []) {
    if (!Array.isArray(entries) || entries.length > 288 || entries.some(entry => !entry ||
      typeof entry.deliveryId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(entry.deliveryId) ||
      typeof entry.targetId !== "string" || !entry.targetId.trim() || entry.targetId.length > 256 || entry.targetId.trim() !== entry.targetId ||
      !MESSAGE_KINDS.includes(entry.kind) || typeof entry.text !== "string" || !entry.text.trim() || entry.text.length > 100_000 ||
      !["queued", "delivered", "read"].includes(entry.state) ||
      (entry.sessionFile !== undefined && typeof entry.sessionFile !== "string") ||
      (entry.reason !== undefined && typeof entry.reason !== "string") ||
      (entry.supersededBy !== undefined && typeof entry.supersededBy !== "string"))) throw new Error("Invalid peer-message journal; not replayed");
    if (new Set(entries.map(entry => entry.deliveryId)).size !== entries.length) throw new Error("Duplicate peer-message IDs; not replayed");
    this.entries = entries;
  }
  enqueue(input: { id: string; kind: MessageKind; message: string; replace?: string }, commit?: (entry: PeerMessage) => void) {
    if (!this.deps.active() || !this.deps.owner()) throw new Error("Messaging runtime is unavailable");
    if (typeof input.id !== "string" || !input.id.trim() || input.id.trim() !== input.id || input.id.length > 256 || typeof input.message !== "string" || !input.message.trim() || input.message.length > 100_000 || !MESSAGE_KINDS.includes(input.kind)) throw new Error("Expected a target, message kind and nonblank literal message (maximum 100000 characters)");
    const old = input.replace ? this.entries.find(entry => entry.deliveryId === input.replace) : undefined;
    if (input.replace && (!old || old.targetId !== input.id || old.kind !== input.kind || !this.replaceable(old))) throw new Error("Only an unsubmitted queued message of the same kind and target can be replaced; SDK queues are never cleared");
    if (this.entries.filter(entry => !entry.supersededBy && entry.state !== "read").length - (old ? 1 : 0) >= 256) throw new Error("256 unread messages already retained; no message discarded or submitted");
    const entry: PeerMessage = { deliveryId: randomUUID(), targetId: input.id, kind: input.kind, text: input.message, state: "queued" };
    const before = this.entries;
    // Retain a bounded receipt history, never discard pending/unread messages.
    if (old) old.supersededBy = entry.deliveryId;
    const history = this.entries.filter(value => value !== old && (value.supersededBy || value.state === "read")).slice(old ? -31 : -32);
    if (old) history.push(old);
    this.entries = [...this.entries.filter(value => !value.supersededBy && value.state !== "read"), ...history, entry];
    try { if (commit) commit(entry); else this.deps.persist(); }
    catch (error) { this.entries = before; if (old) delete old.supersededBy; throw error; }
    const retained = new Set(this.entries.map(value => value.deliveryId));
    for (const id of this.coordinators.keys()) if (!retained.has(id)) this.coordinators.delete(id);
    return { messageId: entry.deliveryId, state: entry.state, replaceable: true };
  }
  status(ids?: string[]) {
    return this.entries.filter(entry => !ids?.length || ids.includes(entry.deliveryId)).map(entry => ({
      messageId: entry.deliveryId, sessionId: entry.targetId, kind: entry.kind, state: entry.state,
      replaceable: this.replaceable(entry), ...(entry.supersededBy ? { supersededBy: entry.supersededBy } : {}), ...(entry.reason ? { reason: entry.reason } : {}),
    }));
  }
  async flush() {
    // Preserve per-target order; independent recipients cannot starve siblings.
    const targets = new Set(this.entries.filter(entry => !entry.supersededBy && entry.state !== "read").map(entry => entry.targetId));
    const ids = [...targets];
    const selected = ids.length ? [...ids, ...ids].slice(this.targetCursor % ids.length, this.targetCursor % ids.length + Math.min(4, ids.length)) : [];
    this.targetCursor += selected.length;
    const results = await Promise.allSettled(selected.map(async target => {
      for (const entry of [...this.entries].filter(value => value.targetId === target && !value.supersededBy && value.state !== "read")) {
        if (!this.deps.active()) return;
        const before = JSON.stringify(entry);
        try {
          if (!entry.sessionFile) {
            const state = await this.deps.api("GET", `/api/state?sessionId=${encodeURIComponent(target)}`);
            if (!this.deps.active() || entry.supersededBy) continue;
            if (typeof state.sessionFile !== "string" || !state.sessionFile) { entry.reason = "Persistent recipient required; nothing submitted"; continue; }
            entry.sessionFile = state.sessionFile;
            this.deps.persist();
          }
          const receipt = await this.coordinator(entry).deliver({ sessionId: target, sessionFile: entry.sessionFile }, {
            deliveryId: entry.deliveryId, message: peerEnvelope(this.deps.owner(), entry),
          }, async () => {
            try {
              return await this.deps.api("POST", "/api/session/message", {
                sessionId: target, deliveryId: entry.deliveryId, kind: entry.kind, message: entry.text, wake: entry.kind !== "notice",
              });
            } catch (error) {
              if (error && typeof error === "object" && "notSubmitted" in error && error.notSubmitted === true) throw new SubmissionNotAttempted(String(error instanceof Error ? error.message : error));
              throw error;
            }
          }, () => this.deps.active() && !entry.supersededBy && this.entries.includes(entry));
          if (!this.deps.active() || entry.supersededBy) continue;
          if (receipt.state === "saved") {
            entry.state = receipt.read ? "read" : "delivered";
            delete entry.reason;
          } else entry.reason = receipt.reason;
        } catch (error) {
          if (!this.deps.active()) return;
          entry.reason = `Confirmation unavailable: ${String(error instanceof Error ? error.message : error).slice(0, 300)}. Do not resend an attempted message.`;
        } finally {
          if (this.deps.active() && this.entries.includes(entry) && before !== JSON.stringify(entry)) this.deps.persist();
        }
      }
    }));
    const failed = results.find(result => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }
}
