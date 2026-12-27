import type { PiWebContribution, PiWebToolCallContext } from "../../src/extensions.js";
import { HttpError } from "../shared/httpError.js";

/**
 * The `tool-action` slot: an extension's action on one tool call. The browser
 * names the call by id only. The call itself (tool, arguments, state) is read
 * from the session here, so a handler is never pointed at a call the agent did
 * not make.
 */

export type ToolActionSpec = Extract<PiWebContribution, { slot: "tool-action" }>;

export const TOOL_ACTION_MARKDOWN_LIMIT = 50_000;
const MAX_TOOLS = 50;
const MAX_IDENTIFIER_LENGTH = 200;

/** One printable line, or undefined. Tool names and call ids are identifiers, never prose. */
function identifier(value: unknown) {
  if (typeof value !== "string" || !value || value.length > MAX_IDENTIFIER_LENGTH || value !== value.trim()) return undefined;
  return /[\u0000-\u001F\u007F]/.test(value) ? undefined : value;
}

const line = (value: unknown, limit: number) => typeof value === "string"
  ? value.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, limit) || undefined : undefined;

/** The tool names an action is limited to. An empty list means every tool. */
export function normalizeToolActionTools(match: unknown): string[] {
  if (match === undefined) return [];
  const tools = match && typeof match === "object" ? (match as { tools?: unknown }).tools : null;
  if (tools === undefined) return [];
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_TOOLS) {
    throw new TypeError(`match.tools must list between 1 and ${MAX_TOOLS} tool names`);
  }
  return [...new Set(tools.map((tool) => {
    const name = identifier(tool);
    if (!name) throw new TypeError("match.tools entries must be tool names");
    return name;
  }))];
}

/**
 * Find a tool call on the session's current branch, newest first. Its state is
 * "running" until the branch holds a result for it.
 */
export function findToolCall(branch: unknown, toolCallId: unknown): PiWebToolCallContext | undefined {
  const id = identifier(toolCallId);
  if (!id || !Array.isArray(branch)) return undefined;
  let result: { isError: boolean } | undefined;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index] as { type?: unknown; message?: { role?: unknown; content?: unknown; toolCallId?: unknown; isError?: unknown } } | null;
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "toolResult" && message.toolCallId === id) result ??= { isError: message.isError === true };
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content as Array<Record<string, unknown> | null>) {
      if (block?.type !== "toolCall" || block.id !== id) continue;
      const toolName = identifier(block.name ?? block.toolName);
      if (!toolName) return undefined;
      const args = block.arguments && typeof block.arguments === "object" && !Array.isArray(block.arguments) ? block.arguments as Record<string, unknown> : {};
      return { toolCallId: id, toolName, args, state: result ? (result.isError ? "error" : "success") : "running" };
    }
  }
  return undefined;
}

/** Run one action on one tool call of this session and return its bounded answer. */
export async function runToolAction(
  action: { key: string; source: ToolActionSpec; tools: readonly string[] },
  branch: unknown,
  rawContext: unknown,
  signal: AbortSignal = new AbortController().signal,
) {
  const requested = rawContext && typeof rawContext === "object" ? (rawContext as { toolCallId?: unknown }).toolCallId : undefined;
  if (!identifier(requested)) throw new HttpError("Invalid tool call", 400);
  const context = findToolCall(branch, requested);
  if (!context) throw new HttpError("Tool call not found in this session", 404);
  if (action.tools.length && !action.tools.includes(context.toolName)) throw new HttpError("Tool action does not match this tool", 400);
  const result = await action.source.render({ context, signal });
  const markdown = typeof result?.markdown === "string"
    ? result.markdown.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trimEnd().slice(0, TOOL_ACTION_MARKDOWN_LIMIT) : "";
  if (!markdown) throw new Error("Tool action returned no result");
  return { label: line(action.source.label, 80) || line(action.source.title, 200) || action.key, markdown };
}
