import type { PreviewPart, ResponsePreview } from "../../server/shared/responsePreview.js";
import { createActivityHeader, createMessagePresentation, createThinkingPresentation, createToolErrorSummary, createToolPresentation } from "../messages/presentation.js";
import { renderReadonlyPresentation } from "../messages/readonlyPresentation.js";
import { createSessionRefPresentation } from "../app/sessionRefs.js";
import { renderReadonlyActivitySummaries, setActivityCardMetadata } from "../messages/activitySummary.js";
import { cleanThinkingText } from "../messages/content.js";
import { renderStandaloneMarkdown } from "../markdown/render.js";

function omitted(element: HTMLElement, uncertain = false) {
  const label = document.createElement("span"); label.className = "sessionPreviewTruncated";
  label.textContent = uncertain ? "Earlier context unavailable · response status uncertain" : "Earlier content omitted · recent lines"; element.append(label);
}

/** The same presentation as the main session, with no actions, timers, media or enhancements. */
export function renderTranscriptPreview(element: HTMLElement, preview: ResponsePreview | undefined, sessionId: string) {
  const signature = JSON.stringify(preview);
  if (element.dataset.preview === signature && element.dataset.ownerSessionId === sessionId) return;
  element.dataset.preview = signature; element.dataset.ownerSessionId = sessionId;
  element.replaceChildren(); element.dataset.status = preview?.status || "loading";
  if (preview?.status !== "ready") {
    element.textContent = preview?.status === "empty" ? "No messages yet" : preview?.status === "unavailable" ? "Preview unavailable" : preview?.status === "error" ? "Could not load messages" : "Loading messages…";
    return;
  }
  const transcript = document.createElement("span"); transcript.className = "sessionPreviewTranscript";
  transcript.dataset.transcriptDensity = "minimal";
  element.append(transcript);
  const messages = preview.messages || [{ role: "assistant", text: preview.text, truncated: preview.truncated }];
  const results = new Map<string, Extract<PreviewPart, { type: "tool" }>>();
  const calls = new Set<string>();
  for (const message of messages) for (const part of message.parts || []) if (part.type === "tool" && part.id) {
    if (message.role === "toolResult") results.set(part.id, part); else calls.add(part.id);
  }
  if (preview.incomplete || preview.uncertain) omitted(transcript, preview.uncertain);
  for (const message of messages) {
    const group = document.createElement("span"); group.className = "sessionPreviewEntry"; group.dataset.role = message.role;
    if (message.id) group.dataset.entryId = message.id;
    if (message.truncated) omitted(group);
    if (message.presentation && message.presentation.kind !== "prose") {
      group.append(renderReadonlyPresentation(message.presentation, message.text, sessionId, message.id)); transcript.append(...group.childNodes); continue;
    }
    const parts = message.parts || [{ type: "text" as const, text: message.text, truncated: message.truncated, index: 0 }];
    for (const part of parts) {
      if (part.pending) continue;
      if (part.type === "tool") {
        if (message.role === "toolResult" && part.id && calls.has(part.id)) continue;
        const result = part.id ? results.get(part.id) : undefined;
        const status = result?.status || part.status;
        const card = createToolPresentation(status);
        if (part.minimalActive !== undefined) card.dataset.minimalActive = String(part.minimalActive);
        const label = status === "unknown" ? "result outside preview" : status === "running" ? "running" : status === "error" ? "failed" : "completed";
        // Public title/subtitle on a failed result describe the error, not the
        // invocation. Arguments intentionally remain absent from passive previews.
        const { header } = createActivityHeader(status === "error" ? part.name : result?.title || part.title || part.name, status === "error" ? "" : result?.subtitle ?? part.subtitle ?? `${label} · recent lines`, { readonly: true });
        if (status === "error") header.append(createToolErrorSummary(result?.title || part.title || "Tool failed", result?.subtitle ?? part.subtitle));
        card.append(header);
        const text = result?.text || part.text;
        if (text) { const body = document.createElement("pre"); body.className = "toolCardBody"; body.textContent = text; card.append(body); }
        if (part.id) card.dataset.toolCallId = part.id;
        const refs = result?.refs || part.refs;
        if (refs?.length) {
          setActivityCardMetadata(card, { refs });
          const chips = document.createElement("div"); chips.className = "customCardSessionLinks";
          for (const ref of refs) chips.append(createSessionRefPresentation(ref)); card.append(chips);
        }
        group.append(card);
      } else if (part.type === "thinking") {
        const { element: card } = createThinkingPresentation(cleanThinkingText(part.text), Boolean(part.streaming), true);
        if (part.minimalActive !== undefined) card.dataset.minimalActive = String(part.minimalActive);
        const subtitle = card.querySelector<HTMLElement>(".toolCardSubtitle"); if (subtitle) subtitle.textContent = "recent lines";
        group.append(card);
      } else {
        if (message.presentation?.kind === "prose") { group.append(renderReadonlyPresentation(message.presentation, part.text, sessionId, message.id)); continue; }
        const { element: bubble, body } = createMessagePresentation(message.role === "assistant" ? "assistant" : "system", "", message.id);
        if (message.role === "assistant") renderStandaloneMarkdown(body, part.boundary ? part.text : part.text || "Working…", { mode: "passive", sessionId });
        else body.textContent = part.text;
        group.append(bubble);
      }
      if (part.minimalBoundaryAfter) {
        const boundary = document.createElement("span"); boundary.hidden = true;
        boundary.dataset.minimalBoundary = "true"; group.append(boundary);
      }
    }
    if (group.childElementCount) transcript.append(...group.childNodes);
  }
  if (preview.runtimeStatus) transcript.append(renderReadonlyPresentation({ kind: "runtime-error", ...preview.runtimeStatus }, "", sessionId));
  renderReadonlyActivitySummaries(transcript, preview.streaming ?? Boolean(preview.active));
}
