export type ContentPart =
  | { kind: "text" | "thinking"; text: string }
  | { kind: "tool"; id?: string; toolName: string; args: Record<string, unknown>; startedAt?: string | number; status?: "completed" };

/** Shared ordering vocabulary; callers own policy, budgets and serialization. */
export function readContentPart(part: unknown): ContentPart | undefined {
  if (!part || typeof part !== "object") return;
  const value = part as Record<string, unknown>;
  if (value.type === "text" && typeof value.text === "string") return { kind: "text", text: value.text };
  if (value.type === "thinking") {
    const text = typeof value.thinking === "string" ? value.thinking : typeof value.text === "string" ? value.text : typeof value.content === "string" ? value.content : "";
    return text.trim() ? { kind: "thinking", text: text.trim() } : undefined;
  }
  // Keep the call in the transcript, but don't duplicate its native question
  // as an active spinner or an empty result card on subsequent refreshes.
  if (value.type !== "toolCall" || value.presentation === "inline-question") return;
  return {
    kind: "tool", id: typeof value.id === "string" ? value.id : undefined,
    ...(value.status === "completed" ? { status: value.status } : {}),
    toolName: typeof value.toolName === "string" ? value.toolName : typeof value.name === "string" ? value.name : "tool",
    args: value.arguments && typeof value.arguments === "object" ? value.arguments as Record<string, unknown> : value.args && typeof value.args === "object" ? value.args as Record<string, unknown> : {},
    startedAt: typeof value.startedAt === "string" || typeof value.startedAt === "number" ? value.startedAt : undefined,
  };
}
