import type { TranscriptContext } from "@earendil-works/pi-ai";

export const nextFourPlans = Object.freeze({
  whitespaceReload: Object.freeze({ uiInput: " /reload", wireInput: "/reload", input: "/reload", final: "Mock response.", requests: 1 }),
  whitespaceShell: Object.freeze({ uiInput: " !echo hi", wireInput: "!echo hi", input: "!echo hi", final: "Mock response.", requests: 1 }),
});
export type NextFourScenario = keyof typeof nextFourPlans;
export function isNextFourScenario(value: unknown): value is NextFourScenario { return typeof value === "string" && Object.hasOwn(nextFourPlans, value); }
export const interleavingRead = Object.freeze({ path: "src/interleaving.txt", contents: "file contents here" });
export const interleavingPrefix = "Let me check that for you. ";
export function nextFourRequest(scenario: NextFourScenario, request: number): number {
  if (!isNextFourScenario(scenario) || !Number.isSafeInteger(request) || request < 1 || request > nextFourPlans[scenario].requests) throw new Error("Invalid next-four ordinal");
  return request;
}
export function nextFourText(scenario: NextFourScenario, request: number): string { nextFourRequest(scenario, request); return nextFourPlans[scenario].final; }
export function nextFourChunks(scenario: NextFourScenario, request: number): readonly string[] { return Object.freeze([nextFourText(scenario, request)]); }
export function nextFourChunkDelay(scenario: NextFourScenario, request: number, index: number): number { if (index !== 0) throw new Error("Invalid command-input chunk"); nextFourRequest(scenario, request); return 0; }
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
export function assertNextFourInput(scenario: NextFourScenario, text: string): void {
  if (!isNextFourScenario(scenario) || text !== nextFourPlans[scenario].wireInput) throw new Error("Exact next-four input required");
}
type Identity = { provider: string; model: string; api: string };
export function assertNextFourContext(messages: TranscriptContext["messages"], scenario: NextFourScenario, request: number, _sessionId: string, _identity: Identity): void {
  nextFourRequest(scenario, request);
  const turns = messages.filter(item => item.role !== "system");
  const user = turns[0];
  if (turns.length !== 1 || user?.role !== "user" || (typeof user.content === "string" ? user.content !== nextFourPlans[scenario].wireInput : user.content.length !== 1 || user.content[0]?.type !== "text" || user.content[0].text !== nextFourPlans[scenario].wireInput)) throw new Error("Unexpected command-input user/context");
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
