import { planMinimalActivity } from "./minimalActivity.js";
import { readContentPart } from "./contentParts.js";
import {
  assistantParts, messagePresentation, presentationMessage, retryGroupPresentation,
  retryGroupErrorPresentation, retryableAssistantErrorInfo, visibleTranscriptMessage,
  transcriptRuntimeState, type TranscriptRuntimeContext,
} from "./transcriptPresentation.js";
import {
  publicPresentation, publicRuntimePresentation, publicToolMetadata, publicMetadataText,
  publicMetadataId, publicToolId, redactEmbeddedMedia, type PublicPresentation, type RuntimePresentation,
} from "./publicPresentation.js";
import type { SessionRef } from "./sessionRefs.js";
import { incompleteResponsePresentation, terminalFailurePresentation, retryFailureInfo, retryPresentation } from "./runtimePresentation.js";
import { publicFailureInfo, publicFailureReason } from "./publicFailure.js";
import { toolOutputText } from "./errorPresentation.js";

export const PREVIEW_TEXT_LIMIT = 1024;
export const PREVIEW_MESSAGE_LIMIT = 4;
export const PREVIEW_PART_LIMIT = 16;
export const PREVIEW_MESSAGE_PART_LIMIT = 8;
export const PREVIEW_PAYLOAD_BYTES = 32 * 1024;
export const PREVIEW_BATCH_LIMIT = 32;
const METADATA_LIMIT = 96;
export type PreviewPart = (
  | { type: "text" | "thinking"; text: string; truncated: boolean; index: number; redactingMedia?: boolean }
  | { type: "tool"; name: string; id?: string; status: "unknown" | "running" | "success" | "error"; text: string; truncated: boolean; index: number }
) & {
  title?: string; subtitle?: string; refs?: SessionRef[]; streaming?: boolean;
  minimalActive?: boolean; minimalBoundaryAfter?: boolean; boundary?: boolean; pending?: boolean;
};
export type PreviewMessage = { retryFailure?: boolean; role: string; id?: string; text: string; truncated: boolean; parts?: PreviewPart[]; toolName?: string; presentation?: PublicPresentation };
export type ResponsePreview = (
  { status: "ready"; text: string; truncated: boolean; messages?: PreviewMessage[] }
  | { status: "empty" | "unavailable" | "loading" | "error" }
) & {
  completedKeys?: string[]; retryOverlay?: boolean; suppressDeltas?: boolean;
  active?: boolean; streaming?: boolean; incomplete?: boolean; uncertain?: boolean;
  runtimeStatus?: RuntimePresentation;
};
const metadataId = (value: unknown) => publicMetadataId(value, METADATA_LIMIT);
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const redactMedia = redactEmbeddedMedia;
const visibleText = (value: string) => redactMedia(value).text;
const tail = (value: string) => { const text = visibleText(value); return { text: text.slice(-PREVIEW_TEXT_LIMIT), truncated: text.length > PREVIEW_TEXT_LIMIT }; };
function prosePart(type: "text" | "thinking", value: string, index: number): PreviewPart {
  const redacted = redactMedia(value);
  return { type, text: redacted.text.slice(-PREVIEW_TEXT_LIMIT), truncated: redacted.text.length > PREVIEW_TEXT_LIMIT, index, ...(redacted.open ? { redactingMedia: true } : {}) };
}
const userText = (value: string) => { const marker = value.search(/\n\n~~~json pi-web-attachments-v[12]\n/); return marker < 0 ? value : `${value.slice(0, marker)}\n[Attachments omitted]`; };

/** Per-message budget is shared by all parts, not multiplied by their count. */
function boundMessage(message: PreviewMessage): PreviewMessage {
  const source = message.parts || [{ type: "text" as const, text: message.text, truncated: message.truncated, index: 0 }];
  const input = source.length > 1 ? source.filter((part) => part.type === "tool" || part.boundary || part.streaming || part.text.trim()) : source;
  let remaining = PREVIEW_TEXT_LIMIT;
  const parts: PreviewPart[] = [];
  for (let i = input.length - 1; i >= 0 && parts.length < PREVIEW_MESSAGE_PART_LIMIT; i--) {
    const part = input[i];
    if (remaining <= 0 && parts.length) break;
    const text = remaining > 0 ? part.text.slice(-remaining) : "";
    parts.unshift({ ...part, text, truncated: part.truncated || text.length < part.text.length });
    remaining -= text.length;
  }
  const text = parts.map((part) => part.type === "tool" ? (part.text || `${part.name} · ${part.status}`) : part.text).join("\n").slice(-PREVIEW_TEXT_LIMIT);
  return { ...message, parts, text, truncated: message.truncated || parts.length < input.length || parts.some((part) => part.truncated) };
}

