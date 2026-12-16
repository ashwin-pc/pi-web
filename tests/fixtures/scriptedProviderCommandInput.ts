import type { TranscriptContext } from "@earendil-works/pi-ai";
import { fixtureDisabledBuiltinExtensions } from "./scriptedProviderRuntime.js";

export const commandInputPlans = {
  whitespaceReload: {
    uiInput: " /reload",
    wireInput: "/reload",
    input: "/reload",
    final: "Mock response.",
    requests: 1,
  },
  whitespaceShell: {
    uiInput: " !echo hi",
    wireInput: "!echo hi",
    input: "!echo hi",
    final: "Mock response.",
    requests: 1,
  },
} as const;
export type CommandInputScenario = keyof typeof commandInputPlans;
export function isCommandInputScenario(value: unknown): value is CommandInputScenario {
  return typeof value === "string" && Object.hasOwn(commandInputPlans, value);
}
export function commandInputRequest(scenario: CommandInputScenario, request: number): number {
  if (!isCommandInputScenario(scenario) || request !== 1)
    throw new Error("Invalid command-input request");
  return request;
}
export function commandInputText(scenario: CommandInputScenario, request: number): string {
  commandInputRequest(scenario, request);
  return commandInputPlans[scenario].final;
}
export function commandInputChunks(
  scenario: CommandInputScenario,
  request: number,
): readonly string[] {
  return [commandInputText(scenario, request)];
}
export function commandInputChunkDelay(
  scenario: CommandInputScenario,
  request: number,
  index: number,
): number {
  commandInputRequest(scenario, request);
  if (index !== 0) throw new Error("Invalid command-input chunk");
  return 0;
}
export function assertCommandInputSignal(signal?: AbortSignal): void {
  signal?.throwIfAborted();
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function assertConfiguredCommands(commands: unknown): void {
  if (
    !Array.isArray(commands) ||
    commands.some(
      (command) => !object(command) || typeof command.name !== "string" || command.name === "mcp",
    )
  ) {
    throw new Error("Configured builtin command exclusion failed");
  }
}
export function assertCommandInputStartupCommands(
  value: unknown,
  nonce: string,
  sessionId: string,
): void {
  if (
    !object(value) ||
    value.nonce !== nonce ||
    value.sessionId !== sessionId ||
    value.source !== "session_start:getCommands" ||
    value.available !== true ||
    value.excludedBuiltinsAbsent !== true
  ) {
    throw new Error("Missing configured command observation at SDK startup");
  }
}
export function assertCommandInputInput(scenario: CommandInputScenario, text: string): void {
  if (text !== commandInputPlans[scenario].wireInput)
    throw new Error("Unexpected literal command input");
}
export function assertCommandInputContext(
  messages: TranscriptContext["messages"],
  scenario: CommandInputScenario,
  request: number,
  _sessionId: string,
  _identity: { provider: string; model: string; api: string },
): void {
  commandInputRequest(scenario, request);
  const turns = messages.filter((item) => item.role !== "system");
  const user = turns[0];
  const expected = commandInputPlans[scenario].wireInput;
  if (
    turns.length !== 1 ||
    user?.role !== "user" ||
    (typeof user.content === "string"
      ? user.content !== expected
      : user.content.length !== 1 ||
        user.content[0]?.type !== "text" ||
        user.content[0].text !== expected)
  ) {
    throw new Error("Command-like input did not reach the model as a user message");
  }
}

/** Check only the resources this fixture needs; unrelated metadata may evolve. */
export function assertConfiguredResources(
  resources: unknown,
  response: unknown,
  paths: { provider: string },
): void {
  if (
    !object(resources) ||
    !Array.isArray(resources.extensions) ||
    !resources.extensions.some(
      (extension) => object(extension) && extension.path === paths.provider,
    )
  ) {
    throw new Error("Scripted provider extension was not loaded");
  }
  const excluded = fixtureDisabledBuiltinExtensions.map((value) => value.slice(1));
  if (
    resources.extensions.some(
      (extension) => object(extension) && excluded.includes(String(extension.path)),
    )
  ) {
    throw new Error("Configured builtin extension exclusion failed");
  }
  if (!object(response)) throw new Error("Missing public command response");
  assertConfiguredCommands(response.commands);
}
