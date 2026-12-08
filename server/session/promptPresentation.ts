import type { PiWebSession } from "../types.js";

export const PROMPT_PRESENTATION_TYPE = "pi-web:prompt-presentation";
export interface PromptPresentationInput {
  id: string;
  layout: "brief";
  label: string;
  preview: string;
  body: string;
}
export type PromptPresentation = Omit<PromptPresentationInput, "id"> & { sourceSessionId: string };
export type TrustedPromptPresentation = PromptPresentationInput & { sourceSessionId: string };
// appendCustomEntry may update the in-memory tree before its disk write throws.
// Reject those exact data objects too; WeakSet adds no retained session lifetime.
const failedAnnotations = new WeakSet<object>();
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
export function parsePromptPresentation(value: unknown): PromptPresentationInput | undefined {
  const v = object(value);
  if (!v || Object.keys(v).some(key => !["id", "layout", "label", "preview", "body"].includes(key)) ||
    typeof v.id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v.id) || v.layout !== "brief" ||
    typeof v.label !== "string" || !v.label.trim() || v.label.length > 80 ||
    typeof v.preview !== "string" || v.preview.length > 320 || typeof v.body !== "string" || v.body.length > 100000) return;
  return { id: v.id, layout: "brief", label: v.label, preview: v.preview, body: v.body };
}
export function isPromptPresentationEntry(value: unknown): boolean {
  const v = object(value);
  return v?.type === "custom" && v.customType === PROMPT_PRESENTATION_TYPE;
}
/** Only explicit state entries can decorate a user DTO. Never read SDK user properties. */
export function promptPresentations(branch: unknown[]): Map<string, PromptPresentation> {
  const result = new Map<string, PromptPresentation>();
  const duplicates = new Set<string>();
  const entries = new Map(branch.map(value => { const v = object(value); return [v?.id, v] as const; }));
  for (const entry of branch) {
    if (!isPromptPresentationEntry(entry)) continue;
    const data = object(object(entry)?.data);
    if (!data || failedAnnotations.has(data) || data.version !== 1 || typeof data.targetEntryId !== "string" || typeof data.sourceSessionId !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(data.sourceSessionId)) continue;
    const parsed = parsePromptPresentation(data.presentation);
    const target = entries.get(data.targetEntryId);
    if (!parsed || target?.type !== "message" || object(target.message)?.role !== "user") continue;
    if (result.has(data.targetEntryId)) duplicates.add(data.targetEntryId);
    const { id: _id, ...view } = parsed;
    result.set(data.targetEntryId, { ...view, sourceSessionId: data.sourceSessionId });
  }
  for (const id of duplicates) result.delete(id);
  return result;
}

/** Best-effort first-prompt annotation. Concurrency invalidates, never FIFO-matches.
 * The public SDK supplies no invocation ID; transformed/handled inputs fall back.
 * No record survives completion, cancellation or the bounded annotation window. */
export class PromptPresentationBinding {
  private pending?: { text: string; presentation: TrustedPromptPresentation; timer: ReturnType<typeof setTimeout> };
  private readonly operations = new Set<symbol>();
  begin(session: PiWebSession, text: string, presentation?: TrustedPromptPresentation): () => void {
    const overlapping = this.operations.size > 0;
    const operation = Symbol();
    this.operations.add(operation);
    this.clear();
    let candidate: typeof this.pending;
    const finish = () => {
      this.operations.delete(operation);
      if (candidate && this.pending === candidate) this.clear();
    };
    const manager = session.sessionManager;
    if (overlapping || !presentation || session.isStreaming || session.isCompacting || !manager.appendCustomEntry ||
      !manager.getBranch || !manager.getLeafId || !manager.branch || !manager.resetLeaf ||
      manager.getBranch().some(value => { const entry = object(value); return entry?.type === "message" && object(entry.message)?.role === "user"; }) ||
      !text.includes(presentation.id)) return finish;
    candidate = { text, presentation, timer: setTimeout(() => this.clear(), 60000) };
    candidate.timer.unref?.();
    this.pending = candidate;
    return finish;
  }
  clear() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
  /** Called only after SDK persistence, with its authoritative entry reference. */
  commit(session: PiWebSession, message: unknown, entryId?: string) {
    const pending = this.pending;
    if (!pending || object(message)?.role !== "user") return;
    this.clear();
    const content = object(message)?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) && content.every(part => object(part)?.type === "text") ? content.map(part => object(part)?.text).join("\n") : undefined;
    if (!entryId || text !== pending.text) return;
    const { sourceSessionId, ...presentation } = pending.presentation;
    const data = { version: 1, targetEntryId: entryId, sourceSessionId, presentation };
    const manager = session.sessionManager;
    const previousLeaf = manager.getLeafId?.();
    if (previousLeaf === undefined || !manager.branch || !manager.resetLeaf) return;
    try {
      manager.appendCustomEntry?.(PROMPT_PRESENTATION_TYPE, data);
      return true;
    } catch {
      failedAnnotations.add(data);
      // SDK append mutates the tree before writing. Restore the public leaf
      // synchronously so later messages cannot descend from an unsaved entry.
      // This does not promise disk atomicity: a completed write followed by an
      // error may remain in the file, but is orphaned by the next normal append.
      if (previousLeaf === null) manager.resetLeaf();
      else manager.branch(previousLeaf);
    }
  }
}
