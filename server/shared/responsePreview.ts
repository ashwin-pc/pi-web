import { readContentPart } from "./contentParts.js";
import { toolOutputText } from "./errorPresentation.js";
import { planMinimalActivity } from "./minimalActivity.js";
import { selectPreviewSource } from "./previewSource.js";
import { publicFailureInfo,publicFailureReason } from "./publicFailure.js";
import {
publicMetadataId,
publicMetadataText,
publicPresentation,publicRuntimePresentation,
publicToolId,
publicToolMetadata,
redactEmbeddedMedia,type PublicPresentation,type RuntimePresentation,
} from "./publicPresentation.js";
import { incompleteResponsePresentation,retryPresentation,terminalFailurePresentation } from "./runtimePresentation.js";
import type { SessionRef } from "./sessionRefs.js";
import {
assistantParts,messagePresentation,presentationMessage,
retryGroupErrorPresentation,
retryGroupPresentation,
retryableAssistantErrorInfo,
terminalFailureOwnsFinalAssistantError,
transcriptRuntimeState,
visibleTranscriptMessage,
type TranscriptRuntimeContext,
} from "./transcriptPresentation.js";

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
export const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const redactMedia = redactEmbeddedMedia;
export const visibleText = (value: string) => redactMedia(value).text;
export const tail = (value: string) => { const text = visibleText(value); return { text: text.slice(-PREVIEW_TEXT_LIMIT), truncated: text.length > PREVIEW_TEXT_LIMIT }; };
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
export function projectMessage(raw: unknown): PreviewMessage | undefined {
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

export function projection(input: PreviewMessage[], active = false, incomplete = false, streaming = active, runtimeStatus?: RuntimePresentation): ResponsePreview {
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

export function unsupportedToolIdentity(raw: unknown) {
  const message = presentationMessage(raw);
  const plan = messagePresentation(message);
  const unsupported = (id: unknown) => id !== undefined && id !== null && !publicToolId(id);
  // Classify trusted source first. Never pair truncated/sanitized identities.
  if (plan.kind === "assistant") return plan.parts.some(part => part.kind === "tool" && unsupported(part.call.id));
  if (plan.kind === "tool") return unsupported(record(message).toolCallId ?? record(record(message).raw).toolCallId);
  return false;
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
    // The public runtimeStatus below is the recovery consumer for this same final error.
    if (terminalFailureOwnsFinalAssistantError(source, index, runtime)) continue;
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
