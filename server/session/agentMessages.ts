export type AgentMessageInput = { deliveryId: string; label: string; message: string; wake: boolean };

export function parseAgentMessageRequest(body: unknown): (AgentMessageInput & { sessionId: string }) | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some(key => !["sessionId", "deliveryId", "label", "message", "wake"].includes(key)) ||
    typeof value.sessionId !== "string" || !value.sessionId.trim() || value.sessionId.length > 256 || value.sessionId.trim() !== value.sessionId ||
    typeof value.deliveryId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.deliveryId) ||
    typeof value.label !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(value.label) ||
    typeof value.message !== "string" || !value.message.trim() || value.message.length > 100_000 || typeof value.wake !== "boolean") return;
  return value as AgentMessageInput & { sessionId: string };
}

/** Generic, attributed text. Labels are opaque to core; the caller owns policy.
 * Neither role, sender nor presentation comes from request JSON.
 */
export function agentMessage(senderSessionId: string, input: AgentMessageInput) {
  return {
    customType: "agent-message",
    content: [{ type: "text" as const, text: `[Agent ${senderSessionId} · ${input.label} · ${input.deliveryId}]\n\n${input.message}` }],
    display: true,
    details: { deliveryId: input.deliveryId, senderSessionId, label: input.label },
  };
}
