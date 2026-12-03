import { attachmentFence, serializeAttachmentMarkup, type FileMessageAttachment } from "../../server/shared/attachments.js";
export const attachmentPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
export const attachmentReport = "# Artifact report\n\nThis **markdown** artifact renders inline.\n\n[Self reference](/api/artifacts/report.md)\n\n[Open HTML](/api/artifacts/preview.html)\n\n[External docs](https://example.com/)\n\n```ts\nconst preview = true;\n```\n";
export const attachmentReportInput = "show markdown artifact";
export const attachmentReportOutput = "Here is a markdown artifact:\n\n[Artifact report](/api/artifacts/report.md)";
export const attachmentPlans = Object.freeze({
  attachmentApiInvalidPng: Object.freeze({ input: "describe this", name: "tiny.png", mime: "image/png", bytes: "invalid" as const, requests: 1, title: false }),
  attachmentPreviewHi: Object.freeze({ input: "Hi", name: "session-photo.png", mime: "image/png", bytes: "png" as const, requests: 2, title: false }),
  attachmentPreviewPhoto: Object.freeze({ input: "photo and report", name: "session-photo.png", mime: "image/png", bytes: "png" as const, requests: 2, title: false }),
  attachmentDrop: Object.freeze({ input: "summarize this", name: "dropped.txt", mime: "text/plain", bytes: "notes" as const, requests: 1, title: true }),
  attachmentCorrelation: Object.freeze({ input: "slow image correlation", name: "tiny.png", mime: "image/png", bytes: "png" as const, requests: 1, title: true }),
  attachmentOnly: Object.freeze({ input: "Please review the attached file.", name: "tiny.png", mime: "image/png", bytes: "png" as const, requests: 1, title: true }),
  attachmentNavigation: Object.freeze({ input: "photo and report", name: "session-photo.png", mime: "image/png", bytes: "png" as const, requests: 2, title: true }),
});
export type AttachmentScenario = keyof typeof attachmentPlans;
export type AttachmentBrowserScenario = Exclude<AttachmentScenario, "attachmentApiInvalidPng">;
export function isAttachmentScenario(value: unknown): value is AttachmentScenario { return typeof value === "string" && Object.hasOwn(attachmentPlans, value); }
export function attachmentBytes(scenario: AttachmentScenario): Buffer {
  if (!isAttachmentScenario(scenario)) throw new Error("Unknown finite attachment profile");
  const kind = attachmentPlans[scenario].bytes;
  return kind === "png" ? Buffer.from(attachmentPngBase64, "base64") : Buffer.from(kind === "invalid" ? "png" : "notes");
}
function object(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
/** Exact target workspace, not suffix-only admission. No binary/contentUrl enters SDK markup. */
export function assertAttachmentDescriptor(scenario: AttachmentScenario, workspace: string, value: unknown): asserts value is FileMessageAttachment {
  if (!isAttachmentScenario(scenario) || !object(value)) throw new Error("Invalid finite attachment descriptor");
  const plan = attachmentPlans[scenario];
  if (value.type !== "file" || typeof value.id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.id)
    || value.name !== plan.name || value.mediaType !== plan.mime || value.bytes !== attachmentBytes(scenario).length
    || value.path !== `${workspace}/.pi/web/attachments/${value.id}/${plan.name}`
    || value.contentUrl !== `/api/attachments/${value.id}/${plan.name}`
    || Object.keys(value).sort().join(",") !== "bytes,contentUrl,id,mediaType,name,path,type") throw new Error("Foreign or noncanonical attachment descriptor");
}
export function attachmentInput(scenario: AttachmentScenario, file: FileMessageAttachment): string {
  return serializeAttachmentMarkup(attachmentPlans[scenario].input, [file]);
}
export function parseAttachmentInput(scenario: AttachmentScenario, workspace: string, text: string): FileMessageAttachment {
  if (!isAttachmentScenario(scenario) || text.length > 4096) throw new Error("Finite attachment input bound");
  const prefix = `${attachmentPlans[scenario].input}\n\n${attachmentFence}\n`;
  if (!text.startsWith(prefix) || !text.endsWith("\n~~~")) throw new Error("Wrong finite attachment input");
  const parsed: unknown = JSON.parse(text.slice(prefix.length, -4));
  if (!object(parsed) || parsed.version !== 2 || !Array.isArray(parsed.attachments) || parsed.attachments.length !== 1 || !object(parsed.attachments[0])) throw new Error("Wrong finite attachment envelope");
  const stored = parsed.attachments[0];
  if (Object.keys(stored).sort().join(",") !== "bytes,id,mediaType,name,path,type") throw new Error("Inline or extra attachment fields refused");
  const file = { ...stored, contentUrl: `/api/attachments/${String(stored.id)}/${String(stored.name)}` };
  assertAttachmentDescriptor(scenario, workspace, file);
  if (text !== attachmentInput(scenario, file)) throw new Error("Noncanonical pointer input");
  return Object.freeze(file);
}
export function assertAttachmentAdmission(scenario: AttachmentScenario, request: number, mode: unknown, idle: boolean, busy: boolean, priorDone: boolean): void {
  if (!isAttachmentScenario(scenario) || (request !== 1 && request !== 2) || request > attachmentPlans[scenario].requests
    || (request === 1 ? mode !== undefined || !idle || busy : mode === undefined ? !idle || busy || !priorDone : mode !== "steer" || idle)) throw new Error("Finite pointer input/queue mode refused");
}
export interface AttachmentFileIdentity { readonly dev: number; readonly ino: number; readonly uid: number; readonly size: number; readonly sha256: string; readonly directoryDev: number; readonly directoryIno: number }
export interface AttachmentInputReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly request: number; readonly text: string; readonly mode: "idle" | "steer"; readonly file?: FileMessageAttachment; readonly physical?: AttachmentFileIdentity }
