import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import { jsonRoundTrip, type JsonValue } from "./dto.js";

type WithoutCumulativePartial<T> = T extends unknown ? Omit<T, "partial"> : never;
export type AssistantDeltaDto = WithoutCumulativePartial<AssistantMessageEvent>;
export type RetrySourceDto = "agent" | "summarization" | "branchSummary" | "compaction";

export type AgentEventDto =
  | { type: "agent_start"; startedAt?: string; lastActivityAt?: string }
  | { type: "agent_end"; willRetry: boolean; aborted: boolean }
  | { type: "agent_settled" }
  | { type: "turn_start" }
  | { type: "turn_end"; message: MessageRefDto; toolResults: MessageRefDto[] }
  | { type: "message_start"; message: MessageRefDto }
  | { type: "message_update"; assistantMessageEvent: AssistantDeltaDto }
  | { type: "message_end"; message: JsonValue; timestamp?: string; lastActivityAt?: string; presentation?: import("./promptPresentation.js").PromptPresentation }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: JsonValue; startedAt?: string }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; args: JsonValue; partialResult: JsonValue; startedAt?: string }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result: JsonValue; isError: boolean; startedAt?: string }
  | { type: "queue_update"; steering: string[]; followUp: string[] }
  | { type: "auto_retry_start"; source: RetrySourceDto; attempt?: number; maxAttempts?: number; delayMs?: number; errorMessage?: string; reason?: "manual" | "threshold" | "overflow" }
  | { type: "auto_retry_end"; source: RetrySourceDto; success: boolean; attempt?: number; finalError?: string }
  | { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
  | { type: "compaction_end"; reason: "manual" | "threshold" | "overflow"; result?: JsonValue; aborted: boolean; willRetry: boolean; errorMessage?: string }
  | { type: "session_info_changed"; name?: string }
  | { type: "thinking_level_changed"; level: string }
  | { type: "bash_execution_update"; id?: string; delta: string };

export type HarnessEventDto = AgentEventDto | { type: "harness_event"; harness: string; payload: JsonValue };
export type MessageRefDto = { role: string; timestamp?: string };
export type PiEventMapResult =
  | { kind: "event"; event: AgentEventDto }
  | { kind: "entry"; entryId: string; parentId?: string; entryKind: string }
  /** A call one tool made to another, for example from a codemode script. It has no transcript
   * entry of its own, so a live card for it would vanish on reload; its parent's card stands for it. */
  | { kind: "nested" };

function value(input: unknown): JsonValue {
  return jsonRoundTrip(input) as JsonValue;
}

/** Tool results carry `structuredContent` for programmatic callers: for bash,
 * up to 1 MiB of output beside the bounded `content` the browser renders. It is
 * not saved with the transcript either, so leave it off the wire. */
function toolResult(input: unknown): JsonValue {
  if (!input || typeof input !== "object" || !("structuredContent" in input)) return value(input);
  const { structuredContent: _unsent, ...rendered } = input as Record<string, unknown>;
  return value(rendered);
}

function messageRef(input: unknown): MessageRefDto {
  const message = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return {
    role: String(message.role || "unknown"),
    ...(typeof message.timestamp === "number" || typeof message.timestamp === "string" ? { timestamp: String(message.timestamp) } : {}),
  };
}

function stripCumulativePartial(event: AssistantMessageEvent): AssistantDeltaDto {
  if (!("partial" in event)) return event;
  const { partial: _partial, ...delta } = event;
  return delta as AssistantDeltaDto;
}

function agentRunAborted(messages: readonly unknown[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: unknown; stopReason?: unknown } | undefined;
    if (message?.role === "assistant") return message.stopReason === "aborted";
  }
  return false;
}

function assertNever(event: never): never {
  throw new Error(`Unmapped pi event: ${String((event as { type?: unknown }).type)}`);
}

