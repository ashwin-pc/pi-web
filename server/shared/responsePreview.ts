import { planMinimalActivity } from "./minimalActivity.js";
import { readContentPart } from "./contentParts.js";
import { assistantParts, messagePresentation, presentationMessage, retryGroupPresentation, retryGroupErrorPresentation, retryableAssistantErrorInfo, visibleTranscriptMessage, transcriptRuntimeState, type TranscriptRuntimeContext } from "./transcriptPresentation.js";
import { publicPresentation, publicRuntimePresentation, publicToolMetadata, publicMetadataText, publicMetadataId, publicToolId, redactEmbeddedMedia, type PublicPresentation, type RuntimePresentation } from "./publicPresentation.js";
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
  | { type: "tool"; name: string; id?: string; status: "unknown" | "running" | "success" | "error"; text: string; truncated: boolean; index: number }) & { title?: string; subtitle?: string; refs?: SessionRef[]; streaming?: boolean; minimalActive?: boolean; minimalBoundaryAfter?: boolean; boundary?: boolean; pending?: boolean };
export type PreviewMessage = { role: string; id?: string; text: string; truncated: boolean; parts?: PreviewPart[]; toolName?: string; presentation?: PublicPresentation };
export type ResponsePreview = ({ status: "ready"; text: string; truncated: boolean; messages?: PreviewMessage[] } | { status: "empty" | "unavailable" | "loading" | "error" }) & { generation?: string; revision?: number; active?: boolean; streaming?: boolean; incomplete?: boolean; uncertain?: boolean; runtimeStatus?: RuntimePresentation };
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

