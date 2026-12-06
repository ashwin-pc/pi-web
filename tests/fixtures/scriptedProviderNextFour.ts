import { compactToolPlan, compactToolRead } from "./scriptedProviderCompactTool.js";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { markdownChunks, markdownRead, streamingMarkdownFixtureBlocks } from "./scriptedProviderMarkdown.js";

export const nextFourPlans = Object.freeze({
  compactTool: compactToolPlan,
  sanitizedPaced: Object.freeze({ uiInput: "streaming markdown benchmark paced interaction pause", wireInput: "streaming markdown benchmark paced interaction pause", input: "streaming markdown benchmark paced interaction pause", final: streamingMarkdownFixtureBlocks[1], requests: 2 }),
  collapsePaced: Object.freeze({ uiInput: "streaming markdown benchmark paced", wireInput: "streaming markdown benchmark paced", input: "streaming markdown benchmark paced", final: streamingMarkdownFixtureBlocks[1], requests: 2 }),
  interleavingRead: Object.freeze({ uiInput: "interleaving test with tool", wireInput: "interleaving test with tool", input: "interleaving test with tool", final: "Done reading.", requests: 2 }),
  runningTimerRead: Object.freeze({ uiInput: "progress demo", wireInput: "progress demo", input: "progress demo", final: "Done reading.", requests: 2 }),
  whitespaceReload: Object.freeze({ uiInput: " /reload", wireInput: "/reload", input: "/reload", final: "Mock response.", requests: 1 }),
  whitespaceShell: Object.freeze({ uiInput: " !echo hi", wireInput: "!echo hi", input: "!echo hi", final: "Mock response.", requests: 1 }),
});
export type NextFourScenario = keyof typeof nextFourPlans;
export function isNextFourScenario(value: unknown): value is NextFourScenario { return typeof value === "string" && Object.hasOwn(nextFourPlans, value); }
export const interleavingRead = Object.freeze({ path: "src/interleaving.txt", contents: "file contents here" });
export const interleavingPrefix = "Let me check that for you. ";
export function nextFourRead(scenario: NextFourScenario) {
  return scenario === "compactTool" ? compactToolRead : scenario === "collapsePaced" || scenario === "sanitizedPaced" ? markdownRead : scenario === "interleavingRead" || scenario === "runningTimerRead" ? interleavingRead : undefined;
}
export function nextFourRequest(scenario: NextFourScenario, request: number): number {
  if (!isNextFourScenario(scenario) || !Number.isSafeInteger(request) || request < 1 || request > nextFourPlans[scenario].requests) throw new Error("Invalid next-four ordinal");
  return request;
}
export function nextFourText(scenario: NextFourScenario, request: number): string {
  nextFourRequest(scenario, request);
  return scenario === "collapsePaced" || scenario === "sanitizedPaced" ? streamingMarkdownFixtureBlocks[request - 1]!
    : (scenario === "compactTool" || nextFourRead(scenario) === interleavingRead) && request === 1 ? interleavingPrefix : nextFourPlans[scenario].final;
}
export function nextFourChunks(scenario: NextFourScenario, request: number): readonly string[] {
  nextFourRequest(scenario, request);
  return scenario === "collapsePaced" || scenario === "sanitizedPaced" ? markdownChunks(request - 1) : Object.freeze([nextFourText(scenario, request)]);
}
export function nextFourChunkDelay(scenario: NextFourScenario, request: number, index: number): number {
  if (!Number.isSafeInteger(index) || index < 0 || index >= nextFourChunks(scenario, request).length) throw new Error("Invalid next-four chunk");
  return scenario === "collapsePaced" || scenario === "sanitizedPaced" ? 4 : scenario === "compactTool" || nextFourRead(scenario) === interleavingRead ? 80 : 0;
}
export function nextFourInteractionPause(scenario: NextFourScenario, phase: "before-first-text-end" | "after-read"): number {
  if (!isNextFourScenario(scenario) || phase !== "before-first-text-end" && phase !== "after-read") throw new Error("Unknown next-four interaction boundary");
  return scenario === "sanitizedPaced" ? 600 : 0;
}
export function nextFourReadDelay(scenario: NextFourScenario): number {
  if (!nextFourRead(scenario)) throw new Error("Not a next-four read profile");
  return scenario === "runningTimerRead" ? 15_000 : scenario === "collapsePaced" || scenario === "sanitizedPaced" ? 40 : 150;
}
export function assertNextFourSignal(signal?: AbortSignal): void {
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error("Non-native next-four signal");
  signal?.throwIfAborted();
}
export function assertEmptyPublicCommands(commands: unknown): void {
  if (!Array.isArray(commands) || commands.length !== 0) throw new Error("Public SDK command set not closed");
}
export function assertNextFourStartupCommands(value: unknown, nonce: string, sessionId: string): void {
  if (!object(value) || Object.keys(value).sort().join(",") !== "available,empty,nonce,sessionId,source,version"
    || value.version !== 1 || value.nonce !== nonce || value.sessionId !== sessionId || value.source !== "session_start:getCommands"
    || value.available !== true || value.empty !== true) throw new Error("Public startup command closure missing");
}
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function nextFourToolCallId(sessionId: string): string {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)) throw new Error("Invalid next-four session");
  return `next-four-read-${sessionId}`;
}
export function assertNextFourReadCall(scenario: NextFourScenario, sessionId: string, name: string, callId: string, args: unknown): void {
  const read = nextFourRead(scenario);
  if (!read || name !== "read" || callId !== nextFourToolCallId(sessionId) || !object(args)
    || Object.keys(args).length !== 1 || args.path !== read.path) throw new Error("Finite next-four builtin read refused");
}
export function assertNextFourReadPhase(state: { input: boolean; done: boolean; claimed: boolean; error: boolean; aborted: boolean }): void {
  if (!state.input || !state.done || state.claimed || state.error || state.aborted) throw new Error("Next-four read phase refused");
}
export function assertNextFourInput(scenario: NextFourScenario, text: string): void {
  if (!isNextFourScenario(scenario) || text !== nextFourPlans[scenario].wireInput) throw new Error("Exact next-four input required");
}
type Identity = { provider: string; model: string; api: string };
export function assertNextFourContext(messages: TranscriptContext["messages"], scenario: NextFourScenario, request: number, sessionId: string, identity: Identity): void {
  nextFourRequest(scenario, request);
  const turns = messages.filter(item => item.role !== "system");
  const user = turns[0];
  if (turns.length !== (request === 1 ? 1 : 3) || user?.role !== "user"
    || (typeof user.content === "string" ? user.content !== nextFourPlans[scenario].wireInput
      : user.content.length !== 1 || user.content[0]?.type !== "text" || user.content[0].text !== nextFourPlans[scenario].wireInput)) throw new Error("Unexpected next-four user/context");
  if (request === 1) return;
  const prior = turns[1]; const result = turns[2]; const read = nextFourRead(scenario);
  if (!read || prior?.role !== "assistant" || prior.provider !== identity.provider || prior.model !== identity.model || prior.api !== identity.api
    || prior.stopReason !== "toolUse" || prior.content.length !== 2 || prior.content[0]?.type !== "text"
    || prior.content[0].text !== nextFourText(scenario, 1) || prior.content[1]?.type !== "toolCall") throw new Error("Missing next-four completed tool-use assistant");
  assertNextFourReadCall(scenario, sessionId, prior.content[1].name, prior.content[1].id, prior.content[1].arguments);
  if (result?.role !== "toolResult" || result.toolName !== "read" || result.toolCallId !== nextFourToolCallId(sessionId) || result.isError !== false
    || result.content.length !== 1 || result.content[0]?.type !== "text" || result.content[0].text !== read.contents) throw new Error("Actual next-four builtin result mismatch");
}