type CanonicalMessage = ReturnType<typeof presentationMessage>;
type MessagePlan = ReturnType<typeof messagePresentation>;

function assistantText(part: Extract<ReturnType<typeof assistantParts>[number], { kind: "text" }>) {
  if (part.publicText !== undefined) return part.publicText;
  return part.errorFallback !== undefined ? publicFailureReason(part.errorFallback, part.text) : part.text;
}

function projectAssistant(plan: Extract<MessagePlan, { kind: "assistant" }>): PreviewPart[] {
  return plan.parts.map((part, index): PreviewPart => {
    if (part.kind === "tool") return {
      type: "tool", name: publicMetadataText(part.call.toolName, 64),
      id: publicToolId(part.call.id), status: "unknown", text: "", truncated: false,
      index: part.sourceIndex ?? index,
    };
    if (part.kind === "thinking") return prosePart("thinking", part.text, part.sourceIndex ?? index);
    const sourceIndex = part.key.startsWith("part:") ? Number(part.key.slice(5)) : index;
    return prosePart("text", assistantText(part), sourceIndex);
  }).slice(-64);
}

function presentationContent(message: CanonicalMessage, plan: MessagePlan, presentation?: PublicPresentation): unknown {
  if (presentation?.kind === "prose" && presentation.text !== undefined) return presentation.text;
  if (plan.kind === "prose") return plan.text;
  if (presentation?.kind === "custom") {
    const report = presentation.report;
    return report.text || report.preview || report.refs.map(ref => ref.name || ref.sessionId).join(", ");
  }
  if (plan.kind === "runtime-error") {
    return presentation?.kind === "runtime-error" ? presentation.subtitle : "Assistant error (details omitted)";
  }
  return record(message).content ?? record(message.raw).content ?? message.text;
}

