import type { MessageDto } from "../session/dto.js";
import { readContentPart, type ContentPart } from "./contentParts.js";
type ToolCallSummary = Extract<ContentPart, { kind: "tool" }>;
import { assistantErrorBody, isRetryableAssistantError, messageText, messageTextWithOrigin, normalizeAssistantError, textFromRawContent } from "./transcriptContent.js";
import { customMessageReportData, type CustomMessageReportData } from "./customMessageReports.js";
import { toolErrorPresentation } from "./errorPresentation.js";
import { sessionRefsFromDetails, type SessionRef } from "./sessionRefs.js";

const record = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};
export const rawContent = (message: unknown) => record(record(message).raw).content ?? record(message).content;
export const rawAssistantError = (message: unknown) => String(record(record(message).raw).errorMessage || record(message).errorMessage || "").trim();
export const assistantStopReason = (message: unknown) => String(record(record(message).raw).stopReason || record(message).stopReason || "").trim();
const isAssistantMessage = (message: unknown) => String(record(record(message).raw).role || record(message).role || "") === "assistant";
export function distinctAssistantErrorBody(raw: unknown, fallback = "") { const body = assistantErrorBody(raw, fallback).trim(); return body && body !== fallback.trim() ? body : ""; }
export function retryableAssistantErrorInfo(message: unknown) {
  if (!isAssistantMessage(message) || record(message).stopped) return;
  const raw = rawAssistantError(message); if (!raw || !isRetryableAssistantError(raw)) return;
  const text = normalizeAssistantError(raw) || messageText(message) || "Assistant error";
  return { text, body: distinctAssistantErrorBody(raw, text), raw };
}
export function retryableAssistantErrorGroup(messages: readonly unknown[], startIndex: number) {
  const group: Array<{ message: unknown; text: string; body: string; raw: string }> = [];
  for (let index = startIndex; index < messages.length; index++) {
    const info = retryableAssistantErrorInfo(messages[index]); if (!info) break;
    group.push({ message: messages[index], ...info });
  }
  return group;
}
export function visibleTranscriptMessage(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const source = record(value); const raw = record(source.raw);
  return (source.role ?? raw.role) !== "custom" || source.display !== false && raw.display !== false;
}
export function retryGroupErrorPresentation(text: string, count: number, uncertain = false, technicalDetails = "") {
  return { title: "assistant error", subtitle: uncertain ? `${text} · earlier retry attempts unavailable` : `${text} · retried ${count} attempts`, technicalDetails };
}
export function retryGroupPresentation(messages: readonly unknown[], startIndex: number, sourceComplete = true) {
  const group = retryableAssistantErrorGroup(messages, startIndex);
  if (group.length < 2) return undefined;
  const last = group.at(-1)!;
  const uncertain = startIndex === 0 && !sourceComplete;
  return { count: group.length, trailing: startIndex + group.length === messages.length, uncertain, lastError: last, presentation: retryGroupErrorPresentation(last.text, group.length, uncertain, retryErrorGroupBody(group)) };
}
export function retryErrorGroupBody(group: Array<{ text: string; body: string }>) {
  const texts = Array.from(new Set(group.map(item => item.text).filter(Boolean)));
  const bodies = Array.from(new Set(group.map(item => item.body).filter(body => body && !texts.includes(body))));
  return bodies.length ? bodies.join("\n\n") : texts.length > 1 ? `Earlier transient errors: ${texts.slice(0, -1).join(", ")}` : "";
}
export type TranscriptIncomplete = { reason: "toolResult" | "aborted"; text: string; body: string };
export type TranscriptRuntimeState = { terminalFailure?: { text: string; body: string; raw: string; attempts?: number }; incomplete?: TranscriptIncomplete; uncertain?: "retry" | "toolResult" };
export type TranscriptRuntimeContext = { streaming: boolean; retrying: boolean; settled: boolean; aborted?: boolean; sourceComplete?: boolean; /** Native execution phases, not Pi transcript shape, own completion. */ inferIncomplete?: boolean };
/** The terminal recovery presentation owns only its same final visible, ungrouped error row.
 * Keep original indices: hidden bookkeeping never turns that row into historical content.
 * Callers must supply an actual recovery consumer; standalone/nonterminal rows stay visible.
 */
