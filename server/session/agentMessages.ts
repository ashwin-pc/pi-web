import type { PiWebSession } from "../types.js";

export const AGENT_MESSAGE_TYPE = "agent-message";
export const AGENT_READ_ENTRY = "agent-message-read";
export const AGENT_MESSAGE_KINDS = ["task", "question", "answer", "handoff", "notice"] as const;
export type AgentMessageKind = typeof AGENT_MESSAGE_KINDS[number];
export type AgentMessageInput = { deliveryId: string; kind: AgentMessageKind; message: string; wake: boolean };

export function parseAgentMessageRequest(body: unknown): (AgentMessageInput & { sessionId: string }) | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some(key => !["sessionId", "deliveryId", "kind", "message", "wake"].includes(key)) ||
    typeof value.sessionId !== "string" || !value.sessionId.trim() || value.sessionId.length > 256 || value.sessionId.trim() !== value.sessionId ||
    typeof value.deliveryId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.deliveryId) ||
    typeof value.kind !== "string" || !(AGENT_MESSAGE_KINDS as readonly string[]).includes(value.kind) ||
    typeof value.message !== "string" || !value.message.trim() || value.message.length > 100_000 || typeof value.wake !== "boolean") return;
  return value as AgentMessageInput & { sessionId: string };
}

/** Fixed text-only envelope. Neither role, sender nor presentation comes from JSON. */
export function agentMessage(senderSessionId: string, input: AgentMessageInput) {
  return {
    customType: AGENT_MESSAGE_TYPE,
    content: [{ type: "text" as const, text: `[Agent ${senderSessionId} · ${input.kind} · ${input.deliveryId}]\n\n${input.message}` }],
    display: true,
    details: { deliveryId: input.deliveryId, senderSessionId, kind: input.kind },
  };
}

/** Public Agent transform/stream hooks only. Observe the final transformed custom
 * content by object identity, not text searching or raw transcript presence.
 * "Read" means included in SDK context handed to a provider adapter, not a
 * successful HTTP response or comprehension. Unknown conversions fail closed.
 */
export function observeAgentMessageReads(session: PiWebSession) {
  const agent = session.agent;
  const stream = agent.streamFunction;
  const transform = agent.transformContext;
  const append = session.sessionManager.appendCustomEntry;
  if (!stream || !append) return; // Lightweight/older runtimes cannot prove read.
  let candidates = new Map<unknown, string>();
  const read = new Set<string>();
  let branch: unknown[] = [];
  try { branch = session.sessionManager.getBranch?.() || []; } catch { /* Observation must not prevent opening a runtime. */ }
  const fingerprint = (message: { content: unknown; details?: unknown }) => {
    try { return JSON.stringify({ content: message.content, details: message.details }); }
    catch { return undefined; } // Context plugins may attach non-JSON metadata.
  };
  for (const raw of branch) {
    const entry = raw as { type?: string; customType?: string; data?: { deliveryIds?: unknown[] } };
    if (entry.type === "custom" && entry.customType === AGENT_READ_ENTRY) {
      for (const id of entry.data?.deliveryIds || []) if (typeof id === "string") read.add(id);
    }
  }
  agent.transformContext = async (messages, signal) => {
    const originals = new Map(messages.flatMap(message => {
      if (message.role !== "custom" || message.customType !== AGENT_MESSAGE_TYPE) return [];
      const id = (message.details as { deliveryId?: unknown } | undefined)?.deliveryId;
      const payload = fingerprint(message);
      return typeof id === "string" && payload !== undefined ? [[id, payload] as const] : [];
    }));
    const final = transform ? await transform(messages, signal) : messages;
    candidates = new Map();
    for (const message of final) {
      if (message.role !== "custom" || message.customType !== AGENT_MESSAGE_TYPE || !Array.isArray(message.content)) continue;
      const id = (message.details as { deliveryId?: unknown } | undefined)?.deliveryId;
      if (typeof id === "string" && !read.has(id) && originals.get(id) !== undefined && originals.get(id) === fingerprint(message)) candidates.set(message.content, id);
    }
    return final;
  };
  agent.streamFunction = async (...args) => {
    const ids = [...new Set(args[1].messages.flatMap(message => {
      const id = candidates.get(message.content);
      return id ? [id] : [];
    }))];
    const response = await stream(...args);
    // Opaque payload hooks may remove context after the SDK boundary. Without
    // an authoritative mapping back from provider JSON, leave read unknown.
    if (ids.length && !session.extensionRunner?.hasHandlers?.("before_provider_request")) {
      try {
        append.call(session.sessionManager, AGENT_READ_ENTRY, { deliveryIds: ids });
        ids.forEach(id => read.add(id));
      } catch {
        // Receipt observation must not fail a valid provider request. No saved
        // marker means status remains delivered/unknown, never a false read.
        console.warn("Could not persist agent-message read observation");
      }
    }
    return response;
  };
}
