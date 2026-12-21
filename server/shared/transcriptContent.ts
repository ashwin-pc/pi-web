export function shouldCollapseMessage(text: string) {
  return text.length > 1800 || text.split("\n").length > 28;
}

export function imagesFromRawContent(content: unknown): { data?: string; mimeType?: string; contentUrl?: string }[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((part): part is Record<string, unknown> => !!part && typeof part === "object" && (part as any).type === "image")
    .map((part) => ({
      data: part.data as string | undefined,
      mimeType: part.mimeType as string | undefined,
      ...(typeof part.imageUrl === "string" ? { contentUrl: part.imageUrl } : {}),
    }));
}

export function stripImagePathNote(text: string) {
  const match = text.match(/(\n\nAttached image files?:\n(?:- .+\n?)+)/s);
  return match ? text.replace(match[1], "").trimEnd() : text;
}

export function imageFileName(path: string | undefined, fallback = "image") {
  return path ? path.split("/").pop() || fallback : fallback;
}

export function textFromRawContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (!part || typeof part !== "object") return "";
    const value = part as Record<string, unknown>;
    if (value.type === "text") return typeof value.text === "string" ? value.text : "";
    if (value.type === "image") return "[image]";
    // toolCall and thinking parts are rendered as cards — skip them in text bubbles
    return "";
  }).filter(Boolean).join("\n");
}

export function thinkingFromRawContent(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.map((part) => {
    if (!part || typeof part !== "object") return "";
    const value = part as Record<string, unknown>;
    if (value.type !== "thinking") return "";
    if (typeof value.thinking === "string") return value.thinking;
    if (typeof value.text === "string") return value.text;
    if (typeof value.content === "string") return value.content;
    return "";
  }).map((text) => text.trim()).filter(Boolean);
}

export type ThinkingTextSegment = { type: "heading" | "text"; text: string };

const emptyHtmlCommentLine = /^\s*<!--\s*-->\s*$/;

export function cleanThinkingText(text: string) {
  return text
    .split("\n")
    .filter((line) => !emptyHtmlCommentLine.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .replace(/(?:\n[ \t]*)+$/, "");
}

function standaloneThinkingHeading(line: string) {
  const match = line.match(/^(\s*)\*\*(\S(?:.*\S)?)\*\*\s*$/);
  return match ? `${match[1]}${match[2]}` : undefined;
}

export function thinkingTextSegments(text: string): ThinkingTextSegment[] {
  const lines = cleanThinkingText(text).split("\n");
  const segments: ThinkingTextSegment[] = [];
  lines.forEach((line, index) => {
    const heading = standaloneThinkingHeading(line);
    segments.push({ type: heading === undefined ? "text" : "heading", text: heading ?? line });
    if (index < lines.length - 1) segments.push({ type: "text", text: "\n" });
  });
  return segments;
}

export function formatThinkingText(text: string) {
  return thinkingTextSegments(text).map((segment) => segment.text).join("");
}

const httpStatusErrorLabels: Record<string, string> = {
  "429": "Throttling error",
  "500": "Server error",
  "502": "Bad gateway",
  "503": "Service unavailable",
  "504": "Gateway timeout",
  "529": "Overloaded",
};

function rawErrorText(rawError: unknown) {
  return String(rawError || "").trim();
}

function withoutCodexPrefix(raw: string) {
  return raw.replace(/^Codex error:\s*/i, "").trim();
}

function isJsonLike(text: string) {
  const trimmed = text.trim();
  return (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));
}

function parsedErrorDetail(parsed: unknown): string {
  if (typeof parsed === "string") return parsed.trim();
  if (!parsed || typeof parsed !== "object") return "";
  const value = parsed as Record<string, any>;
  const error = value.error;
  if (error && typeof error === "object") {
    const errorValue = error as Record<string, unknown>;
    if (typeof errorValue.message === "string" && errorValue.message.trim()) return errorValue.message.trim();
    if (typeof errorValue.type === "string" && errorValue.type.trim()) return errorValue.type.trim();
  }
  for (const key of ["message", "detail", "error_description"] as const) {
    if (typeof value[key] === "string" && value[key].trim()) return value[key].trim();
  }
  return "";
}