function projectProseOrCustom(content: unknown, role: string): PreviewPart[] {
  if (typeof content === "string") {
    const text = role === "user" ? userText(content) : content;
    return text.trim() ? [prosePart("text", text, 0)] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts: PreviewPart[] = [];
  for (let index = Math.max(0, content.length - 64); index < content.length; index++) {
    const part = readContentPart(content[index]);
    if (part?.kind !== "text" || !part.text.trim()) continue;
    parts.push(prosePart("text", role === "user" ? userText(part.text) : part.text, index));
  }
  return parts;
}

function projectToolResult(message: CanonicalMessage, plan: MessagePlan, content: unknown): PreviewPart[] {
  const prose = projectProseOrCustom(content, message.role);
  const boundedOutput = prose.map(part => part.text).join("\n");
  const fullOutput = toolOutputText(message);
  const diagnostic = plan.kind === "tool" && (plan.error || plan.errorFallback !== undefined);
  const output = diagnostic && fullOutput
    ? publicFailureReason(fullOutput, fullOutput, "Tool failed (details omitted)")
    : boundedOutput || fullOutput;
  return [{
    type: "tool", name: message.role === "bashExecution" ? "bash" : publicMetadataText(String(record(message).toolName || "tool"), 64),
    id: publicToolId(record(message).toolCallId ?? record(message.raw).toolCallId),
    status: plan.kind === "tool" && plan.error ? "error" : "success",
    ...(plan.kind === "tool" ? publicToolMetadata(plan, visibleText) : {}),
    ...tail(output), truncated: prose.some(part => part.truncated) || output.length > PREVIEW_TEXT_LIMIT, index: 0,
  }];
}

function emptyContentPart(content: unknown): PreviewPart | undefined {
  if (typeof content !== "string" && !Array.isArray(content)) return;
  const attachment = Array.isArray(content) && content.some(part => ["image", "file"].includes(String(record(part).type)));
  return { type: "text", text: attachment ? "[Attachment]" : "[No visible text in this message]", truncated: false, index: 0 };
}

/** Whitelisted visible text only. Each role builds its parts once. */
function projectMessage(raw: unknown): PreviewMessage | undefined {
  if (!visibleTranscriptMessage(raw)) return;
  const source = record(raw);
  const hasRole = typeof source.role === "string" || typeof record(source.raw).role === "string";
  if (!hasRole && !("content" in source) && !("text" in source)) return;
  const message = presentationMessage(raw);
  const plan = messagePresentation(message);
  if (plan.kind === "hidden") return;
  const presentation = publicPresentation(plan, visibleText);
  const content = presentationContent(message, plan, presentation);
  const parts = plan.kind === "assistant" ? projectAssistant(plan)
    : message.role === "toolResult" || message.role === "bashExecution" ? projectToolResult(message, plan, content)
    : projectProseOrCustom(content, message.role);
  if (!parts.length) { const empty = emptyContentPart(content); if (empty) parts.push(empty); }
  if (!parts.length) return;
  // Timestamps are not identities: several persisted messages can share one.
  const id = publicMetadataId(record(message).previewKey, 128) ?? metadataId(message.entryId);
  return {
    role: message.role, ...(presentation ? { presentation } : {}), ...(id ? { id } : {}),
    ...(retryableAssistantErrorInfo(message) ? { retryFailure: true } : {}),
    text: parts.map(part => part.text).join("\n").slice(-PREVIEW_TEXT_LIMIT),
    truncated: Array.isArray(content) && content.length > 64, parts,
    ...(message.role === "toolResult" ? { toolName: publicMetadataText(message.toolName || "tool", 64) } : {}),
  };
}

function projection(input: PreviewMessage[], active = false, incomplete = false, streaming = active, runtimeStatus?: RuntimePresentation): ResponsePreview {
  if (runtimeStatus) runtimeStatus = publicRuntimePresentation(runtimeStatus, visibleText);
  // Plan from ordered source parts before message/part/text retention. The
  // default activity decision survives a cutoff independently of local tail DOM.
  const calls = new Set(input.filter(message => message.role !== "toolResult").flatMap(message => (message.parts || []).flatMap(part => part.type === "tool" && part.id ? [part.id] : [])));
  const results = new Map(input.filter(message => message.role === "toolResult").flatMap(message => (message.parts || []).flatMap(part => part.type === "tool" && part.id ? [[part.id, part] as const] : [])));
  const ordered = input.flatMap(message => (message.parts || []).filter(part => !part.pending && !(message.role === "toolResult" && part.type === "tool" && part.id && calls.has(part.id))));
  for (const part of ordered) if (part.type === "tool" && part.id) { const result = results.get(part.id); if (result) part.status = result.status; }
  for (let index = 0; index < ordered.length; index++) {
    const part = ordered[index]; delete part.minimalActive;
    if (part.type !== "text" && ordered[index + 1]?.type === "text") part.minimalBoundaryAfter = true;
  }
  const contextual = ordered.flatMap(part => part.minimalBoundaryAfter ? [part, undefined] : [part]);
  const activity = contextual.map(part => ({
    kind: !part || part.type === "text" ? "boundary" as const : part.type === "thinking" ? "thinking" as const : "tool" as const,
    running: part?.type === "thinking" ? Boolean(part.streaming) : part?.type === "tool" && part.status === "running",
    error: part?.type === "tool" && part.status === "error",
  }));
  const plan = planMinimalActivity(activity, streaming);
  for (const group of plan) for (const part of contextual.slice(group.start, group.end)) if (part) part.minimalActive = group.active;
  let messages = input.slice(-PREVIEW_MESSAGE_LIMIT).map(boundMessage);
  let remainingParts = PREVIEW_PART_LIMIT;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const parts = message.parts!;
    const retained = remainingParts > 0 ? parts.slice(-remainingParts) : [];
    messages[i] = boundMessage({ ...message, parts: retained, truncated: message.truncated || retained.length < parts.length });
    remainingParts -= retained.length;
  }
  messages = messages.filter((message) => message.parts!.length);
  if (!messages.length) {
    if (runtimeStatus) return { status: "ready", text: runtimeStatus.subtitle, messages: [], truncated: false, streaming, runtimeStatus };
    return { status: "empty", streaming, ...(incomplete ? { incomplete: true } : {}) };
  }
  const resultById = new Map<string, PreviewPart>();
  for (const message of messages) if (message.role === "toolResult") for (const part of message.parts!) if (part.type === "tool" && part.id) resultById.set(part.id, part);
  for (const message of messages) if (message.role === "assistant") message.parts = message.parts!.map((part) => {
    if (part.type !== "tool" || !part.id) return part;
    const result = resultById.get(part.id);
    return result?.type === "tool" ? { ...part, status: result.status } : part;
  });
  messages = messages.map(boundMessage);
  let result: ResponsePreview;
  do {
    const latest = messages.at(-1)!;
    result = {
      status: "ready", text: latest.text, truncated: latest.truncated, messages, streaming,
      ...(runtimeStatus ? { runtimeStatus } : {}), ...(active ? { active: true } : {}),
      ...(incomplete ? { incomplete: true } : {}),
    };
    // Includes duplicated compatibility/search text and metadata; leave room for wire revision stamps.
    if (new TextEncoder().encode(JSON.stringify(result)).length <= PREVIEW_PAYLOAD_BYTES - 256) return result;
    messages = messages.slice(1); incomplete = true;
  } while (messages.length);
  return { status: "unavailable" };
}

