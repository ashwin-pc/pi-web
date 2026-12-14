import { toolOutputText } from "./errorPresentation.js";
import { publicFailureInfo,publicFailureReason } from "./publicFailure.js";
import {
publicMetadataText,
publicToolId,
publicToolMetadata,
redactEmbeddedMedia,
type RuntimePresentation
} from "./publicPresentation.js";
import { retryFailureInfo,retryPresentation } from "./runtimePresentation.js";
import {
messagePresentation,presentationMessage,
visibleTranscriptMessage
} from "./transcriptPresentation.js";

import { PREVIEW_CONTEXT_BYTES,inspectedSourceBytes } from "./previewSource.js";
import { PREVIEW_TEXT_LIMIT,projectMessage,projection,record,tail,unsupportedToolIdentity,visibleText,type PreviewMessage,type PreviewPart,type ResponsePreview } from "./responsePreview.js";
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
  if (isToolArgumentEvent(event)) return previous;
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
// This accumulator contains public projections, not complete terminal source.
// The production ResponsePreviews consumer invalidates on agent_settled and
// reseeds through ResponsePreviewReader; never classify terminal failures by
// reparsing redacted display text here.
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
    const redacted = redactEmbeddedMedia(part.text + addition);
    if (part.type !== "tool") part.redactingMedia = redacted.open;
    part.text = redacted.text.slice(-PREVIEW_TEXT_LIMIT); part.truncated ||= redacted.text.length > PREVIEW_TEXT_LIMIT;
  } else return;
  return project(messages, true);
}

/** Native SDK argument fragments are private, non-presentational updates. */
export function isToolArgumentEvent(event: PreviewEvent): boolean {
  return event.type === "message_update" && ["toolcall_start", "toolcall_delta", "toolcall_end"].includes(event.assistantMessageEvent?.type ?? "");
}
