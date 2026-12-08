import type { ScriptedControlQueryView } from "./scriptedProviderControl.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
export type SdkRuntimePreset = "branchSummaryRetry" | "standard" | "visualRecovery" | "retryErrors" | "githubReference" | "recommendedAddons" | "websiteStory";
export function retrySnapshot(control: ScriptedControlQueryView, sessionId: string, request: 4 | 5, identity: { provider: string; model: string; api: string }): RetrySnapshot {
  if (control.binding(sessionId).scenario !== "retryErrors") throw new Error("Not a retry profile");
  const value = control.read(`${sessionId}.retry-sdk-${request}.json`);
  if (!object(value) || value.version !== 1 || value.nonce !== control.nonce || value.sessionId !== sessionId || value.request !== request || value.source !== "agent_end:getEntries" || typeof value.leafId !== "string" || !Array.isArray(value.nodes)) throw new Error("Retry SDK receipt refused");
  const snapshot = value as unknown as RetrySnapshot;
  assertRetrySnapshotNodes(snapshot.nodes, snapshot.leafId, request, identity); return snapshot;
}
export const retryErrorPlan = Object.freeze({ input: "retry failure", final: "Recovered after manual continue.", callbacks: 5 });
export const retry429 = 'Throttling error: 429: {"_events":{"close":[null,null],"error":[null,null]},"_readableState":{"highWaterMark":65536}}';
export const retry503 = 'Service unavailable: 503: {"socket":true,"_readableState":{"highWaterMark":65536}}';
export function sdkRetrySettings(preset: SdkRuntimePreset) {
  if (preset === "branchSummaryRetry") return { enabled: true, maxRetries: 3, baseDelayMs: 400, maxAgentDelayMs: 800, provider: { maxRetries: 0 } };
  if (preset === "standard" || preset === "githubReference" || preset === "recommendedAddons" || preset === "websiteStory") return { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } };
  if (preset !== "retryErrors" && preset !== "visualRecovery") throw new Error("Unknown finite SDK runtime preset");
  return { enabled: true, maxRetries: 3, baseDelayMs: 1500, maxAgentDelayMs: 1500, provider: { maxRetries: 0 } };
}
export function retryOrdinal(request: number): number {
  if (!Number.isSafeInteger(request) || request < 1 || request > 5) throw new Error("Finite retry callback ordinal refused"); return request;
}
export function retryError(request: number): string {
  retryOrdinal(request); if (request === 5) throw new Error("Manual recovery is not a retry error"); return request === 4 ? retry503 : retry429;
}
export function assertRetryContext(messages: TranscriptContext["messages"], request: number, providerRetries: unknown): void {
  retryOrdinal(request); if (providerRetries !== 0) throw new Error("Provider-internal retries must remain disabled");
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system"); const user = turns[0];
  if (turns.length !== 1 || user?.role !== "user" || (typeof user.content === "string" ? user.content !== retryErrorPlan.input
    : JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: retryErrorPlan.input }]))) throw new Error("Retry must retain only the actual original user after SDK omissions");
}
type Identity = { provider: string; model: string; api: string };
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function id(value: unknown): value is string { return typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(value); }
export function assertRetryAssistant(value: unknown, request: number, identity: Identity): void {
  if (!object(value) || value.role !== "assistant" || value.provider !== identity.provider || value.model !== identity.model || value.api !== identity.api) throw new Error("Retry actual assistant source refused");
  retryOrdinal(request);
  if (request < 5 ? value.stopReason !== "error" || value.errorMessage !== retryError(request) || JSON.stringify(value.content) !== "[]"
    : value.stopReason !== "stop" || value.errorMessage !== undefined || JSON.stringify(value.content) !== JSON.stringify([{ type: "text", text: retryErrorPlan.final }])) throw new Error("Retry actual assistant phase/bytes refused");
}
export interface RetryNode { readonly id: string; readonly parentId: string | null; readonly type: string; readonly role?: string; readonly message?: Record<string, unknown>; readonly targetId?: string; readonly replacement?: null }
export interface RetrySnapshot { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly request: 4 | 5; readonly source: "agent_end:getEntries"; readonly leafId: string; readonly nodes: readonly RetryNode[] }
/** Read-only public SDK entry projection: no private system content is copied. */
export function captureRetrySnapshot(entries: readonly unknown[], leafId: unknown, request: 4 | 5, identity: Identity): { leafId: string; nodes: readonly RetryNode[] } {
  if (entries.length < 8 || entries.length > 48 || !id(leafId)) throw new Error("Retry public entry bound refused");
  const nodes: RetryNode[] = [];
  for (const entry of entries) {
    if (!object(entry) || !id(entry.id) || !(entry.parentId === null || id(entry.parentId)) || typeof entry.type !== "string") throw new Error("Retry public entry identity refused");
    const base = { id: entry.id, parentId: entry.parentId, type: entry.type };
    if (entry.type === "message") {
      const message = entry.message; if (!object(message)) throw new Error("Retry message entry missing");
      if (message.role === "system") { assertImageArtifactSystem(message); nodes.push({ ...base, role: "system" }); }
      else if (message.role === "user" || message.role === "assistant") {
        const selected: Record<string, unknown> = { role: message.role, content: message.content };
        if (message.role === "assistant") for (const key of ["provider", "model", "api", "stopReason", "errorMessage"] as const) if (message[key] !== undefined) selected[key] = message[key];
        nodes.push({ ...base, role: message.role, message: selected });
      } else throw new Error("Retry unexpected message role");
    } else if (entry.type === "context_edit") {
      if (!id(entry.targetId) || entry.replacement !== null) throw new Error("Retry requires genuine omission, not content replacement");
      nodes.push({ ...base, targetId: entry.targetId, replacement: null });
    } else {
      if (!["model_change", "thinking_level_change", "session_info"].includes(entry.type)) throw new Error("Unexpected retry SDK entry type");
      nodes.push(base);
    }
  }
  assertRetrySnapshotNodes(nodes, leafId, request, identity); return { leafId, nodes: Object.freeze(nodes) };
}
export function assertRetrySnapshotNodes(nodes: readonly RetryNode[], leafId: string, request: number, identity: Identity): void {
  if (request !== 4 && request !== 5 || nodes.length < 8 || nodes.length > 48) throw new Error("Retry snapshot phase refused");
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!id(node.id) || ids.has(node.id) || node.parentId !== null && !ids.has(node.parentId)) throw new Error("Retry actual retained ancestry refused"); ids.add(node.id);
  }
  const users = nodes.filter(node => node.role === "user"); const assistants = nodes.filter(node => node.role === "assistant"); const edits = nodes.filter(node => node.type === "context_edit");
  if (users.length !== 1 || JSON.stringify(users[0]?.message?.content) !== JSON.stringify([{ type: "text", text: retryErrorPlan.input }])
    || assistants.length !== request || edits.length !== 3 || leafId !== assistants.at(-1)?.id) throw new Error("Retry retained history/leaf refused");
  assistants.forEach((node, index) => assertRetryAssistant(node.message, index + 1, identity));
  edits.forEach((node, index) => { if (node.targetId !== assistants[index]?.id || node.replacement !== null || node.parentId !== node.targetId) throw new Error("Retry SDK omission/failed-entry join refused"); });
}
export interface RetryWire { readonly kind: "retry" | "assistant" | "manual"; readonly value: unknown }
export function assertRetryWire(observed: readonly RetryWire[], identity: Identity): void {
  if (observed.length !== 10) throw new Error("Retry native event/manual cardinality refused");
  let assistant = 0; let starts = 0; let terminal = false; let manual = false;
  for (const item of observed) {
    if (item.kind === "assistant") {
      assistant++; assertRetryAssistant(item.value, assistant, identity);
      if (assistant <= 4 ? terminal || manual || starts !== assistant - 1 : !terminal || !manual) throw new Error("Retry actual event ordering refused");
    } else if (item.kind === "manual") {
      if (!terminal || manual || assistant !== 4 || item.value !== true) throw new Error("Manual retry must follow real terminal failure"); manual = true;
    } else {
      const event = item.value; if (!object(event) || event.source !== "agent") throw new Error("Retry native agent event missing");
      if (event.type === "auto_retry_start") {
        starts++;
        if (terminal || starts > 3 || assistant !== starts || event.attempt !== starts || event.maxAttempts !== 3 || event.delayMs !== 1500 || event.errorMessage !== retry429) throw new Error("Actual SDK retry settings/event mismatch");
      } else if (event.type === "auto_retry_end") {
        if (terminal || starts !== 3 || assistant !== 4 || event.success !== false || event.attempt !== 3 || event.finalError !== retry503) throw new Error("Actual SDK terminal retry event refused"); terminal = true;
      } else throw new Error("Unexpected retry event type");
    }
  }
  if (assistant !== 5 || starts !== 3 || !terminal || !manual) throw new Error("Retry native lifecycle incomplete");
}
