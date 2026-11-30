import type { MessagePresentation } from "./transcriptPresentation.js";
import type { CustomMessageReportData } from "./customMessageReports.js";
import type { SessionRef } from "./sessionRefs.js";
import { publicFailureReason } from "./publicFailure.js";
export type RuntimePresentation = { title: string; subtitle: string; technicalDetails?: string; status?: "running" | "success" | "error" };
/** Public summaries are deliberately not a replacement for trusted MessageDto source data. */
export type PublicPresentation =
  | { kind: "prose"; role: "user" | "system"; extraClass: string; text?: string }
  | { kind: "custom"; report: CustomMessageReportData; error: boolean }
  | ({ kind: "runtime-error" } & RuntimePresentation);
export function boundedRefs(refs: readonly SessionRef[], visible: (text: string) => string): SessionRef[] {
  return refs.slice(0, 8).map(ref => ({ sessionId: ref.sessionId, ...(ref.name ? { name: visible(ref.name).slice(0, 60) } : {}), ...(ref.status ? { status: visible(ref.status).slice(0, 24) } : {}) }));
}
/** Single runtime-status public boundary, including live retry backoff text. */
export function publicRuntimePresentation(value: RuntimePresentation, visible: (text: string) => string): RuntimePresentation {
  return { title: visible(value.title).slice(0, 80), subtitle: visible(value.subtitle).slice(-1024), ...(value.technicalDetails ? { technicalDetails: visible(value.technicalDetails).slice(-1024) } : {}), ...(value.status === "running" || value.status === "success" || value.status === "error" ? { status: value.status } : {}) };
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
  const fallback = plan.errorFallback !== undefined ? visible(publicFailureReason(plan.errorFallback)).slice(-1024) : undefined;
  if (plan.kind === "prose") return { kind: "prose", role: plan.role, extraClass: plan.extraClass, ...(fallback !== undefined ? { text: fallback } : {}) };
  if (plan.kind === "runtime-error") return { kind: "runtime-error", ...publicRuntimePresentation({ title: plan.title, subtitle: publicFailureReason(plan.rawReason ?? plan.subtitle, plan.subtitle), status: "error" }, visible) }; // Raw provider details stay private.
  if (plan.kind === "custom" && plan.report) {
    const data = plan.report;
    const refs = boundedRefs(data.refs, visible);
    return { kind: "custom", error: data.error, report: { customType: visible(data.customType).slice(0, 96), text: fallback ?? visible(data.text).slice(-1024), label: visible(data.label).slice(0, 80), preview: fallback ?? visible(data.preview).slice(0, 320), tone: data.tone, refs, error: data.error } };
  }
}
