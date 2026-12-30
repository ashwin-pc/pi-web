import { object } from "./transport.js";

export interface CodexAdmission {
  clientMessageId: string;
  nativeExecutionId: string;
  firstMessage?: string;
}

/** Positive evidence only, from one complete authoritative thread/read response. */
export function findReadAdmission(
  response: unknown,
  threadId: string,
  clientMessageId: string,
): CodexAdmission | undefined {
  if (!clientMessageId) return;
  const envelope = object(response);
  const thread = object(envelope?.thread);
  if (
    thread?.id !== threadId ||
    !Array.isArray(thread.turns) ||
    envelope?.turnsBackwardsCursor != null ||
    envelope?.itemsBackwardsCursor != null
  )
    return;
  let firstPrompt = true;
  let match: CodexAdmission | undefined;
  let matches = 0;
  const turnIds = new Set<string>();
  const itemIds = new Set<string>();
  for (const value of thread.turns) {
    const turn = object(value);
    if (
      !turn ||
      typeof turn.id !== "string" ||
      !turn.id ||
      turnIds.has(turn.id) ||
      !Array.isArray(turn.items) ||
      (turn.itemsView != null && turn.itemsView !== "full")
    )
      return;
    turnIds.add(turn.id);
    for (const value of turn.items) {
      const item = object(value);
      if (
        !item ||
        typeof item.id !== "string" ||
        !item.id ||
        typeof item.type !== "string"
      )
        return;
      const key = JSON.stringify([turn.id, item.id]);
      if (itemIds.has(key)) return;
      itemIds.add(key);
      if (item.type !== "userMessage") continue;
      if (item.clientId === clientMessageId) {
        matches++;
        const content = Array.isArray(item.content)
          ? item.content.map(object)
          : [];
        const text =
          content.length &&
          content.every(
            (part) => part?.type === "text" && typeof part.text === "string",
          )
            ? content.map((part) => part!.text).join("\n")
            : undefined;
        match = {
          clientMessageId,
          nativeExecutionId: turn.id,
          ...(firstPrompt && text ? { firstMessage: text } : {}),
        };
      }
      firstPrompt = false;
    }
  }
  return matches === 1 ? match : undefined;
}