export function terminalFailureOwnsFinalAssistantError(messages: readonly MessageDto[], index: number, runtimeState: TranscriptRuntimeState): boolean {
  const last = messages[index];
  if (last?.role !== "assistant" || !last.isError || !runtimeState.terminalFailure
    || runtimeState.terminalFailure.attempts !== undefined || runtimeState.incomplete) return false;
  for (let later = index + 1; later < messages.length; later++) {
    if (visibleTranscriptMessage(messages[later])) return false;
  }
  return true;
}
/** Evaluate against the complete loaded source window, never a transport-clipped tail. */
export function transcriptRuntimeState(messages: readonly unknown[], context: TranscriptRuntimeContext | boolean = false): TranscriptRuntimeState {
  messages = messages.filter(visibleTranscriptMessage);
  const runtime: TranscriptRuntimeContext = typeof context === "boolean" ? { streaming: context, retrying: false, settled: !context } : context;
  if (runtime.streaming || runtime.retrying || !runtime.settled || !messages.length) return {};
  const last = record(messages.at(-1));
  if (last.role === "toolResult" && runtime.inferIncomplete !== false) {
    const id = String(last.toolCallId || record(last.raw).toolCallId || "");
    let complete = false; let paired = false;
    if (id) for (let index = messages.length - 2; index >= 0; index--) {
      const source = messages[index]; if (!isAssistantMessage(source)) continue;
      const content = rawContent(source); if (!Array.isArray(content)) continue;
      const position = content.findIndex(part => { const value = readContentPart(part); return value?.kind === "tool" && value.id === id; });
      if (position < 0) continue;
      paired = true;
      complete = content.slice(position + 1).some(part => { const value = readContentPart(part); return value?.kind === "text" && value.text.trim(); }); break;
    }
    if (!paired && runtime.sourceComplete === false) return { uncertain: "toolResult" };
    if (!complete) return { incomplete: { reason: "toolResult", text: "Response incomplete", body: `The turn ended after the ${String(last.toolName || record(last.raw).toolName || "tool")} tool returned, before the assistant wrote a final response.` } };
  }
  if (last.role === "assistant" && last.stopped) return {};
  if (runtime.aborted || isAssistantMessage(last) && assistantStopReason(last) === "aborted") return { incomplete: { reason: "aborted", text: "Response incomplete", body: "The assistant response was interrupted before the turn completed." } };
  let start = messages.length;
  while (start > 0 && retryableAssistantErrorInfo(messages[start - 1])) start--;
  const group = messages.slice(start).map(retryableAssistantErrorInfo).filter(Boolean) as Array<{ text: string; body: string; raw: string }>;
  if (group.length >= 2 && start === 0 && runtime.sourceComplete === false) return { uncertain: "retry" };
  if (group.length >= 2) { const error = group.at(-1)!; return { terminalFailure: { text: error.text, body: retryErrorGroupBody(group) || error.body, raw: error.raw, attempts: group.length } }; }
  // A lone projected terminal error carries no evidence of omitted attempts.
  const raw = last.raw?.errorMessage !== undefined ? last.raw.errorMessage : last.errorMessage;
  if (last.role === "assistant" && isAssistantMessage(last) && assistantStopReason(last) === "error" && (raw === undefined || typeof raw === "string")) {
    const reason = raw?.trim() || "";
    const text = normalizeAssistantError(reason) || "Assistant error";
    return { terminalFailure: { text, body: distinctAssistantErrorBody(reason, text), raw: reason } };
  }
  return {};
}

export type AssistantPart = { kind: "text"; key: string; text: string; errorFallback?: unknown; publicText?: string } | { kind: "thinking"; text: string; sourceIndex?: number } | { kind: "tool"; call: ToolCallSummary; sourceIndex?: number };
/** Trusted ordered plan retains tool args internally; no lossy preview data feeds the main UI. */
export function assistantParts(message: MessageDto): AssistantPart[] {
  if (message.role !== "assistant" || (message.isError && !message.stopped)) return [];
  const content = rawContent(message); const selected = messageTextWithOrigin(message); const text = selected.text;
  const derivedText = (key: string, value: string): AssistantPart => ({ kind: "text", key, text: value, ...(selected.origin === "error" ? { errorFallback: selected.errorReason } : {}), ...(selected.publicText !== undefined ? { publicText: key === "suffix" ? selected.publicText.slice(text.length - value.length).trim() : selected.publicText } : {}) });
  if (!Array.isArray(content)) return text ? [derivedText("fallback", text)] : [];
  const parts: AssistantPart[] = [];
  content.forEach((raw, index) => {
    const part = readContentPart(raw); if (!part) return;
    if (part.kind === "thinking" && part.text) parts.push({ kind: "thinking", text: part.text, sourceIndex: index });
    else if (part.kind === "text" && part.text) parts.push({ kind: "text", key: `part:${index}`, text: part.text });
    else if (part.kind === "tool") parts.push({ kind: "tool", call: part, sourceIndex: index });
  });
  const joined = content.map(part => { const value = readContentPart(part); return value?.kind === "text" ? value.text : ""; }).filter(Boolean).join("\n");
  if (!parts.length && text) parts.push(derivedText("fallback", text));
  else if (text && joined && text !== joined && text.startsWith(joined)) { const suffix = text.slice(joined.length).trim(); if (suffix) parts.push(derivedText("suffix", suffix)); }
  return parts;
}
type MessagePresentationNode =
  | { kind: "hidden" }
  | { kind: "assistant"; parts: AssistantPart[] }
  | { kind: "runtime-error"; title: string; subtitle: string; technicalDetails: string; rawReason?: unknown }
  | { kind: "custom"; report?: CustomMessageReportData }
  | { kind: "tool"; name: string; error: boolean; refs: SessionRef[]; errorPresentation?: ReturnType<typeof toolErrorPresentation> }
  | { kind: "prose"; role: "user" | "system"; text: string; extraClass: string };
