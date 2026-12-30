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
export const TOOL_ANNOTATION_LIMIT = 200;
export const MAX_NOTE_LENGTH = 300;
/** Entries read from a handler's list before giving up; most of a broken list is not worth scanning. */
const MAX_ANNOTATION_ENTRIES = 1_000;
const MAX_TOOLS = 50;
const MAX_IDENTIFIER_LENGTH = 200;

/** One printable line, or undefined. Tool names and call ids are identifiers, never prose. */
export function identifier(value: unknown) {
  if (typeof value !== "string" || !value || value.length > MAX_IDENTIFIER_LENGTH || value !== value.trim()) return undefined;
  return /[\u0000-\u001F\u007F]/.test(value) ? undefined : value;
}

export const line = (value: unknown, limit: number) => typeof value === "string"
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

/** An answer's Markdown without control characters, cut at the slot's limit. */
export function boundedMarkdown(value: unknown) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trimEnd().slice(0, TOOL_ACTION_MARKDOWN_LIMIT) : "";
}

export type LocatedAnnotations = { arg: string; items: Array<{ start: number; end: number; note: string }> };

/**
 * Notes on exact quotes from one argument of the call. Each quote is looked
 * for in the argument as the session holds it, after the quote before it, so
 * the browser is given positions in text the agent really sent. A quote that
 * is not there, or that is out of order, is left out. So is the whole list
 * when the argument is not text: other targets are not marked yet.
 */
export function locateAnnotations(raw: unknown, args: Record<string, unknown>): LocatedAnnotations | undefined {
  const source = raw && typeof raw === "object" ? raw as { target?: unknown; items?: unknown } : undefined;
  const target = source?.target && typeof source.target === "object" ? source.target as { arg?: unknown } : undefined;
  const arg = identifier(target?.arg);
  const text = arg && Object.hasOwn(args, arg) ? args[arg] : undefined;
  if (!arg || typeof text !== "string" || !Array.isArray(source?.items)) return undefined;
  const items: LocatedAnnotations["items"] = [];
  let from = 0;
  for (const entry of source.items.slice(0, MAX_ANNOTATION_ENTRIES) as Array<{ quote?: unknown; note?: unknown } | null>) {
    const quote = typeof entry?.quote === "string" ? entry.quote.trim() : "";
    const note = line(entry?.note, MAX_NOTE_LENGTH);
    const start = quote && note ? text.indexOf(quote, from) : -1;
    if (start < 0) continue;
    from = start + quote.length;
    items.push({ start, end: from, note: note! });
    if (items.length === TOOL_ANNOTATION_LIMIT) break;
  }
  return items.length ? { arg, items } : undefined;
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
  const markdown = boundedMarkdown(result?.markdown);
  const annotations = locateAnnotations(result?.annotations, context.args);
  if (!markdown && !annotations) throw new Error("Tool action returned no result");
  return { label: line(action.source.label, 80) || line(action.source.title, 200) || action.key, markdown, ...(annotations ? { annotations } : {}) };
}