function parseWholeJsonError(text: string): { detail: string; providerDiagnostic: boolean } | undefined {
  if (!isJsonLike(text)) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    const envelope = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
    const error = envelope?.error;
    const diagnostic = error && typeof error === "object" && !Array.isArray(error) ? error as Record<string, unknown> : undefined;
    const status = envelope?.status_code;
    // A complete typed provider envelope, not just JSON or a provider prefix.
    // Untyped/partial diagnostics retain generic terminal-recovery presentation.
    const providerDiagnostic = envelope?.type === "error"
      && typeof diagnostic?.type === "string" && diagnostic.type.trim().length > 0
      && typeof diagnostic.message === "string" && diagnostic.message.trim().length > 0
      && typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599;
    return { detail: parsedErrorDetail(parsed), providerDiagnostic };
  } catch {
    return undefined;
  }
}

function isHttpErrorStatus(code: string) {
  return code in httpStatusErrorLabels || /^[45]\d\d$/.test(code);
}

function statusLabel(label: string | undefined, code: string) {
  const clean = (label || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean || /^(?:http|status|error|request failed|model request failed)$/i.test(clean)) return httpStatusErrorLabels[code] || `HTTP ${code}`;
  return clean;
}

function statusErrorMatch(text: string): { label?: string; code: string } | undefined {
  const labelled = text.match(/^([A-Za-z][A-Za-z0-9 _/-]*?):\s*(\d{3})(?=$|[\s:,-])/);
  if (labelled && isHttpErrorStatus(labelled[2])) return { label: labelled[1], code: labelled[2] };

  const leading = text.match(/^(?:HTTP\s*)?(\d{3})(?=$|[\s:,-])/i);
  if (leading && isHttpErrorStatus(leading[1])) return { code: leading[1] };

  const generic = text.match(/^(Error|Request failed|Model request failed)\s*:?\s*(\d{3})(?=$|[\s:,-])/i);
  if (generic && isHttpErrorStatus(generic[2])) return { label: generic[1], code: generic[2] };

  return undefined;
}

function statusErrorSummary(text: string) {
  const match = statusErrorMatch(text);
  return match ? `${statusLabel(match.label, match.code)} (${match.code})` : "";
}

export function assistantErrorStatusCode(rawError: unknown) {
  const raw = rawErrorText(rawError);
  if (!raw) return "";
  const jsonText = withoutCodexPrefix(raw);
  return statusErrorMatch(jsonText)?.code || statusErrorMatch(raw)?.code || "";
}

export function isRetryableAssistantError(rawError: unknown) {
  return new Set(["429", "500", "502", "503", "504", "529"]).has(assistantErrorStatusCode(rawError));
}

export type AssistantErrorPresentation = {
  kind: "provider-diagnostic" | "generic";
  text: string;
  body: string;
};

/** One parsing/normalization policy for existing error text, detail and presentation. */
export function assistantErrorPresentation(rawError: unknown, fallback = ""): AssistantErrorPresentation {
  const raw = rawErrorText(rawError);
  if (!raw) return { kind: "generic", text: "", body: fallback };
  const jsonText = withoutCodexPrefix(raw);
  const parsed = parseWholeJsonError(jsonText);
  if (parsed?.detail) return {
    kind: parsed.providerDiagnostic ? "provider-diagnostic" : "generic",
    text: `Error: ${parsed.detail}`,
    body: raw,
  };
  const statusSummary = statusErrorSummary(jsonText) || statusErrorSummary(raw);
  if (statusSummary) return { kind: "generic", text: statusSummary, body: statusSummary };
  return {
    kind: "generic",
    text: raw.length > 180 ? `${raw.slice(0, 179)}…` : raw,
    body: raw.length > 2000 ? `${raw.slice(0, 1999)}…` : raw,
  };
}

export function normalizeAssistantError(rawError: unknown) {
  return assistantErrorPresentation(rawError).text;
}

export function assistantErrorBody(rawError: unknown, fallback = "") {
  return assistantErrorPresentation(rawError, fallback).body;
}

