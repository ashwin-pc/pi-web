import { assistantErrorStatusCode, normalizeAssistantError } from "./transcriptContent.js";
import { terminalFailurePresentation, type AssistantFailureInfo } from "./runtimePresentation.js";
import type { RuntimePresentation } from "./publicPresentation.js";

export const omittedAssistantFailure = "Assistant error (details omitted)";
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const prose = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim()) && !/[{}\[\]"\\]/.test(value);
const opaqueUri = (text: string) => /\b(?:data|https?):|\b[a-z][a-z0-9+.-]*:\/\//i.test(text);

/**
 * This is a public allowlist, not a secret-key redactor. Unknown objects, JSON
 * primitives/arrays, opaque URIs and partial structured payloads never become display text.
 * Only fixed HTTP labels, known human-message fields and plain prose survive.
 */
export function publicFailureReason(raw: unknown, normalized = "", omitted = omittedAssistantFailure): string {
  const structured = (value: unknown): string => {
    const object = record(value); if (!object) return omitted;
    const error = record(object.error);
    const message = error?.message ?? error?.type ?? object.message ?? object.detail ?? object.error_description;
    return prose(message) && message.length <= 16 * 1024 && !opaqueUri(message) ? `Error: ${message.trim()}` : omitted;
  };
  if (raw && typeof raw === "object") return raw instanceof Error ? publicFailureReason(raw.message, normalized, omitted) : structured(raw);
  const text = typeof raw === "string" ? raw.trim() : raw === undefined || raw === null ? "" : String(raw);
  if (!text) return normalized ? publicFailureReason(normalized, "", omitted) : omitted;
  const candidate = text.replace(/^(?:Codex error|Error):\s*/i, "").trim();
  // Preserve finite, generated status labels, never a provider-controlled prefix.
  const status = assistantErrorStatusCode(candidate);
  if (status) return normalizeAssistantError(status);
  if (candidate.length > 16 * 1024) return omitted;
  try { return structured(JSON.parse(candidate)); }
  catch { /* Human prose must be unambiguously non-structured. */ }
  if (!prose(candidate) || opaqueUri(candidate)) return omitted;
  const preferred = normalized || normalizeAssistantError(text) || text;
  if (preferred.length > 16 * 1024 || !prose(preferred) || opaqueUri(preferred)) return omitted;
  try { JSON.parse(preferred); return omitted; } catch { return preferred; }
}

/** Safe fields go through the same retry/terminal formatters as trusted fields. */
export function publicFailureInfo(info: AssistantFailureInfo): AssistantFailureInfo {
  return {
    text: publicFailureReason(info.raw ?? info.text, info.text),
    ...(info.attempt !== undefined ? { attempt: info.attempt } : {}),
    ...(info.maxAttempts !== undefined ? { maxAttempts: info.maxAttempts } : {}),
    ...(info.attempts !== undefined ? { attempts: info.attempts } : {}),
    ...(info.delayMs !== undefined ? { delayMs: info.delayMs } : {}),
  };
}

/** Classify the original reason, but serialize only safe text and generated recovery copy.
 * Raw diagnostics and trusted-card disclosure fields never cross this public boundary.
 */
export function publicTerminalFailurePresentation(info: AssistantFailureInfo): RuntimePresentation {
  const safe = publicFailureInfo(info);
  const card = terminalFailurePresentation({ ...safe, raw: info.raw, body: "" });
  return {
    title: card.title, subtitle: card.subtitle,
    ...(card.technicalDetails ? { technicalDetails: card.technicalDetails } : {}),
    status: "error",
  };
}
