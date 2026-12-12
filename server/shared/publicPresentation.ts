import type { MessagePresentation } from "./transcriptPresentation.js";
import type { CustomMessageReportData } from "./customMessageReports.js";
import type { SessionRef } from "./sessionRefs.js";
import { publicFailureReason } from "./publicFailure.js";
export function redactEmbeddedMedia(value: string) {
  let open = false;
  const text = value.replace(/\bdata:[^\s)>"']*/gi, (match, offset, source) => {
    if (offset + match.length === source.length) open = true;
    return "[embedded media omitted]";
  });
  return { text, open };
}
/** Public metadata is sanitized before its own bounds, never raw-fallbacked. */
export function publicMetadataText(value: string, limit: number, visible: (text: string) => string = text => text) {
  return visible(redactEmbeddedMedia(value).text).slice(0, limit);
}
export function publicMetadataId(value: unknown, limit = 96) {
  return typeof value === "string" && value.length <= limit && /^[A-Za-z0-9._:-]+$/.test(value) && !/data:/i.test(value) ? value : undefined;
}
/** Provider tool identities are opaque (Pi uses call|item and 400+ chars).
 * Preserve supported identities losslessly, never truncate into collisions. */
export function publicToolId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value) && redactEmbeddedMedia(value).text === value ? value : undefined;
}
export type RuntimePresentation = { title: string; subtitle: string; technicalDetails?: string; status?: "running" | "success" | "error" };
/** Public summaries are deliberately not a replacement for trusted MessageDto source data. */
export type PublicPresentation =
  | { kind: "prose"; role: "user" | "system"; extraClass: string; text?: string }
  | { kind: "custom"; report: CustomMessageReportData; error: boolean }
  | ({ kind: "runtime-error" } & RuntimePresentation);
export function boundedRefs(refs: readonly SessionRef[], visible: (text: string) => string): SessionRef[] {
  return refs.filter(ref => publicMetadataId(ref.sessionId, 100)).slice(0, 8).map(ref => ({ sessionId: publicMetadataId(ref.sessionId, 100)!, ...(ref.name ? { name: publicMetadataText(ref.name, 60, visible) } : {}), ...(ref.status ? { status: publicMetadataText(ref.status, 24, visible) } : {}) }));
}
/** Single runtime-status public boundary, including live retry backoff text. */
export function publicRuntimePresentation(value: RuntimePresentation, visible: (text: string) => string): RuntimePresentation {
  return { title: publicMetadataText(value.title, 80, visible), subtitle: publicMetadataText(value.subtitle, 1024, visible), ...(value.technicalDetails ? { technicalDetails: visible(value.technicalDetails).slice(-1024) } : {}), ...(value.status === "running" || value.status === "success" || value.status === "error" ? { status: value.status } : {}) };
}
export function publicToolErrorPresentation(value: { title: string; subtitle: string; publicSummary: boolean }, visible: (text: string) => string): { title: string; subtitle: string } {
  // All diagnostic payload policy is centralized before header bounds/serialization.
  const header = publicRuntimePresentation({ title: value.publicSummary ? publicFailureReason(value.title, value.title, "Tool failed") : "Tool failed", subtitle: value.publicSummary ? value.subtitle ? publicFailureReason(value.subtitle, value.subtitle, "Details omitted") : "" : "Details omitted" }, visible);
  return { title: header.title, subtitle: header.subtitle };
}
export function publicToolMetadata(plan: Extract<MessagePresentation, { kind: "tool" }>, visible: (text: string) => string) {
  return { ...(plan.errorPresentation ? publicToolErrorPresentation(plan.errorPresentation, visible) : {}), ...(plan.refs.length ? { refs: boundedRefs(plan.refs, visible) } : {}) };
}
/** Serialize only allowlisted, bounded display decisions AFTER classification. */
export function publicPresentation(plan: MessagePresentation, visible: (text: string) => string): PublicPresentation | undefined {
  const fallback = plan.publicText !== undefined ? visible(plan.publicText).slice(-1024) : plan.errorFallback !== undefined ? visible(publicFailureReason(plan.errorFallback)).slice(-1024) : undefined;
  if (plan.kind === "prose") return { kind: "prose", role: plan.role, extraClass: plan.extraClass, ...(fallback !== undefined ? { text: fallback } : {}) };
  if (plan.kind === "runtime-error") return { kind: "runtime-error", ...publicRuntimePresentation({ title: plan.title, subtitle: publicFailureReason(plan.rawReason ?? plan.subtitle, plan.subtitle), status: "error" }, visible) }; // Raw provider details stay private.
  if (plan.kind === "custom" && plan.report) {
    const data = plan.report;
    const refs = boundedRefs(data.refs, visible);
    return { kind: "custom", error: data.error, report: { customType: publicMetadataText(data.customType, 96, visible), text: fallback ?? visible(data.text).slice(-1024), label: publicMetadataText(data.label, 80, visible), ...(data.layout === "brief" ? { layout: "brief" as const } : {}), ...(data.badge ? { badge: publicMetadataText(data.badge, 32, visible) } : {}), preview: fallback ?? publicMetadataText(data.preview, 320, visible), tone: data.tone, refs, error: data.error } };
  }
}
