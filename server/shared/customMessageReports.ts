import { sessionRefsFromDetails, type SessionRef } from "./sessionRefs.js";
export type CustomMessageReportInput = { text?: string; customType?: string; details?: unknown; isError?: boolean; raw?: unknown };
export type CustomMessageReportTone = "neutral" | "accent" | "warning" | "danger";
export type CustomMessageReportData = { text: string; customType: string; label: string; badge?: string; layout?: "brief"; technical?: string; preview: string; tone: CustomMessageReportTone; refs: SessionRef[]; error: boolean };
export const CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT = 100_000;
const tones = new Set<CustomMessageReportTone>(["neutral", "accent", "warning", "danger"]);
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : undefined;
}
function cleanPreview(value: string): string {
  return value.replace(/^\s{0,3}(?:#{1,6}|>|[-+*])\s+/gm, "").replace(/!?(?:\[([^\]]+)\])\([^\s)]+(?:\s+"[^"]*")?\)/g, "$1").replace(/(`{1,3}|\*\*|__|~~)/g, "").replace(/\s+/g, " ").trim().slice(0, 320);
}
function typeLabel(type: string): string {
  const label = (type || "notification").replace(/[-_]+/g, " ").trim();
  return label.charAt(0).toUpperCase() + label.slice(1);
}
/** Trusted classification input; callers serialize only the bounded public presentation, never details. */
export function customMessageReportData(message: CustomMessageReportInput): CustomMessageReportData | undefined {
  const originalText = String(message.text || "").trim();
  const raw = isRecord(message.raw) ? message.raw : {};
  const customType = message.customType || (typeof raw.customType === "string" ? raw.customType : "");
  const details = message.details ?? raw.details;
  const refs = sessionRefsFromDetails(details);
  if (!originalText && !refs.length) return undefined;
  const candidate = isRecord(details) && isRecord(details.presentation) ? details.presentation : undefined;
  const presentation = candidate?.kind === "expandable-report" ? candidate : undefined;
  // Presentation affects only the browser/read-only view, never SDK context
  // or the attributed text returned by reference tools.
  const text = typeof presentation?.body === "string" && presentation.body.trim() ? presentation.body.slice(0, 100_000) : originalText;
  const label = cleanText(presentation?.label, 80) || typeLabel(customType);
  const preview = cleanText(presentation?.preview, 320) || cleanPreview(text);
  const requestedTone = presentation?.tone;
  const tone = typeof requestedTone === "string" && tones.has(requestedTone as CustomMessageReportTone) ? requestedTone as CustomMessageReportTone : "neutral";
  const badge = cleanText(presentation?.badge, 32);
  const brief = presentation?.layout === "brief";
  const technical = brief && text !== originalText ? originalText.slice(0, CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT) + (originalText.length > CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT ? "\n[Technical text truncated]" : "") : undefined;
  return { text, customType, label, ...(badge ? { badge } : {}), ...(brief ? { layout: "brief" as const } : {}), ...(technical ? { technical } : {}), preview, tone, refs, error: Boolean(message.isError || raw.isError || tone === "danger" || refs.some(ref => ref.status === "error")) };
}

/** Only an explicit server-bound annotation opts a user DTO into report UI.
 * Text prefixes and arbitrary raw SDK properties never authorize this view. */
export function promptMessageReportData(message: { role?: unknown; text?: string; presentation?: unknown }): CustomMessageReportData | undefined {
  if (message.role !== "user" || !isRecord(message.presentation) || typeof message.text !== "string" || message.text.length > CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT) return;
  const presentation = message.presentation;
  if (presentation.layout !== "brief" || typeof presentation.sourceSessionId !== "string" ||
    typeof presentation.label !== "string" || !presentation.label.trim() || presentation.label.length > 80 ||
    typeof presentation.body !== "string" || !presentation.body.trim() || presentation.body.length > 100_000 ||
    typeof presentation.preview !== "string" || presentation.preview.length > 320) return;
  const refs = sessionRefsFromDetails({ sessionRefs: [{ sessionId: presentation.sourceSessionId }] });
  if (refs.length !== 1) return;
  return customMessageReportData({ text: message.text, customType: "prompt-presentation", details: {
    sessionRefs: refs, presentation: { ...presentation, kind: "expandable-report" },
  } });
}
