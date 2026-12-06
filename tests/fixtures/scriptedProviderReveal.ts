import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";

export const controlledRevealScenarios = Object.freeze({ acute: "revealSplitAcute", family: "revealSplitFamily", surrogate: "revealSplitSurrogate", selection: "revealSettledSelection" } as const);
export type ControlledRevealKind = keyof typeof controlledRevealScenarios;
export type ControlledRevealScenario = typeof controlledRevealScenarios[ControlledRevealKind];
export type ControlledRevealPhase = "model" | "finish";
export function controlledRevealScenario(kind: ControlledRevealKind): ControlledRevealScenario {
  if (!Object.hasOwn(controlledRevealScenarios, kind)) throw new Error("Unknown controlled reveal kind"); return controlledRevealScenarios[kind];
}
export function isControlledRevealScenario(value: unknown): value is ControlledRevealScenario {
  return Object.values(controlledRevealScenarios).some(scenario => scenario === value);
}
/** Original automatic schedules stay unchanged. Controlled profiles preserve original explicit publication boundaries. */
export const revealPlans = Object.freeze({
  revealFade: Object.freeze({ input: "streaming reveal fixture", chunks: Object.freeze(["Hello ", "**bold", "** world", "\n\nFinal tail."]), waits: Object.freeze([420, 420, 420, 420]) }),
  revealRapid: Object.freeze({ input: "streaming reveal rapid", chunks: Object.freeze(["Rapid", " update"]), waits: Object.freeze([120, 420]) }),
  revealDuplicate: Object.freeze({ input: "streaming reveal duplicate", chunks: Object.freeze(["Hello", " more\n\nHello"]), waits: Object.freeze([120, 420]) }),
  revealReference: Object.freeze({ input: "streaming reveal reference", chunks: Object.freeze(["[link][guide] **steady** tail", "\n\n[guide]: https://example.com"]), waits: Object.freeze([120, 420]) }),
  revealSplitAcute: Object.freeze({ input: "streaming reveal fixture", chunks: Object.freeze(["e", "\u0301"]) }),
  revealSplitFamily: Object.freeze({ input: "streaming reveal fixture", chunks: Object.freeze(["👨", "‍👩‍👧‍👦"]) }),
  revealSplitSurrogate: Object.freeze({ input: "streaming reveal fixture", chunks: Object.freeze(["\uD83D", "\uDE00"]) }),
  revealSettledSelection: Object.freeze({ input: "streaming reveal fixture", chunks: Object.freeze(["Hello **bold", "** world"]) }),
});
export type RevealScenario = keyof typeof revealPlans;
export function isRevealScenario(value: unknown): value is RevealScenario { return typeof value === "string" && Object.hasOwn(revealPlans, value); }
export function revealFinal(scenario: RevealScenario): string {
  if (!isRevealScenario(scenario)) throw new Error("Unknown finite reveal profile");
  return revealPlans[scenario].chunks.join("");
}
export function revealChunk(scenario: RevealScenario, index: number): { readonly text: string; readonly wait: number } {
  if (!isRevealScenario(scenario) || !Number.isSafeInteger(index) || index < 0 || index >= revealPlans[scenario].chunks.length) throw new Error("Invalid finite reveal chunk");
  if (isControlledRevealScenario(scenario)) throw new Error("Controlled reveal has no automatic timer schedule");
  return Object.freeze({ text: revealPlans[scenario].chunks[index]!, wait: revealPlans[scenario].waits[index]! });
}
export function revealMappedEvents(scenario: RevealScenario): readonly unknown[] {
  if (!isRevealScenario(scenario)) throw new Error("Unknown finite reveal profile");
  return [
    { type: "message_start", role: "assistant" },
    { type: "text_start", contentIndex: 0 },
    ...revealPlans[scenario].chunks.map(delta => ({ type: "text_delta", contentIndex: 0, delta })),
    { type: "text_end", contentIndex: 0, content: revealFinal(scenario) },
    { type: "message_end", role: "assistant", content: [{ type: "text", text: revealFinal(scenario) }], stopReason: "stop" },
  ];
}
export function assertRevealMappedEvents(scenario: RevealScenario, values: readonly unknown[]): void {
  if (JSON.stringify(values) !== JSON.stringify(revealMappedEvents(scenario))) throw new Error("Actual mapped reveal receive order/content mismatch");
}
export interface ControlledRevealReadiness {
  readonly input: boolean; readonly request: boolean; readonly context: boolean; readonly prefix: boolean;
  readonly continuation: boolean; readonly modelReleased: boolean; readonly done: boolean; readonly error: boolean; readonly aborted: boolean;
}
export function assertControlledRevealPhase(scenario: unknown, request: number, phase: unknown, state: ControlledRevealReadiness, operation: "wait" | "release" = "release"): void {
  if (!isControlledRevealScenario(scenario) || request !== 1 || (phase !== "model" && phase !== "finish") || (operation !== "wait" && operation !== "release")
    || !state.input || !state.request || !state.context || !state.prefix || state.done || state.error || state.aborted
    || (phase === "model" ? state.continuation || operation === "release" && state.modelReleased : !state.continuation || !state.modelReleased)) throw new Error("Controlled reveal gate is foreign, early or retired");
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function assertControlledRevealLifecycle(scenario: unknown, values: readonly unknown[]): void {
  if (!isControlledRevealScenario(scenario) || values.length !== 5 || values.some(value => !record(value))) throw new Error("Controlled reveal native lifecycle shape refused");
  const events = values as Record<string, unknown>[];
  const one = (type: string) => {
    const matches = events.filter(event => event.type === type);
    if (matches.length !== 1) throw new Error("Controlled reveal native lifecycle cardinality refused");
    return matches[0]!;
  };
  const start = one("agent_start"), end = one("agent_end"), settled = one("agent_settled");
  const userStart = one("message_start"), userEnd = one("message_end");
  const ref = userStart.message, message = userEnd.message;
  // The public mapper emits a role/timestamp reference at start, full content only at end.
  if (!record(ref) || !record(message) || ref.role !== "user" || message.role !== "user" || "content" in ref
    || typeof ref.timestamp !== "string" || typeof message.timestamp !== "number" || !Number.isFinite(message.timestamp) || message.timestamp <= 0
    || ref.timestamp !== String(message.timestamp)) throw new Error("Controlled reveal native user reference/timestamp refused");
  if (JSON.stringify(message.content) !== JSON.stringify([{ type: "text", text: revealPlans[scenario].input }])) throw new Error("Controlled reveal native user-end content refused");
  if (events.indexOf(userStart) >= events.indexOf(userEnd) || events.indexOf(start) >= events.indexOf(end)
    || events.indexOf(userEnd) >= events.indexOf(end) || events.indexOf(end) >= events.indexOf(settled)
    || end.willRetry !== false || end.aborted !== false) throw new Error("Controlled reveal native user/settlement order refused");
}
export function assertControlledRevealMessages(values: readonly unknown[], scenario: ControlledRevealScenario, identity: { provider: string; model: string; api: string }): void {
  if (!isControlledRevealScenario(scenario) || values.length > 16 || values.some(value => !record(value))) throw new Error("Controlled reveal actual message shape refused");
  const messages = values as Record<string, unknown>[];
  messages.filter(message => message.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(message => message.role !== "system"); const user = turns[0]; const assistant = turns[1];
  if (turns.length !== 2 || user?.role !== "user" || JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: revealPlans[scenario].input }])
    || assistant?.role !== "assistant" || assistant.provider !== identity.provider || assistant.model !== identity.model || assistant.api !== identity.api
    || assistant.stopReason !== "stop" || assistant.errorMessage !== undefined
    || JSON.stringify(assistant.content) !== JSON.stringify([{ type: "text", text: revealFinal(scenario) }])) throw new Error("Controlled reveal actual user/assistant bytes or source refused");
}
export function assertControlledRevealTree(sessionId: string, messages: readonly Record<string, unknown>[], tree: unknown): void {
  if (!record(tree) || tree.sessionId !== sessionId || !Array.isArray(tree.nodes) || tree.nodes.length > 64) throw new Error("Controlled reveal actual tree identity refused");
  const nodes = tree.nodes; const ids = messages.map(message => message.entryId);
  if (ids.some(id => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) || new Set(ids).size !== ids.length
    || nodes.some(node => !record(node) || typeof node.id !== "string" || !["message", "session_info", "model_change", "thinking_level_change"].includes(String(node.type)))
    || new Set(nodes.map(node => node.id)).size !== nodes.length || nodes.filter(node => node.type === "message").length !== messages.length) throw new Error("Controlled reveal entry identity/hidden conversation refused");
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (nodes.filter(node => node.parentId === null).length !== 1) throw new Error("Controlled reveal native root refused");
  for (const node of nodes) {
    const visited = new Set<string>(); let cursor = node;
    while (cursor) {
      if (visited.has(cursor.id) || visited.size >= 64) throw new Error("Controlled reveal native tree cycle refused");
      visited.add(cursor.id);
      if (cursor.parentId === null) break;
      if (typeof cursor.parentId !== "string" || !byId.has(cursor.parentId)) throw new Error("Controlled reveal native parent missing");
      cursor = byId.get(cursor.parentId);
    }
  }
  for (const row of messages) if (!nodes.some(node => node.type === "message" && node.id === row.entryId && node.parentId === row.parentEntryId && node.role === row.role && node.isOnActivePath === true)) throw new Error("Controlled reveal native parent/tree join refused");
  const turns = messages.filter(message => message.role !== "system");
  if (turns.length !== 2 || turns[0]?.role !== "user" || turns[1]?.role !== "assistant" || turns[1].parentEntryId !== turns[0].entryId
    || tree.leafId !== turns[1].entryId || nodes.filter(node => node.isCurrentLeaf === true).length !== 1
    || !nodes.some(node => node.id === tree.leafId && node.isCurrentLeaf === true && node.isOnActivePath === true)) throw new Error("Controlled reveal native user/final leaf refused");
}