export interface RunningTimerRefresh { readonly phase: "reload" | "return"; readonly sessionId: string; readonly payload: unknown }
/** Post-oracle joins only: serving-layer timestamps come from real SDK tool events, not fixture clocks. */
export function assertRunningTimerObservations(sessionId: string, assistantEntryId: string, events: readonly unknown[], refreshes: readonly RunningTimerRefresh[], identity: Identity): void {
  const callId = nextFourToolCallId(sessionId);
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(assistantEntryId) || events.length !== 2 || refreshes.length > 16) throw new Error("Running timer observation identity/bound refused");
  const native = events.map(value => {
    if (!object(value) || value.type !== "agent_event" || value.sessionId !== sessionId || !object(value.event)) throw new Error("Running timer actual event owner refused");
    return value.event;
  });
  const start = native[0]!; const end = native[1]!;
  if (start.type !== "tool_execution_start" || end.type !== "tool_execution_end" || start.toolName !== "read" || end.toolName !== "read"
    || start.toolCallId !== callId || end.toolCallId !== callId || end.isError !== false
    || typeof start.startedAt !== "string" || !Number.isFinite(Date.parse(start.startedAt))
    || new Date(start.startedAt).toISOString() !== start.startedAt || end.startedAt !== start.startedAt) throw new Error("Running timer actual start/end timestamp join refused");
  assertNextFourReadCall("runningTimerRead", sessionId, "read", callId, start.args);
  if (!object(end.result) || JSON.stringify(end.result.content) !== JSON.stringify([{ type: "text", text: interleavingRead.contents }])) throw new Error("Running timer actual result refused");
  const phases = new Set<string>();
  for (const refresh of refreshes) {
    if (refresh.sessionId !== sessionId || refresh.phase !== "reload" && refresh.phase !== "return" || !object(refresh.payload) || !Array.isArray(refresh.payload.messages)) throw new Error("Running timer native refresh owner refused");
    const messages = refresh.payload.messages;
    if (messages.some(value => !object(value))) throw new Error("Running timer native message shape refused");
    const rows = messages as Record<string, unknown>[];
    const assistant = rows.find(message => message.role === "assistant" && message.entryId === assistantEntryId);
    if (!assistant || rows.some(message => message.role === "toolResult" && object(message.raw) && message.raw.toolCallId === callId)) continue; // Empty/settled responses are not pending proof.
    const conversation = rows.filter(message => message.role !== "system"); const user = conversation[0]; const raw = assistant.raw;
    if (conversation.length !== 2 || conversation[1] !== assistant || user?.role !== "user" || !object(user.raw)
      || JSON.stringify(user.raw.content) !== JSON.stringify([{ type: "text", text: nextFourPlans.runningTimerRead.input }])
      || !object(raw) || raw.role !== "assistant" || raw.provider !== identity.provider || raw.model !== identity.model || raw.api !== identity.api
      || raw.stopReason !== "toolUse" || !Array.isArray(raw.content) || raw.content.length !== 2
      || !object(raw.content[0]) || raw.content[0].type !== "text" || raw.content[0].text !== interleavingPrefix) throw new Error("Running timer persisted pending assistant refused");
    const call = raw.content[1];
    if (!object(call) || call.type !== "toolCall" || call.name !== "read" || call.id !== callId || call.startedAt !== start.startedAt) throw new Error("Running timer persisted call/start mismatch");
    assertNextFourReadCall("runningTimerRead", sessionId, "read", callId, call.arguments);
    if (!Array.isArray(assistant.toolCalls) || assistant.toolCalls.length !== 1) throw new Error("Running timer projected pending call missing");
    const projected = assistant.toolCalls[0];
    if (!object(projected) || projected.id !== callId || projected.toolName !== "read" || projected.startedAt !== start.startedAt) throw new Error("Running timer projected start mismatch");
    assertNextFourReadCall("runningTimerRead", sessionId, "read", callId, projected.args);
    phases.add(refresh.phase);
  }
  if (!phases.has("reload") || !phases.has("return")) throw new Error("Running timer pending refresh proof missing after reload/return");
}

