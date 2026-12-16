import { assertNativeEntryBase } from "./scriptedProviderNativeSource.js";

// Finite transport/tool policy only. The SDK constructs and persists all messages.
export const terminatePlan = Object.freeze({
  input: "incomplete tool result",
  final: "Completed after manual continue.",
});
export type TerminateIdentity = { provider: string; model: string; api: string; name: string };
export type TerminatePhase = "input" | "tail" | "complete";
const refuse = (): never => {
  throw new Error("Terminate fixture source/phase refused");
};
function row(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return refuse();
  return value as Record<string, unknown>;
}
function exactText(value: unknown, expected: string): boolean {
  return (
    value === expected ||
    (Array.isArray(value) &&
      value.length === 1 &&
      row(value[0]).type === "text" &&
      row(value[0]).text === expected)
  );
}
export function terminateEchoResult() {
  return {
    content: [{ type: "text" as const, text: "Echo: synthetic" }],
    details: undefined,
    terminate: true as const,
  };
}
export function assertTerminateMessages(
  values: readonly unknown[],
  sessionId: string,
  phase: TerminatePhase,
  identity: TerminateIdentity,
): void {
  if (values.length > 128) refuse();
  const messages = values.map(row).filter((item) => item.role !== "system");
  const expected =
    phase === "input"
      ? "user"
      : phase === "tail"
        ? "user,assistant,toolResult"
        : "user,assistant,toolResult,assistant";
  if (
    messages.map((item) => item.role).join(",") !== expected ||
    !exactText(messages[0]?.content, terminatePlan.input)
  )
    refuse();
  for (const message of messages) {
    if (
      typeof message.timestamp !== "number" ||
      !Number.isFinite(message.timestamp) ||
      message.timestamp <= 0
    )
      refuse();
    if (
      message.role === "assistant" &&
      (message.provider !== identity.provider ||
        message.model !== identity.model ||
        message.api !== identity.api)
    )
      refuse();
  }
  if (phase === "input") return;
  const first = messages[1]!;
  const result = messages[2]!;
  if (first.stopReason !== "toolUse" || !Array.isArray(first.content) || first.content.length !== 1)
    refuse();
  const call = row((first.content as unknown[])[0]);
  const args = row(call.arguments);
  if (
    call.type !== "toolCall" ||
    call.id !== `fixture-${sessionId}` ||
    call.name !== "fixture_echo" ||
    Object.keys(args).length !== 1 ||
    args.value !== "synthetic" ||
    result.toolCallId !== call.id ||
    result.toolName !== call.name ||
    result.isError !== false ||
    !exactText(result.content, "Echo: synthetic")
  )
    refuse();
  if (
    phase === "complete" &&
    (messages[3]!.stopReason !== "stop" || !exactText(messages[3]!.content, terminatePlan.final))
  )
    refuse();
}
export function assertTerminateEntries(
  values: readonly unknown[],
  sessionId: string,
  phase: "tail" | "complete",
  identity: TerminateIdentity,
): void {
  if (values.length > 128) refuse();
  const ids = new Set<string>();
  const messages: unknown[] = [];
  let parent: string | null = null;
  let named = false;
  for (const value of values) {
    assertNativeEntryBase(value);
    if (ids.has(value.id) || value.parentId !== parent) refuse();
    ids.add(value.id);
    parent = value.id;
    if (value.type === "message") messages.push(value.message);
    else if (value.type === "model_change") {
      if (value.provider !== identity.provider || value.modelId !== identity.model) refuse();
    } else if (value.type === "thinking_level_change") {
      if (value.thinkingLevel !== "off") refuse();
    } else if (value.type === "session_info") {
      if (value.name !== identity.name) refuse();
      named = true;
    } else refuse();
  }
  if (!named) refuse();
  assertTerminateMessages(messages, sessionId, phase, identity);
}