export type MessagePresentation = MessagePresentationNode & { /** Trusted fallback provenance; never a public DTO field. */ errorFallback?: unknown; publicText?: string };
/** Classification over canonical DTOs; raw access is trusted and remains local. */
function classifyMessagePresentation(message: MessageDto): MessagePresentationNode {
  const source = record(message); const raw = record(source.raw);
  if (message.role === "custom") {
    if (source.display === false || raw.display === false) return { kind: "hidden" };
    // Reports consume explicit text/refs, never the generic provider-error fallback.
    const report = customMessageReportData({ ...source, text: typeof source.text === "string" ? source.text : textFromRawContent(rawContent(message)) });
    return report ? { kind: "custom", report } : { kind: "hidden" };
  }
  const text = messageText(message);
  switch (message.role) {
    case "assistant": return message.isError && !message.stopped ? { kind: "runtime-error", title: "assistant error", subtitle: text, technicalDetails: distinctAssistantErrorBody(rawAssistantError(message) || text, text), rawReason: raw.errorMessage ?? source.errorMessage ?? text } : { kind: "assistant", parts: assistantParts(message) };
    case "toolResult": return { kind: "tool", name: message.toolName || raw.toolName || "tool", error: message.isError, refs: sessionRefsFromDetails(source.details ?? raw.details), ...(message.isError ? { errorPresentation: toolErrorPresentation(message) } : {}) };
    case "bashExecution": return { kind: "tool", name: "bash", error: Boolean(message.cancelled || typeof message.exitCode === "number" && message.exitCode !== 0), refs: [] };
    case "user": return { kind: "prose", role: "user", text, extraClass: message.isError ? "error" : "" };
    case "compactionSummary": return { kind: "prose", role: "system", text, extraClass: "compaction" };
    case "branchSummary": return { kind: "prose", role: "system", text, extraClass: "" };
    default: return { kind: "prose", role: "system", text, extraClass: source.isError ? "error" : "" };
  }
}
/** Preserve fallback provenance once, independent of role, before public serialization. */
export function messagePresentation(message: MessageDto): MessagePresentation {
  const plan = classifyMessagePresentation(message);
  if (plan.kind === "hidden" || plan.kind === "custom" || plan.kind === "assistant") return plan;
  const selected = messageTextWithOrigin(message);
  return { ...plan, ...(selected.origin === "error" ? { errorFallback: selected.errorReason } : {}), ...(selected.publicText !== undefined ? { publicText: selected.publicText } : {}) };
}

/** Boundary adapter for committed runtime messages; canonical DTOs pass through unchanged. */
export function presentationMessage(value: unknown): MessageDto {
  const source = record(value); const original = record(source.raw); const role = String(source.role ?? original.role ?? "unknown");
  const known = ["assistant", "user", "system", "custom", "toolResult", "bashExecution", "compactionSummary", "branchSummary", "unknown"].includes(role);
  const message: Record<string, any> = { ...source, role: known ? role : "unknown", ...(known ? {} : { originalRole: role }), raw: source.raw ?? source };
  // Runtime messages may supply content directly; canonical native DTOs also
  // retain ordered content without claiming Pi raw-message provenance.
  if (role !== "assistant" && !Object.hasOwn(source, "raw") && (source.content !== undefined || source.text === undefined)) {
    message.text = role === "branchSummary" || role === "compactionSummary"
      ? messageText(source) : textFromRawContent(source.content);
  }
  if (role === "bashExecution") {
    message.exitCode = source.exitCode ?? original.exitCode;
    message.cancelled = source.cancelled ?? original.cancelled ?? false;
    message.output = source.output ?? original.output;
  }
  if (role === "toolResult" && typeof source.isError !== "boolean") message.isError = Boolean(original.isError);
  if (role === "assistant") {
    const stop = assistantStopReason(source);
    message.isError = typeof source.isError === "boolean" ? source.isError : Boolean(rawAssistantError(source)) || Boolean(stop && stop !== "stop" && stop !== "toolUse" && stop !== "pending");
  } else if (["user", "system", "compactionSummary", "branchSummary"].includes(role) && typeof source.isError !== "boolean") {
    message.isError = Boolean(source.errorMessage || original.errorMessage || source.stopReason === "error" || original.stopReason === "error");
  }
  return message as MessageDto;
}