/** Select relevant actual app events before accessing type-specific optional fields. */
export function sanitizedMappedEvent(value: unknown): Record<string, unknown> | undefined {
  if (!object(value)) throw new Error("Invalid actual sanitized event");
  if (value.type === "tool_execution_start" || value.type === "tool_execution_end") return value;
  if (value.type !== "message_update") return undefined;
  const assistant = value.assistantMessageEvent;
  if (!object(assistant)) throw new Error("Invalid sanitized message update");
  return ["text_start", "text_delta", "text_end"].includes(String(assistant.type)) ? value : undefined;
}

/** Post-oracle proof over observed app frames, never an emission/release gate. */
export function assertSanitizedMappedEvents(events: readonly unknown[], sessionId: string): void {
  let phase = 0; let text = "";
  for (const value of events) {
    if (!object(value)) throw new Error("Invalid actual sanitized event");
    if (value.type === "tool_execution_start" || value.type === "tool_execution_end") {
      if (value.toolName !== "read" || value.toolCallId !== nextFourToolCallId(sessionId) || phase !== (value.type === "tool_execution_start" ? 2 : 3)
        || value.type === "tool_execution_end" && value.isError !== false) throw new Error("Sanitized actual builtin receive order refused");
      phase++; continue;
    }
    const event = value.assistantMessageEvent;
    if (!object(event) || !["text_start", "text_delta", "text_end"].includes(String(event.type))) throw new Error("Unexpected sanitized mapped boundary");
    if (event.contentIndex !== 0) throw new Error("Sanitized actual continuation text index refused");
    if (event.type === "text_start") {
      if (phase !== 0 && phase !== 4) throw new Error("Sanitized text start order refused");
      phase++; text = "";
    } else if (event.type === "text_delta") {
      if (phase !== 1 && phase !== 5 || typeof event.delta !== "string") throw new Error("Sanitized delta order refused");
      text += event.delta;
    } else {
      if ((phase !== 1 && phase !== 5) || text !== streamingMarkdownFixtureBlocks[phase === 1 ? 0 : 1]
        || event.content !== text) throw new Error("Sanitized actual text bytes/order refused");
      phase++;
    }
  }
  if (phase !== 6) throw new Error("Sanitized mapped lifecycle incomplete");
}
// Existing server/session/service.ts public web catalog; these are NOT SDK extension commands.
export const nextFourWebCommands = Object.freeze(([
  ["help", "Show slash command help"], ["commands", "List available web, extension, prompt, and skill commands"],
  ["reload", "Reload pi resources, extensions, skills, prompts, and models"], ["model", "List models or switch with /model <provider/model-id>"],
  ["models", "List available models"], ["thinking", "Show or set reasoning level"], ["new", "Start a new session"],
  ["clear", "Release this session to history and start fresh in the same tab"], ["compact", "Compact conversation context; optional instructions after the command"],
  ["abort", "Stop the current response"], ["stop", "Stop the current response"], ["logout", "Clear the web UI token in this browser"],
] as const).map(([name, description]) => Object.freeze({ name, description })));
function exactKeys(value: Record<string, unknown>, keys: string[]): boolean { return Object.keys(value).sort().join(",") === keys.sort().join(","); }
export function assertNextFourResourceClosure(resources: unknown, commandResponse: unknown, paths: { provider: string; bundled: string }): void {
  if (!object(resources) || !Array.isArray(resources.extensions) || !Array.isArray(resources.skills) || resources.skills.length !== 0
    || !Array.isArray(resources.diagnostics) || resources.diagnostics.length !== 0 || resources.extensions.length < 1 || resources.extensions.length > 2) throw new Error("Next-four resources not closed");
  const seen = new Set<string>();
  for (const extension of resources.extensions) {
    if (!object(extension) || !exactKeys(extension, ["path", "resolvedPath", "sourceInfo", "contributions", ...(Object.hasOwn(extension, "hidden") ? ["hidden"] : [])])
      || typeof extension.path !== "string" || seen.has(extension.path) || extension.resolvedPath !== extension.path
      || (extension.hidden !== undefined && extension.hidden !== false) || !object(extension.sourceInfo) || !object(extension.contributions)) throw new Error("Next-four extension identity refused");
    const provider = extension.path === paths.provider;
    if (!provider && extension.path !== paths.bundled) throw new Error("Unexpected next-four extension");
    seen.add(extension.path);
    const info = extension.sourceInfo;
    if (!exactKeys(info, ["path", "source", "scope", "origin"]) || info.path !== extension.path || info.source !== (provider ? "local" : "cli")
      || info.scope !== (provider ? "user" : "temporary") || info.origin !== "top-level") throw new Error("Next-four extension provenance refused");
    const contributions = extension.contributions;
    if (!exactKeys(contributions, ["tools", "commands", "handlers", "renderers", "flags", "shortcuts"])
      || contributions.tools !== (provider ? 2 : 0) || contributions.commands !== 0 || contributions.handlers !== (provider ? 8 : 1)
      || contributions.renderers !== 0 || contributions.flags !== 0 || contributions.shortcuts !== 0) throw new Error("Unexpected next-four extension contribution");
  }
  if (!seen.has(paths.provider)) throw new Error("Missing next-four provider extension");
  // context DTO has no prompts list. This existing endpoint projects actual
  // public SDK promptTemplates, extension commands and skills after discovery.
  if (!object(commandResponse) || !exactKeys(commandResponse, ["ok", "commands"]) || commandResponse.ok !== true || !Array.isArray(commandResponse.commands)
    || commandResponse.commands.length !== nextFourWebCommands.length) throw new Error("Next-four public command catalog not closed");
  for (const [index, command] of commandResponse.commands.entries()) {
    const expected = nextFourWebCommands[index]!;
    if (!object(command) || !exactKeys(command, ["name", "description", "source", "sourceInfo"]) || command.name !== expected.name
      || command.description !== expected.description || command.source !== "web" || !object(command.sourceInfo)
      || !exactKeys(command.sourceInfo, ["path", "source", "scope", "origin"]) || command.sourceInfo.path !== "<pi-web>"
      || command.sourceInfo.source !== "pi-web" || command.sourceInfo.scope !== "temporary" || command.sourceInfo.origin !== "top-level") throw new Error("Unexpected SDK command/template/skill or web catalog provenance");
  }
}
