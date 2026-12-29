import type { PiWebContribution, PiWebToolCallContext } from "../../src/extensions.js";
import { HttpError } from "../shared/httpError.js";
import { boundedMarkdown, findToolCall, identifier, line, MAX_NOTE_LENGTH, TOOL_ANNOTATION_LIMIT } from "./toolAction.js";

/**
 * The `activity-action` slot: an extension's action on a run of tool calls,
 * the calls a transcript folds into one row. As with `tool-action`, the
 * browser names the calls by id only and each call is read from the session
 * here, so a handler is never given a call the agent did not make.
 */

export type ActivityActionSpec = Extract<PiWebContribution, { slot: "activity-action" }>;

export const ACTIVITY_ACTION_CALL_LIMIT = 200;

/** The session's record of each named call, in the order given, each once. */
export function findToolCalls(branch: unknown, toolCallIds: unknown): PiWebToolCallContext[] | undefined {
  if (!Array.isArray(toolCallIds) || toolCallIds.length === 0 || toolCallIds.length > ACTIVITY_ACTION_CALL_LIMIT) return undefined;
  const ids = new Set<string>();
  for (const id of toolCallIds) {
    if (!identifier(id) || ids.has(id)) return undefined;
    ids.add(id);
  }
  return [...ids].map((id) => {
    const call = findToolCall(branch, id);
    if (!call) throw new HttpError("Tool call not found in this session", 404);
    return call;
  });
}

export type CallNotes = { calls: Array<{ toolCallId: string; note: string }> };

/**
 * Notes on calls of the run: one line each, at most one per call, and only
 * for calls the handler was given. They are returned in the run's order.
 */
export function placeCallNotes(raw: unknown, calls: readonly PiWebToolCallContext[]): CallNotes | undefined {
  const source = raw && typeof raw === "object" ? raw as { target?: unknown; items?: unknown } : undefined;
  const target = source?.target && typeof source.target === "object" ? source.target as { calls?: unknown } : undefined;
  if (target?.calls !== true || !Array.isArray(source?.items)) return undefined;
  const notes = new Map<string, string>();
  const known = new Set(calls.map((call) => call.toolCallId));
  for (const entry of source.items.slice(0, ACTIVITY_ACTION_CALL_LIMIT * 5) as Array<{ toolCallId?: unknown; note?: unknown } | null>) {
    const id = typeof entry?.toolCallId === "string" ? entry.toolCallId : "";
    const note = line(entry?.note, MAX_NOTE_LENGTH);
    if (note && known.has(id) && !notes.has(id)) notes.set(id, note);
  }
  const placed = calls.filter((call) => notes.has(call.toolCallId)).slice(0, TOOL_ANNOTATION_LIMIT)
    .map((call) => ({ toolCallId: call.toolCallId, note: notes.get(call.toolCallId)! }));
  return placed.length ? { calls: placed } : undefined;
}

/** Run one action on a run of this session's tool calls and return its bounded answer. */
export async function runActivityAction(
  action: { key: string; source: ActivityActionSpec },
  branch: unknown,
  rawContext: unknown,
  signal: AbortSignal = new AbortController().signal,
) {
  const requested = rawContext && typeof rawContext === "object" ? (rawContext as { toolCallIds?: unknown }).toolCallIds : undefined;
  const calls = findToolCalls(branch, requested);
  if (!calls) throw new HttpError("Invalid tool calls", 400);
  const result = await action.source.render({ context: { calls }, signal });
  const markdown = boundedMarkdown(result?.markdown);
  const annotations = placeCallNotes(result?.annotations, calls);
  if (!markdown && !annotations) throw new Error("Activity action returned no result");
  return { label: line(action.source.label, 80) || line(action.source.title, 200) || action.key, markdown, ...(annotations ? { annotations } : {}) };
}