function errorFromRaw(message: any) {
  const reason = message?.raw?.errorMessage || message?.errorMessage || "";
  return { text: normalizeAssistantError(reason), reason };
}

export function assistantStopReasonText(value: unknown): string {
  const reason = String(value || '').trim();
  if (!reason || reason === 'stop' || reason === 'toolUse' || reason === 'pending') return '';
  if (reason === "length") return "Response stopped because the model hit its output length limit.";
  if (reason === "aborted") return "Response was aborted.";
  return `Response stopped unexpectedly: ${reason}`;
}

function stopReasonTextFromRaw(message: any) {
  return assistantStopReasonText(message?.raw?.stopReason || message?.stopReason);
}

export type MessageTextSelection = { text: string; origin: "summary" | "precomputed" | "content" | "error" | "stopReason" | "empty"; errorReason?: unknown; publicText?: string };

/** One canonical selection order, with provenance retained before any public projection. */
function selectMessageText(message: any): MessageTextSelection {
  if (message?.role === "compactionSummary" || message?.raw?.role === "compactionSummary") {
    const raw = message.raw || message;
    const tokenText = typeof raw.tokensBefore === "number" ? raw.tokensBefore.toLocaleString() : "unknown";
    const header = `Context compacted from ${tokenText} tokens.`;
    return { text: raw.summary ? `${header}\n\n${raw.summary}` : header, origin: "summary" };
  }
  if ((message?.role === "branchSummary" || message?.raw?.role === "branchSummary") && !message?.text) {
    const raw = message.raw || message;
    if (typeof raw.summary === "string") return { text: raw.summary, origin: "summary" };
  }
  // Retain the existing precomputed/error/content precedence exactly. A
  // server-precomputed diagnostic is still diagnostic text, not authored prose.
  const precomputed: string = message?.text || "";
  if (precomputed && !/^(\[tool call: [^\]]+\]\n?)+$/.test(precomputed.trim())) {
    const authored = textFromRawContent(message?.raw?.content || message?.content);
    if (authored && precomputed === authored) return { text: precomputed, origin: "precomputed" };
    try {
      const error = errorFromRaw(message);
      if (error.text && (precomputed === error.text || typeof error.reason === "string" && precomputed === error.reason)) return { text: precomputed, origin: "error", errorReason: error.reason };
    } catch { /* Malformed metadata must not change a previously valid precomputed selection. */ }
    return { text: precomputed, origin: "precomputed" };
  }
  const text = textFromRawContent(message?.raw?.content || message?.content);
  const error = errorFromRaw(message);
  const stopReason = stopReasonTextFromRaw(message);
  if (error.text) return { text: error.text, origin: "error", errorReason: error.reason };
  if (text && stopReason) return { text: `${text}\n\n${stopReason}`, origin: "content" };
  return { text: text || stopReason || "", origin: text ? "content" : stopReason ? "stopReason" : "empty" };
}

export function messageTextWithOrigin(message: any): MessageTextSelection {
  // A deliberate Stop keeps only authored text; diagnostics remain in the raw SDK record.
  if (message?.role === "assistant" && message.stopped) {
    return { text: textFromRawContent(message.raw?.content ?? message.content ?? message.text), origin: "content" };
  }
  const selected = selectMessageText(message);
  // A precomputed DTO may already contain the generated stop suffix. Recover
  // its origin before any tail/text cap, without changing trusted full text.
  const reason = String(message?.raw?.stopReason || message?.stopReason || "").trim();
  const suffix = stopReasonTextFromRaw(message);
  const authored = textFromRawContent(message?.raw?.content || message?.content);
  if (suffix && selected.origin !== "error" && (selected.text === suffix || selected.text === `${authored}\n\n${suffix}`)) {
    const safeSuffix = reason === "length" || reason === "aborted" ? suffix : "Response stopped unexpectedly.";
    return { ...selected, publicText: authored ? `${authored}\n\n${safeSuffix}` : safeSuffix };
  }
  return selected;
}
export function messageText(message: any): string { return messageTextWithOrigin(message).text; }