function unsupportedToolIdentity(raw: unknown) {
  const message = presentationMessage(raw);
  const plan = messagePresentation(message);
  const unsupported = (id: unknown) => id !== undefined && id !== null && !publicToolId(id);
  // Classify trusted source first. Never pair truncated/sanitized identities.
  if (plan.kind === "assistant") return plan.parts.some(part => part.kind === "tool" && unsupported(part.call.id));
  if (plan.kind === "tool") return unsupported(record(message).toolCallId ?? record(record(message).raw).toolCallId);
  return false;
}
export const PREVIEW_CONTEXT_BYTES = 512 * 1024;
// Only fields consulted by semantic classification. Tool arguments, signatures
// and unrelated private metadata are neither traversed nor serialized here.
const inspectedFields = [
  "role", "type", "display", "text", "content", "raw", "errorMessage", "stopReason", "isError",
  "id", "entryId", "previewKey", "toolName", "toolCallId", "name", "thinking", "command",
  "exitCode", "cancelled", "output", "summary", "tokensBefore", "details", "error", "message",
  "suggestion", "technical", "publicSummary", "presentation", "customType", "label", "preview",
  "tone", "workers", "sessions", "sessionRefs", "sessionId", "status",
  "result", "partialResult", "assistantMessageEvent", "partial", "delta",
];
function inspectedSourceBytes(source: unknown, limit: number) {
  let bytes = 0, nodes = 0;
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number) => {
    if (bytes > limit) return;
    if (++nodes > 4096 || depth > 12) { bytes = limit + 1; return; }
    if (typeof value === "string") {
      if (value.length > limit - bytes) { bytes = limit + 1; return; }
      bytes += 2;
      for (let index = 0; index < value.length && bytes <= limit; index++) {
        const code = value.charCodeAt(index);
        if (code < 32) bytes += 6;
        else if (code === 34 || code === 92) bytes += 2;
        else if (code < 128) bytes++;
        else if (code < 2048) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
        else if (code >= 0xd800 && code <= 0xdfff) bytes += 6;
        else bytes += 3;
      }
    } else if (value && typeof value === "object") {
      if (seen.has(value)) { bytes = limit + 1; return; }
      seen.add(value); bytes += 2;
      if (Array.isArray(value)) {
        for (const item of value) { visit(item, depth + 1); bytes++; if (bytes > limit) break; }
      } else for (const key of inspectedFields) if (Object.hasOwn(value, key)) {
        bytes += key.length + 4; visit((value as Record<string, unknown>)[key], depth + 1);
        if (bytes > limit) break;
      }
      seen.delete(value);
    } else if (typeof value === "number") bytes += 32;
    else if (typeof value === "boolean" || value === null) bytes += 8;
  };
  visit(source, 0); return bytes;
}
/** Select source context before expensive semantic classification or public caps. */
export function selectPreviewSource(messages: readonly unknown[]) {
  const floor = Math.max(0, messages.length - 256);
  const indices: number[] = [];
  let remaining = PREVIEW_CONTEXT_BYTES, budgetExhausted = false;
  for (let index = messages.length - 1; index >= floor; index--) {
    if (!visibleTranscriptMessage(messages[index])) continue;
    const bytes = inspectedSourceBytes(messages[index], remaining);
    if (bytes > remaining) { budgetExhausted = true; break; }
    remaining -= bytes; indices.unshift(index);
  }
  let first = Math.max(0, indices.length - 64);
  while (first > 0 && retryableAssistantErrorInfo(messages[indices[first]]) && retryableAssistantErrorInfo(messages[indices[first - 1]])) first--;
  const needed = new Set<string>();
  for (const index of indices.slice(first)) {
    const message = record(messages[index]);
    if (message.role === "toolResult") {
      const id = message.toolCallId ?? record(message.raw).toolCallId;
      if (typeof id === "string") needed.add(id);
    }
  }
  // Extend only when an actual source call supplies context for retained results.
  for (let position = indices.length - 1; position >= 0 && needed.size; position--) {
    const message = record(messages[indices[position]]);
    if (message.role !== "assistant") continue;
    const content = record(message.raw).content ?? message.content;
    if (!Array.isArray(content)) continue;
    for (const raw of content) {
      const part = readContentPart(raw);
      if (part?.kind === "tool" && part.id && needed.delete(part.id)) first = Math.min(first, position);
    }
  }
  const retryStartKnown = first > 0
    && Boolean(retryableAssistantErrorInfo(messages[indices[first]]))
    && !retryableAssistantErrorInfo(messages[indices[first - 1]]);
  const startIndex = indices[first] ?? messages.length;
  return { messages: messages.slice(startIndex), startIndex, incomplete: startIndex > 0, retryStartKnown, budgetExhausted };
}
export function assistantPreview(messages: readonly unknown[], incomplete = false, context: TranscriptRuntimeContext = { streaming: false, retrying: false, settled: true }): ResponsePreview {
  const selected = selectPreviewSource(messages);
  return selectedAssistantPreview({ ...selected, incomplete: incomplete || selected.incomplete }, context);
}
/** The reader annotates canonical IDs AFTER selection, without selecting twice. */
export function selectedAssistantPreview(selected: ReturnType<typeof selectPreviewSource>, context: TranscriptRuntimeContext): ResponsePreview {
  const incomplete = selected.incomplete;
  if (!selected.messages.length && selected.budgetExhausted) return { status: "unavailable", uncertain: true };
  const source = selected.messages.filter(visibleTranscriptMessage).map(presentationMessage);
  if (source.some(unsupportedToolIdentity)) return { status: "unavailable", uncertain: true };
  const retryStartKnown = selected.retryStartKnown;
  const completeRetryRun = retryStartKnown && source.every(message => retryableAssistantErrorInfo(message));
  const runtime = transcriptRuntimeState(source, { ...context, sourceComplete: context.sourceComplete ?? (!incomplete || completeRetryRun) });
  const result: PreviewMessage[] = [];
  let uncertain = Boolean(runtime.uncertain);
  let start = Math.max(0, source.length - 64);
  // A retained retry summary owns its entire source run, not an invented clipped count.
  while (start > 0 && retryableAssistantErrorInfo(source[start]) && retryableAssistantErrorInfo(source[start - 1])) start--;
  for (let index = start; index < source.length; index++) {
    const retry = retryGroupPresentation(source, index, context.sourceComplete ?? (!incomplete || retryStartKnown));
    if (retry) {
      uncertain ||= retry.uncertain;
      index += retry.count - 1;
      if (retry.trailing && runtime.uncertain) { const last = projectMessage(source[index]); if (last) result.push(last); }
      if (!retry.trailing) {
        const safe = retryGroupErrorPresentation(publicFailureInfo(retry.lastError).text, retry.count, retry.uncertain);
        const presentation = publicRuntimePresentation({ title: safe.title, subtitle: safe.subtitle, status: "error" }, visibleText);
        result.push({ role: "assistant", text: presentation.subtitle, truncated: false, presentation: { kind: "runtime-error", ...presentation } });
      }
      continue;
    }
    const message = projectMessage(source[index]); if (message) result.push(message);
  }
  let runtimeStatus: RuntimePresentation | undefined;
  if (runtime.terminalFailure) runtimeStatus = terminalFailurePresentation(publicFailureInfo(runtime.terminalFailure));
  else if (runtime.incomplete) runtimeStatus = incompleteResponsePresentation(runtime.incomplete);
  let retryOverlay = false;
  if (context.retrying) {
    const failure = retryableAssistantErrorInfo(source.at(-1));
    if (failure) {
      runtimeStatus = retryPresentation(publicFailureInfo(failure), "start");
      retryOverlay = true;
      while (result.at(-1)?.retryFailure) result.pop();
    } else uncertain = true; // No invented retry target/attempt from a clipped seed.
  }
  if (!result.length && !runtimeStatus && selected.messages.length > 64) return { status: "unavailable" };
  return {
    ...projection(result, false, incomplete, context.streaming || context.retrying, runtimeStatus),
    ...(retryOverlay ? { retryOverlay: true } : {}), ...(uncertain ? { uncertain: true } : {}),
  };
}
function carryStreamState(previous: PreviewMessage | undefined, next: PreviewMessage) {
  if (previous?.role !== "assistant" || next.role !== "assistant") return;
  next.parts ??= [];
  for (const part of previous.parts || []) {
    if (part.type === "text" && part.boundary && !part.text) {
      const present = next.parts.some(candidate => candidate.type === "text" && candidate.index === part.index);
      if (!present) next.parts.push({ ...part });
    }
    if (part.type !== "tool" || !part.id) continue;
    const incoming = next.parts.find(candidate => candidate.type === "tool" && candidate.id === part.id);
    if (incoming?.type !== "tool") continue;
    // A deferred canonical commit must not roll execution progress backwards.
    incoming.status = part.status;
    if (!incoming.text) { incoming.text = part.text; incoming.truncated ||= part.truncated; }
    incoming.title ??= part.title; incoming.subtitle ??= part.subtitle; incoming.refs ??= part.refs;
  }
  next.parts.sort((a, b) => a.index - b.index || Number(Boolean(b.boundary)) - Number(Boolean(a.boundary)));
}
export type PreviewEvent = {
  [key: string]: unknown; type?: string; message?: unknown;
  toolCallId?: string; toolName?: string; isError?: boolean; partialResult?: unknown; result?: unknown;
  assistantMessageEvent?: {
    type?: string; delta?: string; content?: string; thinking?: string; partial?: unknown; contentIndex?: number;
  };
};