/** The single exhaustive boundary between pi's event API and pi-web's wire contract. */
export function mapPiEvent(event: AgentSessionEvent): PiEventMapResult {
  switch (event.type) {
    case "agent_start": {
      const timed = event as typeof event & { startedAt?: string; lastActivityAt?: string };
      return { kind: "event", event: {
        type: "agent_start",
        ...(timed.startedAt ? { startedAt: timed.startedAt } : {}),
        ...(timed.lastActivityAt ? { lastActivityAt: timed.lastActivityAt } : {}),
      } };
    }
    case "agent_end": return { kind: "event", event: { type: "agent_end", willRetry: event.willRetry, aborted: agentRunAborted(event.messages || []) } };
    case "agent_settled": return { kind: "event", event: { type: "agent_settled" } };
    case "turn_start": return { kind: "event", event: { type: "turn_start" } };
    case "turn_end": return { kind: "event", event: { type: "turn_end", message: messageRef(event.message), toolResults: event.toolResults.map(messageRef) } };
    case "message_start": return { kind: "event", event: { type: "message_start", message: messageRef(event.message) } };
    case "message_update": return { kind: "event", event: { type: "message_update", assistantMessageEvent: stripCumulativePartial(event.assistantMessageEvent) } };
    case "message_end": {
      const timed = event as typeof event & { timestamp?: string; lastActivityAt?: string };
      let message = value(event.message);
      // presentation belongs to the host event envelope, never SDK user input.
      if (message && typeof message === "object" && !Array.isArray(message) && message.role === "user") {
        const { presentation: _untrusted, ...original } = message;
        message = original;
      }
      return { kind: "event", event: {
        type: "message_end",
        message,
        ...(timed.timestamp ? { timestamp: timed.timestamp } : {}),
        ...(timed.lastActivityAt ? { lastActivityAt: timed.lastActivityAt } : {}),
      } };
    }
    case "tool_execution_start": {
      if (event.parentToolCallId) return { kind: "nested" };
      const timed = event as typeof event & { startedAt?: string };
      return { kind: "event", event: { type: "tool_execution_start", toolCallId: event.toolCallId, toolName: event.toolName, args: value(event.args), ...(timed.startedAt ? { startedAt: timed.startedAt } : {}) } };
    }
    case "tool_execution_update": {
      if (event.parentToolCallId) return { kind: "nested" };
      const timed = event as typeof event & { startedAt?: string };
      return { kind: "event", event: { type: "tool_execution_update", toolCallId: event.toolCallId, toolName: event.toolName, args: value(event.args), partialResult: toolResult(event.partialResult), ...(timed.startedAt ? { startedAt: timed.startedAt } : {}) } };
    }
    case "tool_execution_end": {
      if (event.parentToolCallId) return { kind: "nested" };
      const timed = event as typeof event & { startedAt?: string };
      return { kind: "event", event: { type: "tool_execution_end", toolCallId: event.toolCallId, toolName: event.toolName, result: toolResult(event.result), isError: event.isError, ...(timed.startedAt ? { startedAt: timed.startedAt } : {}) } };
    }
    case "queue_update": return { kind: "event", event: { type: "queue_update", steering: [...event.steering], followUp: [...event.followUp] } };
    case "auto_retry_start": return { kind: "event", event: { ...event, source: "agent" } };
    case "auto_retry_end": return { kind: "event", event: { ...event, source: "agent" } };
    case "summarization_retry_scheduled": return { kind: "event", event: { type: "auto_retry_start", source: "summarization", attempt: event.attempt, maxAttempts: event.maxAttempts, delayMs: event.delayMs, errorMessage: event.errorMessage } };
    case "summarization_retry_attempt_start": return { kind: "event", event: { type: "auto_retry_start", source: event.source, ...(event.source === "compaction" ? { reason: event.reason } : {}) } };
    case "summarization_retry_finished": return { kind: "event", event: { type: "auto_retry_end", source: "summarization", success: true } };
    case "compaction_start": return { kind: "event", event: { ...event } };
    case "compaction_end": return { kind: "event", event: {
      type: "compaction_end",
      reason: event.reason,
      aborted: event.aborted,
      willRetry: event.willRetry,
      ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
      ...(event.result === undefined ? {} : { result: value(event.result) }),
    } };
    case "session_info_changed": return { kind: "event", event: { ...event } };
    case "thinking_level_changed": return { kind: "event", event: { ...event } };
    case "bash_execution_update": return { kind: "event", event: { ...event } };
    case "entry_appended": {
      const entry = event.entry as unknown as Record<string, unknown>;
      return {
        kind: "entry",
        entryId: String(entry.id || ""),
        ...(typeof entry.parentId === "string" ? { parentId: entry.parentId } : {}),
        entryKind: String(entry.type || "entry"),
      };
    }
    default: return assertNever(event);
  }
}
