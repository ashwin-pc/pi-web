import { createHash } from "node:crypto";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import type { ScriptedControlQueryView } from "./scriptedProviderControl.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { visualName } from "./scriptedProviderVisual.js";
import { retry429, retry503, type SdkRuntimePreset } from "./scriptedProviderRetry.js";

export const visualRecoveryInputs = Object.freeze([
  "Return the launch checklist as markdown with a short code example.",
  "Explain your reasoning with a thinking card before the recommendation.",
  "Retry the customer synthesis after the throttle failure.",
] as const);
export const recoveryMarkdown = "Here is **bold** markdown.\n\n- one\n- two\n\n```ts\nconst answer = 42;\n```";
export const recoveryHeading = "**Inspecting request**\n\n";
export const recoveryThought = recoveryHeading + "First I will inspect the request and decide what to answer.";
export const recoveryFinal = "Final answer after thinking.";
type Identity = { provider: string; model: string; api: string };
export function assertRecoveryPreset(scenario: string, preset: SdkRuntimePreset): void {
  if ((scenario === "visualRecovery") !== (preset === "visualRecovery")) throw new Error("Visual recovery runtime preset/profile mismatch");
}
export function visualRecoveryRequest(request: number): number {
  if (!Number.isSafeInteger(request) || request < 1 || request > 6) throw new Error("Visual recovery callback bound");
  return request;
}
export function visualRecoveryInput(request: number): string { visualRecoveryRequest(request); return visualRecoveryInputs[Math.min(request, 3) - 1]!; }
export function visualRecoveryText(request: number): string { visualRecoveryRequest(request); return request === 1 ? recoveryMarkdown : request === 2 ? recoveryFinal : ""; }
export function visualRecoveryError(request: number): string {
  visualRecoveryRequest(request); if (request < 3) throw new Error("Successful recovery phase is not an error"); return request === 6 ? retry503 : retry429;
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function same(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
function id(value: unknown): value is string { return typeof value === "string" && /^[a-f0-9]{8}$/.test(value); }
export function recoveryContent(request: number): unknown[] {
  return request === 1 ? [{ type: "text", text: recoveryMarkdown }] : request === 2
    ? [{ type: "thinking", thinking: recoveryThought }, { type: "text", text: recoveryFinal }] : [];
}
export function assertRecoveryAssistant(value: unknown, request: number, identity: Identity): void {
  visualRecoveryRequest(request);
  if (!object(value) || value.role !== "assistant" || value.provider !== identity.provider || value.model !== identity.model || value.api !== identity.api
    || value.stopReason !== (request < 3 ? "stop" : "error") || value.errorMessage !== (request < 3 ? undefined : visualRecoveryError(request))
    || !same(value.content, recoveryContent(request))) throw new Error("Visual recovery assistant source/phase");
}
export function assertVisualRecoveryContext(messages: TranscriptContext["messages"], request: number, identity: Identity, providerRetries: unknown): void {
  visualRecoveryRequest(request); if (providerRetries !== 0) throw new Error("Visual recovery provider retry policy");
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system"); const inputs = Math.min(request, 3);
  if (turns.length !== inputs * 2 - 1) throw new Error("Visual recovery projected context cardinality");
  for (let index = 0; index < inputs; index++) {
    const user = turns[index * 2];
    if (user?.role !== "user" || !(user.content === visualRecoveryInputs[index] || same(user.content, [{ type: "text", text: visualRecoveryInputs[index] }]))) throw new Error("Visual recovery original input/order");
    if (index < inputs - 1) assertRecoveryAssistant(turns[index * 2 + 1], index + 1, identity);
  }
}
export function assertRecoveryAcquire(control: ScriptedControlQueryView, sessionId: string, request: number): void {
  visualRecoveryRequest(request);
  if (control.binding(sessionId).scenario !== "visualRecovery" || !control.has(sessionId, Math.min(request, 3), "input")
    || request > 1 && (!control.has(sessionId, request - 1, request <= 3 ? "done" : "error")
      || control.has(sessionId, request - 1, "aborted") || control.has(sessionId, request - 1, request <= 3 ? "error" : "done"))) throw new Error("Visual recovery unadmitted callback");
}
export function assertRecoveryInput(text: string, source: string, mode: unknown, idle: boolean, busy: boolean, sequence: number): void {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 3 || text !== visualRecoveryInputs[sequence - 1] || source !== "interactive" || mode !== undefined || !idle || busy) throw new Error("Visual recovery input admission");
}
// Compact tuples preserve actual source fields without repeating schema keys in the
// existing 4KiB evidence receipt. They are NOT synthesized SessionEntry objects.
export type RecoveryNode = readonly [id: string, parentId: string | null, type: string, payload: unknown, timestamp: string];
function sourceTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function rawKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error("Unknown recovery source entry field");
}
export function assertRecoveryHeader(value: unknown, sessionId: string, cwd: string): void {
  if (!object(value)) throw new Error("Recovery SDK header object");
  rawKeys(value, ["type", "version", "id", "timestamp", "cwd", "parentSession"]);
  // Fresh ordinary New in the pinned SDK writes version3 and no parentSession.
  // This is not a legacy-import or fork header policy.
  if (value.type !== "session" || value.version !== 3 || value.id !== sessionId || value.cwd !== cwd || !sourceTimestamp(value.timestamp)
    || value.parentSession !== undefined) throw new Error("Recovery SDK header source/lineage");
}
export interface VisualRecoverySnapshot {
  readonly version: 1; readonly family: "visualRecovery"; readonly nonce: string; readonly sessionId: string;
  readonly request: 6; readonly source: "agent_end:getEntries"; readonly leafId: string; readonly nodes: readonly RecoveryNode[];
}
export function recoverySystemDigest(value: unknown): string {
  assertImageArtifactSystem(value);
  const raw = value as Record<string, unknown>;
  if (Array.isArray(raw.content)) for (const part of raw.content) {
    if (!object(part)) throw new Error("Recovery system text shape");
    rawKeys(part, ["type", "text", "textSignature"]);
    if (part.textSignature !== undefined && typeof part.textSignature !== "string") throw new Error("Recovery system text signature");
  }
  for (const field of ["toolsAdded", "toolsRemoved"] as const) {
    const tools = raw[field];
    if (Array.isArray(tools)) for (const tool of tools) {
      if (!object(tool)) throw new Error("Recovery system tool shape");
      rawKeys(tool, field === "toolsRemoved" ? ["name"] : ["name", "description", "parameters", "constrainedSampling"]);
      if (field === "toolsAdded" && (typeof tool.description !== "string" || !object(tool.parameters)
        || tool.constrainedSampling !== undefined && tool.constrainedSampling !== false && !object(tool.constrainedSampling))) throw new Error("Recovery system tool definition");
      const config = tool.constrainedSampling;
      if (object(config)) {
        if (config.type === "json_schema") {
          rawKeys(config, ["type", "strict"]);
          if (config.strict !== "prefer" && config.strict !== "require") throw new Error("Recovery system sampling policy");
        } else if (config.type === "grammar" && object(config.variants)) {
          rawKeys(config, ["type", "variants"]); rawKeys(config.variants, ["openai_lark", "openai_regex"]);
          if (Object.values(config.variants).some(item => typeof item !== "string")) throw new Error("Recovery system grammar policy");
        } else throw new Error("Recovery system sampling shape");
      }
    }
  }
  // Fixed public outer-field order. Preserve section order (it is meaningful),
  // array order and all enumerable nested JSON values, including tool schemas.
  // Explicit undefined OPTIONAL outer fields mean absence, exactly as JSON storage.
  const selected: Record<string, unknown> = {};
  for (const key of ["role", "timestamp", "content", "sections", "toolsAdded", "toolsRemoved"]) if (raw[key] !== undefined) selected[key] = raw[key];
  const active = new Set<object>(); const pieces: string[] = []; let chars = 0; let bytes = 0;
  const emit = (piece: string) => {
    chars += piece.length; bytes += Buffer.byteLength(piece);
    if (chars > 131072 || bytes > 131072) throw new Error("Recovery system representation bound");
    pieces.push(piece);
  };
  const encode = (item: unknown, depth: number): void => {
    if (depth > 64) throw new Error("Recovery system JSON depth");
    if (item === null || typeof item === "boolean") { emit(String(item)); return; }
    if (typeof item === "string") { if (item.length > 131072) throw new Error("Recovery system representation bound"); emit(JSON.stringify(item)); return; }
    if (typeof item === "number" && Number.isFinite(item)) { emit(JSON.stringify(item)); return; }
    if (!item || typeof item !== "object" || active.has(item)) throw new Error("Recovery system JSON value");
    active.add(item);
    if (Array.isArray(item)) {
      emit("["); for (let index = 0; index < item.length; index++) { if (index) emit(","); encode(item[index], depth + 1); } emit("]");
    } else {
      const proto: unknown = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) throw new Error("Recovery system JSON object");
      emit("{"); let count = 0;
      for (const key of Object.keys(item)) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !("value" in descriptor)) throw new Error("Recovery system JSON accessor");
        if (descriptor.value === undefined) continue; // Optional object properties have JSON absence semantics; array holes/undefined still reject.
        if (count++) emit(","); encode(key, depth + 1); emit(":"); encode(descriptor.value, depth + 1);
      }
      emit("}");
    }
    active.delete(item);
  };
  encode(selected, 0);
  return createHash("sha256").update(pieces.join("")).digest("hex");
}
export function visualRecoveryHookDiagnostic(error: unknown, stage: "eligible" | "capture" | "publish"): string {
  const lines = [`Error: Visual recovery hook stage ${stage} failed`];
  const causes: unknown[] = [error];
  try { if (error instanceof Error && error.cause instanceof Error) causes.push(error.cause); } catch { /* Unsafe getters are not diagnostic data. */ }
  for (const cause of causes) {
    let name = "Error"; let stack: unknown;
    try {
      if (cause instanceof Error) {
        if (["Error", "TypeError", "RangeError", "SyntaxError", "AggregateError"].includes(cause.name)) name = cause.name;
        stack = cause.stack;
      }
    } catch { /* Preserve the safe stage line even for an unknown exception. */ }
    lines.push(`${name}: Visual recovery original failure details withheld`);
    if (typeof stack === "string") for (const line of stack.slice(0, 4096).split("\n").slice(1, 9)) {
      const frame = /((?:\/[A-Za-z0-9_.-]+)+\/tests\/fixtures\/[A-Za-z0-9_.-]+\.[cm]?ts):(\d{1,7}):(\d{1,7})\)?$/.exec(line);
      if (frame) lines.push(`    at ${frame[1]}:${frame[2]}:${frame[3]}`);
    }
  }
  return lines.join("\n").slice(0, 2048); // Ordinary Error/frames survive the existing stderr sanitizer; no JSON-only record.
}
export function captureVisualRecovery(entries: readonly unknown[], leafId: unknown, identity: Identity): { leafId: string; nodes: readonly RecoveryNode[] } {
  if (!id(leafId) || entries.length < 12 || entries.length > 24) throw new Error("Visual recovery entry bound");
  const nodes = entries.map<RecoveryNode>(entry => {
    if (!object(entry) || !id(entry.id) || !(entry.parentId === null || id(entry.parentId)) || typeof entry.type !== "string" || !sourceTimestamp(entry.timestamp)) throw new Error("Visual recovery actual entry identity/timestamp");
    const baseKeys = ["id", "parentId", "type", "timestamp"];
    if (entry.type === "message") {
      rawKeys(entry, [...baseKeys, "message"]);
      const m = entry.message; if (!object(m)) throw new Error("Visual recovery source message");
      if (m.role === "system") return [entry.id, entry.parentId, entry.type, ["system", recoverySystemDigest(m)], entry.timestamp];
      if (m.role === "user") return [entry.id, entry.parentId, entry.type, [m.role, m.content], entry.timestamp];
      if (m.role === "assistant") {
        if (m.errorMessage !== undefined && typeof m.errorMessage !== "string") throw new Error("Malformed recovery source error reason");
        return [entry.id, entry.parentId, entry.type, [m.role, m.content, m.provider, m.model, m.api, m.stopReason, m.errorMessage ?? null], entry.timestamp];
      }
      throw new Error("Unexpected visual recovery source role");
    }
    if (entry.type === "context_edit") {
      rawKeys(entry, [...baseKeys, "targetId", "replacement"]);
      return [entry.id, entry.parentId, entry.type, [entry.targetId, entry.replacement], entry.timestamp];
    }
    let payload: unknown[];
    if (entry.type === "model_change") {
      rawKeys(entry, [...baseKeys, "provider", "modelId"]);
      if (entry.provider !== identity.provider || entry.modelId !== identity.model) throw new Error("Recovery raw model bookkeeping");
      payload = [entry.provider, entry.modelId];
    } else if (entry.type === "thinking_level_change") {
      rawKeys(entry, [...baseKeys, "thinkingLevel"]);
      if (entry.thinkingLevel !== "off") throw new Error("Recovery raw thinking policy");
      payload = [entry.thinkingLevel];
    } else if (entry.type === "session_info") {
      rawKeys(entry, [...baseKeys, "name"]);
      if (entry.name !== undefined && entry.name !== visualName) throw new Error("Recovery raw authorized name");
      payload = [entry.name ?? null]; // Optional public name, distinct from a foreign or empty name.
    } else throw new Error("Unexpected visual recovery bookkeeping");
    return [entry.id, entry.parentId, entry.type, payload, entry.timestamp];
  });
  assertRecoveryNodes(nodes, leafId, identity); return { leafId, nodes: Object.freeze(nodes) };
}
export function recoveryNodeMessage(node: RecoveryNode): Record<string, unknown> {
  const p = node[3]; if (node[2] !== "message" || !Array.isArray(p)) throw new Error("Not a recovery message node");
  if (p[0] !== "user" && p[0] !== "assistant") throw new Error("Recovery digest node is not conversational content");
  return p[0] === "user" ? { role: p[0], content: p[1] } : { role: p[0], content: p[1], provider: p[2], model: p[3], api: p[4], stopReason: p[5], ...(p[6] === null ? {} : { errorMessage: p[6] }) };
}
export function assertRecoveryNodes(nodes: readonly RecoveryNode[], leafId: string, identity: Identity): void {
  if (nodes.length < 12 || nodes.length > 24 || !id(leafId)) throw new Error("Recovery snapshot bound");
  const ids = new Set<string>(); const users: RecoveryNode[] = []; const assistants: RecoveryNode[] = []; const edits: RecoveryNode[] = []; const systems: RecoveryNode[] = [];
  let previous: string | null = null; const roles: string[] = [];
  for (const node of nodes) {
    if (!Array.isArray(node) || node.length !== 5 || !sourceTimestamp(node[4]) || !id(node[0]) || ids.has(node[0]) || node[1] !== previous) throw new Error("Recovery source is not one complete linear active branch");
    ids.add(node[0]); previous = node[0];
    if (node[2] === "message") {
      const p = node[3]; if (!Array.isArray(p)) throw new Error("Recovery source tuple schema");
      if (p[0] === "system") {
        if (p.length !== 2 || typeof p[1] !== "string" || !/^[a-f0-9]{64}$/.test(p[1])) throw new Error("Recovery system digest schema");
        systems.push(node);
      } else {
        if (p[0] !== "user" && p[0] !== "assistant" || p.length !== (p[0] === "user" ? 2 : 7)) throw new Error("Recovery source tuple schema");
        roles.push(String(p[0])); (p[0] === "user" ? users : assistants).push(node);
      }
    } else if (node[2] === "context_edit") edits.push(node);
    else {
      const p = node[3];
      if (!Array.isArray(p) || (node[2] === "model_change" ? p.length !== 2 || p[0] !== identity.provider || p[1] !== identity.model
        : node[2] === "thinking_level_change" ? p.length !== 1 || p[0] !== "off"
          : node[2] === "session_info" ? p.length !== 1 || p[0] !== null && p[0] !== visualName : true)) throw new Error("Recovery source bookkeeping payload");
    }
  }
  if (leafId !== previous || leafId !== assistants.at(-1)?.[0] || users.length !== 3 || assistants.length !== 6 || edits.length !== 3 || systems.length !== 1 || nodes.indexOf(systems[0]!) >= nodes.indexOf(users[0]!)
    || roles.join(",") !== "user,assistant,user,assistant,user,assistant,assistant,assistant,assistant") throw new Error("Recovery actual branch/leaf/cardinality");
  users.forEach((node, index) => { if (!same(recoveryNodeMessage(node).content, [{ type: "text", text: visualRecoveryInputs[index] }])) throw new Error("Recovery source user bytes"); });
  assistants.forEach((node, index) => assertRecoveryAssistant(recoveryNodeMessage(node), index + 1, identity));
  edits.forEach((node, index) => {
    const p = node[3]; const failed = assistants[index + 2];
    if (!Array.isArray(p) || p.length !== 2 || p[0] !== failed?.[0] || p[1] !== null || node[1] !== failed[0]) throw new Error("Recovery actual context-edit target/replacement");
  });
}
export function assertRecoverySnapshot(value: unknown, nonce: string, sessionId: string, identity: Identity): asserts value is VisualRecoverySnapshot {
  if (!object(value) || value.version !== 1 || value.family !== "visualRecovery" || value.nonce !== nonce || value.sessionId !== sessionId || value.request !== 6
    || value.source !== "agent_end:getEntries" || !id(value.leafId) || !Array.isArray(value.nodes)) throw new Error("Recovery evidence owner/schema");
  assertRecoveryNodes(value.nodes, value.leafId, identity);
}
export interface RecoveryFileStat {
  readonly dev: bigint; readonly ino: bigint; readonly uid: bigint; readonly nlink: bigint; readonly size: bigint; readonly mode: bigint;
  isFile(): boolean; isSymbolicLink(): boolean;
}
export function assertRecoveryFileStat(value: RecoveryFileStat, uid: number, dev: number): void {
  if (!value.isFile() || value.isSymbolicLink() || value.uid !== BigInt(uid) || value.dev !== BigInt(dev) || value.nlink !== 1n
    || value.size <= 0n || value.size > 128n * 1024n || ![0o600n, 0o644n].includes(value.mode & 0o7777n)) throw new Error("Recovery SDK file bounds");
}
export interface RecoveryStableStat extends RecoveryFileStat {
  readonly gid: bigint; readonly mtimeNs: bigint; readonly ctimeNs: bigint; readonly atimeNs: bigint;
}
export function assertRecoveryStableStat(a: RecoveryStableStat, b: RecoveryStableStat): void {
  if (!a.isFile() || a.isSymbolicLink() || !b.isFile() || b.isSymbolicLink() || a.nlink !== 1n || b.nlink !== 1n
    || (["dev", "ino", "uid", "gid", "nlink", "mode", "size", "mtimeNs", "ctimeNs"] as const).some(key => a[key] !== b[key])) throw new Error("Recovery full stable file tuple mismatch");
  // atime is an observation, not an immutability requirement for a read.
}
export function assertRecoveryHashes(first: string, second: string): void {
  if (!/^[a-f0-9]{64}$/.test(first) || !/^[a-f0-9]{64}$/.test(second) || first !== second) throw new Error("Recovery same-FD byte hash mismatch");
}
export interface RecoveryWire { readonly sessionId: string; readonly event: Record<string, unknown> }
export function assertRecoveryWire(rows: readonly RecoveryWire[], sessionId: string, identity: Identity): void {
  if (rows.length !== 10) throw new Error("Recovery native wire bound");
  let assistants = 0; let starts = 0; let ended = false;
  for (const row of rows) {
    if (row.sessionId !== sessionId) throw new Error("Foreign recovery wire owner");
    const e = row.event;
    if (e.type === "message_end") {
      assistants++; assertRecoveryAssistant(e.message, assistants, identity);
      if (ended || starts !== Math.max(0, assistants - 3)) throw new Error("Recovery actual assistant/retry order");
    } else if (e.type === "auto_retry_start") {
      starts++;
      if (ended || e.source !== "agent" || starts > 3 || assistants !== starts + 2 || e.attempt !== starts || e.maxAttempts !== 3 || e.delayMs !== 1500 || e.errorMessage !== retry429) throw new Error("Recovery native retry policy/order");
    } else if (e.type === "auto_retry_end") {
      if (ended || assistants !== 6 || starts !== 3 || e.source !== "agent" || e.success !== false || e.attempt !== 3 || e.finalError !== retry503) throw new Error("Recovery native final retry");
      ended = true;
    } else throw new Error("Unexpected recovery native event");
  }
  if (assistants !== 6 || starts !== 3 || !ended) throw new Error("Incomplete recovery native lifecycle");
}