/** Whitelisted visible text only. No signatures, raw tool arguments/results/details or media. */
function projectMessage(raw: unknown): PreviewMessage | undefined {
  if (!visibleTranscriptMessage(raw)) return undefined;
  const source = record(raw);
  if (typeof source.role !== "string" && typeof record(source.raw).role !== "string" && !("content" in source) && !("text" in source)) return undefined;
  const canonical = presentationMessage(raw);
  const message = record(canonical);
  const plan = messagePresentation(canonical);
  if (plan.kind === "hidden") return;
  const presentation = publicPresentation(plan, visibleText);
  const original = record(message.raw);
  if (message.role === "custom" && (message.display === false || original.display === false)) return;
  let content = message.content ?? original.content ?? message.text;
  if (plan.kind === "prose") content = presentation?.kind === "prose" ? presentation.text ?? plan.text : plan.text;
  if (presentation?.kind === "prose" && presentation.text !== undefined) content = presentation.text;
  if (presentation?.kind === "custom") content = presentation.report.text || presentation.report.preview || presentation.report.refs.map(ref => ref.name || ref.sessionId).join(", ");
  if (plan.kind === "runtime-error") content = presentation?.kind === "runtime-error" ? presentation.subtitle : "Assistant error (details omitted)";
  if (message.role === "user" && typeof content === "string") content = userText(content);
  // Timestamps are not identities: several persisted messages can share one.
  const id = metadataId(message.entryId ?? message.id);
  const parts: PreviewPart[] = [];
  if (typeof content === "string" && content.trim()) parts.push(prosePart("text", content, 0));
  else if (Array.isArray(content)) {
    // Only inspect a bounded recent part window, including messages already resident in a runtime.
    for (let i = Math.max(0, content.length - 64); i < content.length; i++) {
      const part = readContentPart(content[i]);
      if (!part || (message.role !== "assistant" && part.kind !== "text")) continue;
      if (part.kind === "tool") parts.push({ type: "tool", name: publicMetadataText(part.toolName, 64), id: publicToolId(part.id), status: "unknown", text: "", truncated: false, index: i });
      else if (part.text.trim()) parts.push(prosePart(part.kind, message.role === "user" ? userText(part.text) : part.text, i));
    }
  }
  // Ordered assistant classification is shared with the main transcript, including suffix/stop text.
  if (plan.kind === "assistant") {
    parts.length = 0;
    const ordered = assistantParts(canonical);
    let index = 0;
    for (const part of ordered) {
      if (part.kind === "tool") parts.push({ type: "tool", name: publicMetadataText(part.call.toolName, 64), id: publicToolId(part.call.id), status: "unknown", text: "", truncated: false, index: part.sourceIndex ?? index });
      else parts.push(prosePart(part.kind, part.kind === "text" && part.publicText !== undefined ? part.publicText : part.kind === "text" && part.errorFallback !== undefined ? publicFailureReason(part.errorFallback, part.text) : part.text, part.kind === "text" && part.key.startsWith("part:") ? Number(part.key.slice(5)) : part.kind === "thinking" ? part.sourceIndex ?? index : index));
      index++;
    }
    if (parts.length > 64) parts.splice(0, parts.length - 64);
  }
  const toolName = typeof message.toolName === "string" ? publicMetadataText(message.toolName, 64) : "tool";
  if (message.role === "toolResult" || message.role === "bashExecution") {
    const boundedOutput = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    const fullOutput = toolOutputText(canonical);
    const output = plan.kind === "tool" && (plan.error || plan.errorFallback !== undefined) && fullOutput ? publicFailureReason(fullOutput, fullOutput, "Tool failed (details omitted)") : boundedOutput || fullOutput;
    // A persisted result establishes completion; an unpaired call never implies success.
    const status = plan.kind === "tool" && plan.error ? "error" : "success";
    parts.splice(0, parts.length, { type: "tool", name: message.role === "bashExecution" ? "bash" : toolName, id: publicToolId(message.toolCallId ?? original.toolCallId), status, ...(plan.kind === "tool" ? publicToolMetadata(plan, visibleText) : {}), ...tail(output), truncated: parts.some((part) => part.truncated) || output.length > PREVIEW_TEXT_LIMIT, index: 0 });
  }
  if (!parts.length && (typeof content === "string" || Array.isArray(content))) parts.push({ type: "text", text: Array.isArray(content) && content.some((part) => ["image", "file"].includes(String(record(part).type))) ? "[Attachment]" : "[No visible text in this message]", truncated: false, index: 0 });
  if (!parts.length) return;
  return { role: canonical.role, ...(presentation ? { presentation } : {}), ...(id ? { id } : {}), text: parts.map(part => part.text).join("\n").slice(-PREVIEW_TEXT_LIMIT), truncated: Array.isArray(content) && content.length > 64, parts, ...(message.role === "toolResult" ? { toolName } : {}) };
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
  const plan = planMinimalActivity(contextual.map(part => ({ kind: !part || part.type === "text" ? "boundary" : part.type === "thinking" ? "thinking" : "tool", running: part?.type === "thinking" ? Boolean(part.streaming) : part?.type === "tool" && part.status === "running", error: part?.type === "tool" && part.status === "error" })), streaming);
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
  if (!messages.length) return runtimeStatus ? { status: "ready", text: runtimeStatus.subtitle, messages: [], truncated: false, streaming, runtimeStatus } : { status: "empty", streaming, ...(incomplete ? { incomplete: true } : {}) };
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
    result = { status: "ready", text: latest.text, truncated: latest.truncated, messages, streaming, ...(runtimeStatus ? { runtimeStatus } : {}), ...(active ? { active: true } : {}), ...(incomplete ? { incomplete: true } : {}) };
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
export function assistantPreview(messages: readonly unknown[], incomplete = false, context: TranscriptRuntimeContext = { streaming: false, retrying: false, settled: true }): ResponsePreview {
  const source = messages.filter(visibleTranscriptMessage).map(presentationMessage);
  if (source.some(unsupportedToolIdentity)) return { status: "unavailable", uncertain: true };
  const runtime = transcriptRuntimeState(source, { ...context, sourceComplete: context.sourceComplete ?? !incomplete });
  const result: PreviewMessage[] = [];
  let uncertain = Boolean(runtime.uncertain);
  let start = Math.max(0, source.length - 64);
  // A retained retry summary owns its entire source run, not an invented clipped count.
  while (start > 0 && retryableAssistantErrorInfo(source[start]) && retryableAssistantErrorInfo(source[start - 1])) start--;
  for (let index = start; index < source.length; index++) {
    const retry = retryGroupPresentation(source, index, context.sourceComplete ?? !incomplete);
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
  if (!result.length && !runtimeStatus && messages.length > 64) return { status: "unavailable" };
  return { ...projection(result, false, incomplete, context.streaming || context.retrying, runtimeStatus), ...(uncertain ? { uncertain: true } : {}) };
}
function carryStreamBoundaries(previous: PreviewMessage | undefined, next: PreviewMessage) {
  if (previous?.role !== "assistant" || next.role !== "assistant") return;
  next.parts ??= [];
  for (const part of previous.parts || []) if (part.type === "text" && part.boundary && !part.text && !next.parts.some(candidate => candidate.type === "text" && candidate.index === part.index)) next.parts.push({ ...part });
  next.parts.sort((a, b) => a.index - b.index || Number(Boolean(b.boundary)) - Number(Boolean(a.boundary)));
}
export type PreviewEvent = { [key: string]: unknown; type?: string; message?: unknown; toolCallId?: string; toolName?: string; isError?: boolean; partialResult?: unknown; result?: unknown; assistantMessageEvent?: { type?: string; delta?: string; content?: string; thinking?: string; partial?: unknown; contentIndex?: number } };

/** Bounded projection accumulator on the application's canonical event stream, never a runtime. */
export function applyPreviewEvent(previous: ResponsePreview | undefined, event: PreviewEvent): ResponsePreview | undefined {
  if ((event.toolCallId !== undefined && !publicToolId(event.toolCallId)) || (event.message && unsupportedToolIdentity(event.message)) || (event.assistantMessageEvent?.partial && unsupportedToolIdentity(event.assistantMessageEvent.partial))) return { status: "unavailable", uncertain: true };
  // Unsupported source identities cannot be erased by a later delta-only tail.
  // Only an explicit new turn resets that rejected-context boundary; tracker
  // authoritative snapshots independently reclassify the complete source.
  if (previous?.status === "unavailable" && previous.uncertain && event.type !== "agent_start" && !(event.type === "message_start" && record(event.message).role === "user")) return previous;
  const messages: PreviewMessage[] = previous?.status === "ready" ? (previous.messages || [{ role: "assistant", text: previous.text, truncated: previous.truncated }]).map((message) => ({ ...message, parts: message.parts?.map((part) => ({ ...part })) })) : [];
  let streaming = previous?.streaming ?? Boolean(previous?.active);
  let runtimeStatus = previous?.runtimeStatus;
  const project = (values: PreviewMessage[], active = false) => projection(values, active, Boolean(previous?.incomplete), streaming, runtimeStatus);
  if (event.type === "agent_start") { streaming = true; runtimeStatus = undefined; return project(messages, Boolean(previous?.active)); }
  if (event.type === "auto_retry_start" || event.type === "auto_retry_end") {
    const info = publicFailureInfo(retryFailureInfo(event));
    const status = retryPresentation(info, event.type === "auto_retry_start" ? "start" : event.success ? "recovered" : "failed", event.source);
    runtimeStatus = status;
    streaming = true;
    return project(messages);
  }
  if (event.type === "agent_settled") {
    streaming = false;
    for (const message of messages) for (const part of message.parts || []) if (part.type === "thinking") part.streaming = false;
    return project(messages);
  }
  const rawMessage = record(event.message);
  const role = rawMessage.role;
  // Non-display custom records are invisible to both rendering and stream lifecycle.
  if (role === "custom" && (rawMessage.display === false || record(rawMessage.raw).display === false)) return;
  if (event.type === "message_start") {
    const rawContent = record(event.message).content;
    const message = role === "assistant" && Array.isArray(rawContent) && rawContent.length === 0 ? undefined : projectMessage(event.message);
    if (role === "user") runtimeStatus = undefined;
    if (message) messages.push(message);
    else if (role === "assistant") messages.push({ role, text: "", truncated: false, parts: [{ type: "text", text: "", truncated: false, index: 0, pending: true }] });
    else return;
    if (role === "assistant") streaming = true;
    return project(messages, true);
  }
  if (event.type === "message_end") {
    const message = projectMessage(event.message);
    if (!message) return;
    const last = messages.at(-1);
    if (previous?.active) carryStreamBoundaries(last, message);
    if ((previous?.active && last?.role === role) || (message.id && last?.id === message.id)) messages[messages.length - 1] = message;
    else messages.push(message);
    return project(messages);
  }
  if (event.type?.startsWith("tool_execution_")) {
    const id = publicToolId(event.toolCallId);
    const status = event.type === "tool_execution_end" ? event.isError ? "error" : "success" : "running";
    const resultValue = event.result ?? event.partialResult;
    const rawResult = record(resultValue);
    const declaredRole = rawResult.role ?? record(rawResult.raw).role;
    const resultRole = typeof event.isError !== "boolean" && declaredRole === "bashExecution" ? "bashExecution" : "toolResult";
    const resultPlan = messagePresentation(presentationMessage({ ...rawResult, role: resultRole, toolName: event.toolName, ...(typeof event.isError === "boolean" ? { isError: event.isError } : {}), content: typeof resultValue === "string" ? resultValue : rawResult.content ?? rawResult.text }));
    const metadata = resultPlan.kind === "tool" ? publicToolMetadata(resultPlan, visibleText) : {};
    if (status !== "error") { delete metadata.title; delete metadata.subtitle; }
    const fullOutput = toolOutputText(resultValue);
    const output = resultPlan.kind === "tool" && (resultPlan.error || resultPlan.errorFallback !== undefined) && fullOutput ? publicFailureReason(fullOutput, fullOutput, "Tool failed (details omitted)") : fullOutput;
    let found = false;
    for (const message of messages) for (const part of message.parts || []) if (part.type === "tool" && id && part.id === id) {
      part.status = status;
      if (status !== "error") { delete part.title; delete part.subtitle; }
      Object.assign(part, metadata);
      if (output) { Object.assign(part, tail(output)); } found = true;
    }
    if (!found) {
      const last = messages.at(-1);
      const part: PreviewPart = { type: "tool", name: publicMetadataText(event.toolName || "tool", 64), id, status, ...metadata, ...tail(output), index: (last?.parts?.at(-1)?.index ?? -1) + 1 };
      if (previous?.active && last?.role === "assistant") { last.parts ??= []; last.parts.push(part); }
      else messages.push({ role: "assistant", text: "", truncated: false, parts: [part] });
    }
    return project(messages, Boolean(previous?.active));
  }
  if (event.type !== "message_update") return;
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
    const last = messages.at(-1);
    const message: PreviewMessage = previous?.active && last?.role === "assistant" ? last : { role: "assistant", text: "", truncated: false, parts: [] };
    if (message !== last) messages.push(message);
    const type = delta.type === "thinking_start" ? "thinking" : "text";
    const index = delta.contentIndex ?? 0;
    message.parts ??= [];
    const existing = message.parts.find(part => part.type === type && part.index === index);
    if (existing) { existing.pending = false; if (type === "thinking") existing.streaming = true; else existing.boundary = true; }
    else message.parts.push({ type, text: "", truncated: false, index, ...(type === "thinking" ? { streaming: true } : { boundary: true }) });
    return project(messages, true);
  }
  const partial = projectMessage(delta?.partial);
  const last = messages.at(-1);
  if (partial) {
    if (previous?.active) carryStreamBoundaries(last, partial);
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
    const message: PreviewMessage = previous?.active && last?.role === "assistant" ? last : { role: "assistant", text: "", truncated: false, parts: [] };
    if (message !== last) messages.push(message);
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
