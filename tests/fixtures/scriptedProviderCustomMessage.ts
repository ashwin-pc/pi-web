import type { TranscriptContext } from "@earendil-works/pi-ai";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";

export const customMessagePlan = Object.freeze({
  input: "slow live message kinds",
  final: "streamed prefixstreamed suffix",
});
export const customMessageTimings = Object.freeze({ hook: 650, prefix: 500, hold: 60_000 });
export const customMessageDetails = Object.freeze({
  source: "mock-extension",
  workers: Object.freeze([
    Object.freeze({ sessionId: "mock-worker-1", name: "mock worker", status: "ok" }),
  ]),
});
/** Opaque referenced-session CONTENT, never an owned/routable SDK actor. */
export function customMessagePayload() {
  return {
    customType: "probe",
    content: "hello from an extension",
    display: true,
    details: {
      source: customMessageDetails.source,
      workers: customMessageDetails.workers.map((worker) => ({ ...worker })),
    },
  };
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exactUser(value: unknown, expected: string): boolean {
  return (
    object(value) &&
    value.role === "user" &&
    (value.content === expected ||
      JSON.stringify(value.content) === JSON.stringify([{ type: "text", text: expected }]))
  );
}
export function assertCustomMessageInput(
  text: string,
  source: string,
  mode: unknown,
  idle: boolean,
  busy: boolean,
  admitted: boolean,
): void {
  if (
    text !== customMessagePlan.input ||
    source !== "interactive" ||
    mode !== undefined ||
    !idle ||
    busy ||
    admitted
  )
    throw new Error("Finite custom interactive input refused");
}
export function assertCustomMessageHook(
  prompt: string,
  images: unknown,
  admitted: boolean,
  claimed: boolean,
): void {
  if (
    prompt !== customMessagePlan.input ||
    (images !== undefined && (!Array.isArray(images) || images.length !== 0)) ||
    !admitted ||
    claimed
  )
    throw new Error("Finite custom hook admission refused");
}
export function assertCustomMessageContext(
  messages: TranscriptContext["messages"],
  request: number,
): void {
  messages.filter((item) => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter((item) => item.role !== "system");
  if (
    request !== 1 ||
    turns.length !== 2 ||
    !exactUser(turns[0], customMessagePlan.input) ||
    !exactUser(turns[1], customMessagePayload().content)
  )
    throw new Error("Actual custom-to-user model conversion refused");
}
export function assertCustomMessageRecord(value: unknown): void {
  if (
    !object(value) ||
    value.role !== "custom" ||
    value.customType !== "probe" ||
    value.content !== customMessagePayload().content ||
    value.display !== true ||
    JSON.stringify(value.details) !== JSON.stringify(customMessageDetails) ||
    typeof value.timestamp !== "number" ||
    !Number.isFinite(value.timestamp)
  )
    throw new Error("Actual SDK custom record refused");
}
export function assertCustomAbortedAssistant(
  value: unknown,
  identity: { provider: string; model: string; api: string },
  callback: boolean,
): void {
  if (
    !object(value) ||
    value.role !== "assistant" ||
    value.provider !== identity.provider ||
    value.model !== identity.model ||
    value.api !== identity.api ||
    value.stopReason !== "aborted"
  )
    throw new Error("Actual SDK aborted assistant source refused");
  const encoded = JSON.stringify(value.content);
  // SDK upstream failure uses one empty text block. The provider may abort
  // before start ([]) or during the500ms prefix wait (empty text block).
  const empty = encoded === JSON.stringify([{ type: "text", text: "" }]);
  if (
    callback
      ? !empty &&
        encoded !== "[]" &&
        encoded !== JSON.stringify([{ type: "text", text: customMessagePlan.final }])
      : !empty
  )
    throw new Error("Custom aborted text phase refused");
}
export function assertCustomMessageHistory(
  messages: readonly Record<string, unknown>[],
  identity: { provider: string; model: string; api: string },
  callback: boolean,
): void {
  messages
    .filter((item) => item.role === "system")
    .forEach((item) => assertImageArtifactSystem(item.raw));
  const turns = messages.filter((item) => item.role !== "system");
  if (
    turns.length !== 3 ||
    turns[0]?.role !== "user" ||
    turns[1]?.role !== "custom" ||
    turns[2]?.role !== "assistant" ||
    !exactUser(turns[0]?.raw, customMessagePlan.input)
  )
    throw new Error("Actual custom run history sequence refused");
  assertCustomMessageRecord(turns[1]?.raw);
  assertCustomAbortedAssistant(turns[2]?.raw, identity, callback);
  const ids = messages.map((item) => item.entryId);
  if (
    ids.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error("Custom actual SDK entry identity refused");
}
/** Original fixed timings, with a separate unchanged owned-work deadline. */
export async function customMessageWait(
  stage: "hook" | "prefix" | "hold",
  remaining: () => number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw new Error("Custom signal must be exposed native signal");
  signal?.throwIfAborted();
  const delay = Object.hasOwn(customMessageTimings, stage)
    ? customMessageTimings[stage]
    : undefined;
  if (delay === undefined) throw new Error("Unknown finite custom timing");
  const budget = remaining();
  if (!Number.isSafeInteger(budget) || budget <= 0 || budget > 55_000)
    throw new Error("Custom owned work exhausted");
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const settle = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      error ? reject(error) : resolve();
    };
    const abort = () => settle(new Error("fixture aborted"));
    const timer = setTimeout(() => settle(), delay);
    const deadline = setTimeout(() => settle(new Error("Custom owned work exhausted")), budget);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
  signal?.throwIfAborted();
  remaining();
}
