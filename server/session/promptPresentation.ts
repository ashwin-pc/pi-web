import { createHash } from "node:crypto";
import type { MessageDto } from "./dto.js";
import { CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT } from "../shared/customMessageReports.js";

export interface PromptPresentationInput { label: string; body: string }
export type TrustedPromptPresentation = PromptPresentationInput & { sourceSessionId: string };
export type PromptPresentation = TrustedPromptPresentation & { layout: "brief"; preview: string };
/** Host UI metadata only: never appended to SDK history or accepted in browser PATCH. */
export interface PromptPresentationRecord {
  sessionId: string;
  entryId: string;
  promptHash: string;
  excerptStart: number;
  excerptEnd: number;
  label: string;
  sourceSessionId: string;
}
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const validId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(value);
export function parsePromptPresentation(value: unknown): PromptPresentationInput | undefined {
  const v = object(value);
  if (!v || Object.keys(v).some(key => !["label", "body"].includes(key)) || typeof v.label !== "string" || !v.label.trim() || v.label.length > 80 || typeof v.body !== "string" || !v.body.trim() || v.body.length > 100000) return;
  return { label: v.label, body: v.body };
}
export function parsePromptPresentationRecord(value: unknown): PromptPresentationRecord | undefined {
  const v = object(value);
  if (!v || !validId(v.sessionId) || !validId(v.entryId) || !validId(v.sourceSessionId) ||
    typeof v.promptHash !== "string" || !/^[a-f0-9]{64}$/.test(v.promptHash) ||
    typeof v.label !== "string" || !v.label.trim() || v.label.length > 80 ||
    typeof v.excerptStart !== "number" || typeof v.excerptEnd !== "number" ||
    !Number.isSafeInteger(v.excerptStart) || !Number.isSafeInteger(v.excerptEnd) ||
    v.excerptStart < 0 || v.excerptEnd <= v.excerptStart || v.excerptEnd - v.excerptStart > 100000) return;
  return { sessionId: v.sessionId, entryId: v.entryId, sourceSessionId: v.sourceSessionId, promptHash: v.promptHash, label: v.label, excerptStart: v.excerptStart, excerptEnd: v.excerptEnd };
}
// Hash JS code units losslessly, including unpaired surrogates in JSON strings.
export const promptHash = (text: string) => createHash("sha256").update(text, "utf16le").digest("hex");
function view(text: string, descriptor: Pick<PromptPresentationRecord, "excerptStart" | "excerptEnd" | "label" | "sourceSessionId">): PromptPresentation {
  const body = text.slice(descriptor.excerptStart, descriptor.excerptEnd);
  return { layout: "brief", label: descriptor.label, body, preview: body.replace(/\s+/g, " ").trim().slice(0, 320), sourceSessionId: descriptor.sourceSessionId };
}
export function preparePromptPresentation(text: string, input: TrustedPromptPresentation) {
  const excerptStart = text.indexOf(input.body);
  if (!parsePromptPresentation({ label: input.label, body: input.body }) || !validId(input.sourceSessionId) || excerptStart < 0) return;
  const descriptor = { promptHash: promptHash(text), excerptStart, excerptEnd: excerptStart + input.body.length, label: input.label, sourceSessionId: input.sourceSessionId };
  return { descriptor, presentation: view(text, descriptor) };
}
function userText(message: unknown): string | undefined {
  const m = object(message);
  if (m?.role !== "user") return;
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content) && m.content.every(part => object(part)?.type === "text" && typeof object(part)?.text === "string")) return m.content.map(part => object(part)!.text).join("\n");
}
export const promptMessageHash = (message: unknown): string | undefined => { const text = userText(message); return text === undefined ? undefined : promptHash(text); };
export function decoratePromptMessages(messages: MessageDto[], sessionId: string, records: readonly PromptPresentationRecord[]): MessageDto[] {
  const byId = new Map(records.filter(record => record.sessionId === sessionId).map(record => [record.entryId, record]));
  return messages.map(message => {
    if (message.role !== "user") return message;
    const record = byId.get(message.entryId || "");
    const text = userText(message.raw);
    if (!record || text === undefined || text.length > CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT || record.excerptEnd > text.length || promptHash(text) !== record.promptHash) return message;
    return { ...message, presentation: view(text, record) };
  });
}

/** Public SDK prompts have no invocation ID. Match one immediate host operation;
 * host-observed overlap, queueing, transformed/handled input and completion fail
 * closed. Trusted code submitting directly to the SDK is outside this guard. */
export class PromptPresentationOperation {
  private readonly operations = new Set<symbol>();
  private pending?: { text: string; prepared: NonNullable<ReturnType<typeof preparePromptPresentation>> };
  begin(text: string, prepared: ReturnType<typeof preparePromptPresentation>, busy: boolean): () => void {
    const overlapping = this.operations.size > 0;
    const operation = Symbol();
    this.operations.add(operation);
    const candidate = prepared && !busy && !overlapping ? { text, prepared } : undefined;
    this.pending = candidate;
    return () => { this.operations.delete(operation); if (this.pending === candidate) this.pending = undefined; };
  }
  clear() { this.pending = undefined; }
  take(message: unknown) {
    if (object(message)?.role !== "user") return;
    const pending = this.pending;
    this.clear();
    // Rendering support is separate from validation: long valid prompts still run.
    return pending && pending.text.length <= CUSTOM_MESSAGE_TECHNICAL_TEXT_LIMIT && userText(message) === pending.text ? pending.prepared : undefined;
  }
}