/** Bounded projection accumulator on the application's canonical event stream, never a runtime. */
export function applyPreviewEvent(previous: ResponsePreview | undefined, event: PreviewEvent): ResponsePreview | undefined {
  if (event.message && !visibleTranscriptMessage(event.message)) return;
  if (event.assistantMessageEvent?.partial && !visibleTranscriptMessage(event.assistantMessageEvent.partial)) return;
  if (inspectedSourceBytes(event, PREVIEW_CONTEXT_BYTES) > PREVIEW_CONTEXT_BYTES) return { status: "unavailable", uncertain: true };
  const unsupportedCall = event.toolCallId !== undefined && !publicToolId(event.toolCallId);
  const unsupportedMessage = event.message && unsupportedToolIdentity(event.message);
  const unsupportedPartial = event.assistantMessageEvent?.partial && unsupportedToolIdentity(event.assistantMessageEvent.partial);
  if (unsupportedCall || unsupportedMessage || unsupportedPartial) return { status: "unavailable", uncertain: true };
  // Unsupported source identities cannot be erased by a later delta-only tail.
  // Only an explicit new turn resets that rejected-context boundary; tracker
  // authoritative snapshots independently reclassify the complete source.
  if (previous?.status === "unavailable" && previous.uncertain && event.type !== "agent_start" && !(event.type === "message_start" && record(event.message).role === "user")) return previous;
  if (previous?.suppressDeltas && event.type === "message_update") return previous;
  const fold = createFold(previous);
  if (event.type === "agent_start" || event.type === "agent_settled") return onAgentLifecycle(fold, event);
  if (event.type?.startsWith("auto_retry_")) return onRetry(fold, event);
  if (event.type === "message_finalize") return onMessageFinalize(fold, event);
  if (event.type === "message_start" || event.type === "message_end") return onMessageBoundary(fold, event);
  if (event.type?.startsWith("tool_execution_")) return onToolExecution(fold, event);
  if (event.type === "message_update") {
    const type = event.assistantMessageEvent?.type;
    return type?.endsWith("_start") || type?.endsWith("_end")
      ? onContentBoundary(fold, event) : onDelta(fold, event);
  }
}

