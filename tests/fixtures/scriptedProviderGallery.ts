import type { TranscriptContext } from "@earendil-works/pi-ai";
import type { FileMessageAttachment } from "../../server/shared/attachments.js";
import { imageArtifactPlan, reportArtifactPlan, htmlArtifactPlan, assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { attachmentPngBase64 } from "./scriptedProviderAttachments.js";

export const galleryPlans = Object.freeze({
  galleryComposer: Object.freeze({ input: imageArtifactPlan.input, secondInput: reportArtifactPlan.input, final: imageArtifactPlan.final, secondFinal: reportArtifactPlan.final }),
  galleryRetainedHtml: Object.freeze({ input: htmlArtifactPlan.input, secondInput: imageArtifactPlan.input, final: htmlArtifactPlan.final, secondFinal: imageArtifactPlan.final }),
  galleryPanning: Object.freeze({ input: imageArtifactPlan.input, secondInput: "show video artifact", final: imageArtifactPlan.final, secondFinal: "Here is a video artifact:\n\n[e2e-video-artifact.webm](/api/artifacts/e2e-video-artifact.webm)" }),
});
export type GalleryScenario = keyof typeof galleryPlans;
export type GalleryReply = "first" | "combined" | "second";
export function isGalleryScenario(value: unknown): value is GalleryScenario { return typeof value === "string" && Object.hasOwn(galleryPlans, value); }
export interface GalleryInputReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly sequence: number; readonly text: string; readonly source: "interactive"; readonly mode: "idle" | "steer" }
export interface GalleryReplyReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly request: number; readonly kind: GalleryReply }
export function galleryInput(scenario: GalleryScenario, sequence: number): string {
  if (!isGalleryScenario(scenario) || sequence !== 1 && sequence !== 2) throw new Error("Finite gallery input bound");
  return sequence === 1 ? galleryPlans[scenario].input : galleryPlans[scenario].secondInput;
}
export function galleryReplyText(scenario: GalleryScenario, kind: GalleryReply): string {
  if (!isGalleryScenario(scenario) || !["first", "combined", "second"].includes(kind)) throw new Error("Finite gallery reply refused");
  const plan = galleryPlans[scenario];
  return kind === "first" ? plan.final : kind === "second" ? plan.secondFinal : `${plan.final}\n\n${plan.secondFinal}`;
}
export function assertGalleryAdmission(scenario: GalleryScenario, sequence: number, text: string, source: string, mode: unknown, idle: boolean, busy: boolean, priorDone: boolean): void {
  if (text !== galleryInput(scenario, sequence) || source !== "interactive"
    || (sequence === 1 ? mode !== undefined || !idle || busy : mode === undefined ? !idle || busy || !priorDone : mode !== "steer" || idle)) throw new Error("Gallery actual interactive/steer admission refused");
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function user(value: unknown, text: string): boolean {
  return object(value) && value.role === "user" && (value.content === text || JSON.stringify(value.content) === JSON.stringify([{ type: "text", text }]));
}
export function assertGalleryAssistant(value: unknown, scenario: GalleryScenario, kind: GalleryReply, identity: { provider: string; model: string; api: string }): void {
  if (!object(value) || value.role !== "assistant" || value.provider !== identity.provider || value.model !== identity.model || value.api !== identity.api
    || value.stopReason !== "stop" || JSON.stringify(value.content) !== JSON.stringify([{ type: "text", text: galleryReplyText(scenario, kind) }])) throw new Error("Gallery actual final-only assistant source refused");
}
/** Only the two Parent-approved natural lineages. No synthetic seed/first assistant. */
export function galleryContextReply(messages: TranscriptContext["messages"], scenario: GalleryScenario, request: number, admissions: readonly GalleryInputReceipt[], identity: { provider: string; model: string; api: string }): GalleryReply {
  if (!isGalleryScenario(scenario) || request !== 1 && request !== 2 || admissions.length < 1 || admissions.length > 2) throw new Error("Gallery callback/admission bound");
  admissions.forEach((entry, index) => {
    if (entry.sequence !== index + 1 || entry.text !== galleryInput(scenario, index + 1) || entry.source !== "interactive" || (index === 0 ? entry.mode !== "idle" : entry.mode !== "idle" && entry.mode !== "steer")) throw new Error("Gallery input lineage refused");
  });
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system");
  if (!user(turns[0], galleryInput(scenario, 1))) throw new Error("Gallery first user missing or has attachments");
  if (request === 1 && turns.length === 1) return "first";
  if (request === 1 && turns.length === 2 && admissions.length === 2 && admissions[1]!.mode === "steer" && user(turns[1], galleryInput(scenario, 2))) return "combined";
  if (request === 2 && turns.length === 3 && admissions.length === 2 && user(turns[2], galleryInput(scenario, 2))) {
    assertGalleryAssistant(turns[1], scenario, "first", identity); return "second";
  }
  throw new Error("Unapproved natural gallery context shape");
}
export function assertGalleryResources(scenario: GalleryScenario, resources: readonly string[]): void {
  if (!isGalleryScenario(scenario) || resources.length < 1 || resources.length > 8 || !resources.includes("png")
    || resources.some(item => item !== "png" && (scenario === "galleryComposer" ? item !== "report" : scenario === "galleryRetainedHtml" ? item !== "html-fetch" && item !== "html-document" : true))
    || scenario === "galleryComposer" && !resources.includes("report") || scenario === "galleryRetainedHtml" && !resources.includes("html-fetch")) throw new Error("Gallery full native resource membership refused");
}
/** Include encoded same-file aliases for refusal, not silent counter omission. */
export function retainedHtmlPathCandidate(pathname: string): boolean {
  try { return decodeURIComponent(pathname).includes("/preview.html"); } catch { return pathname.includes("/preview.html"); }
}
/** Exact native request routes, not a completed-document or body proof. */
export function retainedHtmlRequestKind(origin: string, sessionId: string, url: string, method: string, resourceType: string): "fetch" | "document" {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId) || method !== "GET"
    || (url !== `${origin}/api/session-artifacts/${encodeURIComponent(sessionId)}/preview.html` && url !== `${origin}/api/artifacts/preview.html`)
    || resourceType !== "fetch" && resourceType !== "document") throw new Error("Retained HTML native request route/type refused");
  return resourceType;
}
export function assertRetainedHtmlCheckpoint(before: number, after: number): void {
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after) || before <= 0 || after !== before) throw new Error("Retained HTML actual-route no-reload evidence refused");
}
export function galleryUploadBytes(): Buffer { return Buffer.from(attachmentPngBase64, "base64"); }
/** Upload remains UNSENT; this descriptor is never SDK prompt markup. */
export function assertGalleryUpload(workspace: string, value: unknown): asserts value is FileMessageAttachment {
  if (!object(value) || value.type !== "file" || typeof value.id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.id)
    || value.name !== "composer.png" || value.mediaType !== "image/png" || value.bytes !== galleryUploadBytes().length
    || value.path !== `${workspace}/.pi/web/attachments/${value.id}/composer.png` || value.contentUrl !== `/api/attachments/${value.id}/composer.png`
    || Object.keys(value).sort().join(",") !== "bytes,contentUrl,id,mediaType,name,path,type") throw new Error("Gallery composer upload descriptor refused");
}
