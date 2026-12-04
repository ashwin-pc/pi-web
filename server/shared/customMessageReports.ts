import { sessionRefsFromDetails, type SessionRef } from "./sessionRefs.js";
export type CustomMessageReportInput = { text?: string; customType?: string; details?: unknown; isError?: boolean; raw?: unknown };
export type CustomMessageReportTone = "neutral" | "accent" | "warning" | "danger";
export type CustomMessageReportData = { text: string; customType: string; label: string; badge?: string; preview: string; tone: CustomMessageReportTone; refs: SessionRef[]; error: boolean };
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
  return { text, customType, label, ...(badge ? { badge } : {}), preview, tone, refs, error: Boolean(message.isError || raw.isError || tone === "danger" || refs.some(ref => ref.status === "error")) };
}
