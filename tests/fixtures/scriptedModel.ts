import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Model,
  Api,
  AssistantMessage,
  ToolCall,
  TranscriptContext,
  getCurrentTools,
} from "@earendil-works/pi-ai";

export const PROVIDER = "pi-web-scripted-baseline";
export const MODEL = "finite-v1";
export const API = "pi-web-scripted-baseline-v1";
export const fixtureTools = ["fixture_echo", "fixture_fail"];
export type Step =
  | {
      type: "text";
      text?: string;
      chunks?: readonly string[];
      pauseMs?: number;
      pauseEvery?: number;
    }
  | { type: "thinking"; parts: readonly string[] }
  | { type: "toolCall"; name: string; args: ToolCall["arguments"]; id: string }
  | { type: "error"; message: string }
  | { type: "hold"; gate: string }
  | { type: "delay"; milliseconds: number };
export interface Script {
  input?: string;
  name?: string;
  tools?: readonly string[];
  toolSets?: Record<number, readonly string[]>;
  turns: readonly (readonly Step[])[];
  toolDelays?: Record<string, number>;
  /** Require confirmation for this exact bash command; block all others in the session. */
  reviewBash?: string;
  /** Test-only sequence of real SDK UI API calls, never model-generated UI. */
  uiQuestions?: boolean;
  compactOn?: readonly string[];
  echoGate?: string;
  terminateTool?: boolean;
  beforeStart?: {
    delayMs?: number;
    message: {
      customType: string;
      content: string;
      display: boolean;
      details?: Record<string, unknown>;
    };
  };
}
export interface Scripts {
  sessions: Record<string, Script>;
  inputs?: Record<string, Script>;
  fallback?: Script;
}
export interface Observation {
  type: string;
  sessionId: string;
  [key: string]: unknown;
}
export interface RequestObservation extends Observation {
  sessionId: string;
  request: number;
  turn: number;
  model: Model<Api>;
  messages: TranscriptContext["messages"];
  nativeSignal: boolean;
  tools: ReturnType<typeof getCurrentTools>;
}
export function readObservations(root: string): Observation[] {
  const path = join(root, "requests.jsonl");
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8");
  // A newline commits a JSONL record; a concurrent reader may see its partial tail.
  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
export function observe(root: string, row: Observation): void {
  appendFileSync(join(root, "requests.jsonl"), JSON.stringify(row) + "\n");
}
export function readScripts(root: string): Scripts {
  const path = join(root, "scripts.json");
  return existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { sessions: {} };
}
export async function hold(
  root: string,
  gate: string,
  signal?: AbortSignal,
): Promise<void> {
  while (!existsSync(join(root, `release-${gate}`)))
    await delay(10, undefined, { signal });
  signal?.throwIfAborted();
}
export function message(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    content: [],
    stopReason: "pending",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}
export const text = (value = "Mock response."): Step => ({
  type: "text",
  text: value,
});
export const gate = (name: string): Step => ({ type: "hold", gate: name });
export const tool = (
  name: string,
  args: ToolCall["arguments"],
  id: string,
): Step => ({ type: "toolCall", name, args, id });