type PreviewFold = {
  previous: ResponsePreview | undefined;
  messages: PreviewMessage[];
  streaming: boolean;
  runtimeStatus?: RuntimePresentation;
  retryOverlay: boolean;
  project(values: PreviewMessage[], active?: boolean): ResponsePreview;
};
function createFold(previous: ResponsePreview | undefined): PreviewFold {
  const source = previous?.status === "ready"
    ? previous.messages || [{ role: "assistant", text: previous.text, truncated: previous.truncated }] : [];
  const fold: PreviewFold = {
    previous, messages: source.map(message => ({ ...message, parts: message.parts?.map(part => ({ ...part })) })),
    streaming: previous?.streaming ?? Boolean(previous?.active), runtimeStatus: previous?.runtimeStatus,
    retryOverlay: Boolean(previous?.retryOverlay),
    project: (values, active = false) => ({
      ...projection(values, active, Boolean(previous?.incomplete), fold.streaming, fold.runtimeStatus),
      ...(previous?.suppressDeltas ? { suppressDeltas: true } : {}),
      ...(fold.retryOverlay ? { retryOverlay: true } : {}),
    }),
  };
  return fold;
}
function onAgentLifecycle(fold: PreviewFold, event: PreviewEvent) {
  if (event.type === "agent_start") {
    fold.streaming = true; fold.runtimeStatus = undefined; fold.retryOverlay = false;
    const result = fold.project(fold.messages, Boolean(fold.previous?.active));
    delete result.suppressDeltas;
    return result;
  }
  fold.streaming = false;
  for (const message of fold.messages) for (const part of message.parts || []) {
    if (part.type === "thinking") part.streaming = false;
  }
  return fold.project(fold.messages);
}
function onRetry(fold: PreviewFold, event: PreviewEvent) {
  const info = publicFailureInfo(retryFailureInfo(event));
  const phase = event.type === "auto_retry_start" ? "start" : event.success ? "recovered" : "failed";
  fold.runtimeStatus = retryPresentation(info, phase, event.source);
  fold.streaming = true; fold.retryOverlay = event.source === undefined || event.source === "agent";
  // The canonical live controller updates one transient retry card, not a
  // persisted assistant-error card plus a duplicate retry banner.
  if (fold.retryOverlay) while (fold.messages.at(-1)?.retryFailure || fold.messages.at(-1)?.presentation?.kind === "runtime-error") fold.messages.pop();
  return fold.project(fold.messages, Boolean(fold.previous?.active));
}
/** Anonymous SDK ends update transient presentation only; no durable append. */
function onMessageFinalize(fold: PreviewFold, event: PreviewEvent) {
  const message = projectMessage(event.message);
  if (!message || message.role !== "assistant") return;
  const last = fold.messages.at(-1);
  const provisional = fold.previous?.active && last?.role === "assistant" && !last.id;
  if (message.presentation?.kind === "runtime-error") {
    const { kind: _kind, ...status } = message.presentation;
    fold.runtimeStatus = status; fold.retryOverlay = true;
    if (provisional) fold.messages.pop();
    return fold.project(fold.messages);
  }
  if (provisional) {
    carryStreamState(last, message);
    fold.messages[fold.messages.length - 1] = message;
    return fold.project(fold.messages, true);
  }
}
function onMessageBoundary(fold: PreviewFold, event: PreviewEvent) {
  const { previous, messages, project } = fold;
  const rawMessage = record(event.message);
  const role = rawMessage.role;
  // Non-display custom records are invisible to both rendering and stream lifecycle.
  if (role === "custom" && (rawMessage.display === false || record(rawMessage.raw).display === false)) return;
  if (event.type === "message_start") {
    const rawContent = record(event.message).content;
    const emptyAssistant = role === "assistant" && (rawContent === undefined || Array.isArray(rawContent) && rawContent.length === 0);
    const message = emptyAssistant ? undefined : projectMessage(event.message);
    if (role === "user") { fold.runtimeStatus = undefined; fold.retryOverlay = false; }
    if (message) messages.push(message);
    else if (role === "assistant") messages.push({ role, text: "", truncated: false, parts: [{ type: "text", text: "", truncated: false, index: 0, pending: true }] });
    else return;
    if (role === "assistant") fold.streaming = true;
    const result = project(messages, true);
    delete result.suppressDeltas;
    return result;
  }
  if (event.type === "message_end") {
    const message = projectMessage(event.message);
    if (!message) return;
    const last = messages.at(-1);
    if (fold.retryOverlay && message.presentation?.kind === "runtime-error") {
      // The earlier message_finalize owned transient error timing. A queued
      // committed DTO must not roll a newer retry/backoff banner backwards.
      if (previous?.active && last?.role === "assistant" && !last.id) messages.pop();
      return project(messages);
    }
    if (previous?.active) carryStreamState(last, message);
    const existing = message.id ? messages.findIndex(candidate => candidate.id === message.id) : -1;
    if (existing >= 0) messages[existing] = message;
    else if (previous?.active && last && last.role === role && !last.id) messages[messages.length - 1] = message;
    else messages.push(message);
    return project(messages);
  }
}
function executionPresentation(event: PreviewEvent) {
  const status = event.type === "tool_execution_end" ? event.isError ? "error" : "success" : "running";
  const result = event.result ?? event.partialResult;
  const raw = record(result);
  const declaredRole = raw.role ?? record(raw.raw).role;
  const role = typeof event.isError !== "boolean" && declaredRole === "bashExecution" ? "bashExecution" : "toolResult";
  const plan = messagePresentation(presentationMessage({
    ...raw, role, toolName: event.toolName,
    ...(typeof event.isError === "boolean" ? { isError: event.isError } : {}),
    content: typeof result === "string" ? result : raw.content ?? raw.text,
  }));
  const metadata = plan.kind === "tool" ? publicToolMetadata(plan, visibleText) : {};
  if (status !== "error") { delete metadata.title; delete metadata.subtitle; }
  const fullOutput = toolOutputText(result);
  const diagnostic = plan.kind === "tool" && (plan.error || plan.errorFallback !== undefined);
  const output = diagnostic && fullOutput
    ? publicFailureReason(fullOutput, fullOutput, "Tool failed (details omitted)") : fullOutput;
  return { status, metadata, output } as const;
}
function onToolExecution(fold: PreviewFold, event: PreviewEvent) {
  const { previous, messages, project } = fold;
  const id = publicToolId(event.toolCallId);
  const { status, metadata, output } = executionPresentation(event);
  let found = false;
  for (const message of messages) for (const part of message.parts || []) {
    if (part.type !== "tool" || !id || part.id !== id) continue;
    part.status = status;
    if (status !== "error") { delete part.title; delete part.subtitle; }
    Object.assign(part, metadata);
    if (output) Object.assign(part, tail(output));
    found = true;
  }
  if (!found) {
    const last = messages.at(-1);
    const part: PreviewPart = {
      type: "tool", name: publicMetadataText(event.toolName || "tool", 64), id, status,
      ...metadata, ...tail(output), index: (last?.parts?.at(-1)?.index ?? -1) + 1,
    };
    if (previous?.active && last?.role === "assistant") { last.parts ??= []; last.parts.push(part); }
    else messages.push({ role: "assistant", text: "", truncated: false, parts: [part] });
  }
  return project(messages, Boolean(previous?.active));
}
function activeAssistant(fold: PreviewFold): PreviewMessage {
  const last = fold.messages.at(-1);
  if (fold.previous?.active && last?.role === "assistant") return last;
  const message: PreviewMessage = { role: "assistant", text: "", truncated: false, parts: [] };
  fold.messages.push(message); return message;
}
function onContentBoundary(fold: PreviewFold, event: PreviewEvent) {
  const { previous, messages, project } = fold;
  const delta = event.assistantMessageEvent;
  if (delta?.type === "thinking_end" || delta?.type === "text_end") {
    const type = delta.type === "thinking_end" ? "thinking" : "text";
    const message = messages.at(-1); const index = delta.contentIndex ?? 0;
    if (message?.role === "assistant") {
      message.parts ??= [];
      let part = message.parts.find(candidate => candidate.type === type && candidate.index === index);
      const final = delta.content ?? delta.thinking;
      if (!part && typeof final === "string" && final.trim()) { part = { type, text: "", truncated: false, index }; message.parts.push(part); }
      if (part) { part.pending = false; part.streaming = false; if (typeof final === "string") Object.assign(part, tail(final)); }
    }
    return project(messages, Boolean(previous?.active));
  }
  if (delta?.type === "thinking_start" || delta?.type === "text_start") {
    const message = activeAssistant(fold);
    const type = delta.type === "thinking_start" ? "thinking" : "text";
    const index = delta.contentIndex ?? 0;
    message.parts ??= [];
    const existing = message.parts.find(part => part.type === type && part.index === index);
    if (existing) { existing.pending = false; if (type === "thinking") existing.streaming = true; else existing.boundary = true; }
    else message.parts.push({ type, text: "", truncated: false, index, ...(type === "thinking" ? { streaming: true } : { boundary: true }) });
    return project(messages, true);
  }
}
function onDelta(fold: PreviewFold, event: PreviewEvent) {
  const { previous, messages, project } = fold;
  const delta = event.assistantMessageEvent;
  const partial = projectMessage(delta?.partial);
  const last = messages.at(-1);
  if (partial) {
    if (previous?.active) carryStreamState(last, partial);
    for (const part of partial.parts || []) if (part.type === "thinking") {
      const old = messages.flatMap(message => message.parts || []).find(candidate => candidate.type === "thinking" && candidate.index === part.index);
      part.streaming = delta?.type === "thinking_delta" && part.index === (delta.contentIndex ?? 0) ? true : old?.streaming ?? false;
    }
    for (const part of partial.parts || []) if (part.type === "tool" && part.id) {
      const old = messages.flatMap((message) => message.parts || []).find((candidate) => candidate.type === "tool" && candidate.id === part.id);
      if (old?.type === "tool") { part.status = old.status; if (!part.text) { part.text = old.text; part.truncated ||= old.truncated; } }
    }
    if (previous?.active && last?.role === "assistant") messages[messages.length - 1] = partial;
    else messages.push(partial);
  } else if ((delta?.type === "text_delta" || delta?.type === "thinking_delta") && typeof delta.delta === "string") {
    const message = activeAssistant(fold);
    message.parts ??= [{ type: "text", text: message.text, truncated: message.truncated, index: 0 }];
    const type = delta.type === "thinking_delta" ? "thinking" : "text";
    const index = Number.isSafeInteger(delta.contentIndex) && delta.contentIndex! >= 0 ? delta.contentIndex! : 0;
    let part = message.parts.find((part) => part.index === index && part.type === type);
    if (!part) { part = { type, text: "", truncated: false, index }; message.parts.push(part); }
    part.pending = false;
    if (part.type === "thinking") part.streaming = true;
    let addition = delta.delta;
    if (part.type !== "tool" && part.redactingMedia) {
      const end = addition.search(/[\s)>"']/);
      if (end < 0) return project(messages, true);
      addition = addition.slice(end); part.redactingMedia = false;
    }
    const redacted = redactMedia(part.text + addition);
    if (part.type !== "tool") part.redactingMedia = redacted.open;
    part.text = redacted.text.slice(-PREVIEW_TEXT_LIMIT); part.truncated ||= redacted.text.length > PREVIEW_TEXT_LIMIT;
  } else return;
  return project(messages, true);
}
