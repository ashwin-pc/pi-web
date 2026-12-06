import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";

/** Closed owner selection, fixed before construction; never a duration/URL/environment override. */
export type SdkBudgetProfile = "standard" | "quietElapsed";
export interface QuietElapsedInputPlan { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly profile: "quietElapsed" }
export const quietElapsedPlan = Object.freeze({ input: "quiet runtime", work: 65_000, life: 85_000, hold: 60_000, body: 60_000, firstAssertion: 45_000 });
export function sdkBudgetLimits(profile: SdkBudgetProfile): Readonly<{ work: number; life: number }> {
  if (profile === "standard") return { work: 35_000, life: 55_000 };
  if (profile === "quietElapsed") return quietElapsedPlan;
  throw new Error("Unknown closed SDK budget profile");
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function id(value: unknown): value is string { return typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(value); }
export function assertQuietElapsedPlan(value: unknown, nonce: string, sessionId: string): void {
  if (!object(value) || Object.keys(value).sort().join(",") !== "nonce,profile,sessionId,version" || value.version !== 1
    || value.nonce !== nonce || value.sessionId !== sessionId || value.profile !== "quietElapsed" || !id(sessionId)) throw new Error("Quiet elapsed canonical plan refused");
}
export function assertQuietContext(messages: readonly unknown[], request: number, signal: unknown): void {
  if (!(signal instanceof AbortSignal) || signal.aborted || request !== 1) throw new Error("Quiet actual native signal/ordinal refused");
  const turns = messages.filter(message => { if (!object(message)) throw new Error("Quiet context row refused"); if (message.role === "system") { assertImageArtifactSystem(message); return false; } return true; });
  const user = turns[0];
  if (turns.length !== 1 || !object(user) || user.role !== "user" || (typeof user.content === "string" ? user.content !== quietElapsedPlan.input
    : JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: quietElapsedPlan.input }]))) throw new Error("Quiet unseeded actual user context refused");
}
export interface QuietHello { readonly receivedAt: number; readonly payload: unknown }
export interface QuietEvent { readonly receivedAt: number; readonly payload: unknown }
/** Read-only same-serving-process proof, NOT restart or disk-flush durability.
 * inputAt/stopAt are public Request.timing().startTime network epochs; receivedAt
 * records Node observation delivery only. Compare ISO millisecond timestamps at
 * their own precision; the >=30s silence requirement is never rounded down. */
export function assertQuietObservations(current: string, older: string, inputAt: number, stopAt: number, hellos: readonly QuietHello[], events: readonly QuietEvent[]): void {
  if (!id(current) || !id(older) || current === older || !Number.isFinite(inputAt) || inputAt <= 0 || !Number.isFinite(stopAt) || stopAt <= inputAt
    || hellos.length !== 4 || events.length > 16) throw new Error("Quiet role/phase/count refused");
  const states = hellos.map(row => { if (!object(row.payload)) throw new Error("Quiet hello missing"); return row.payload; });
  if (states.map(row => row.sessionId).join(",") !== [current, current, older, current].join(",")) throw new Error("Quiet native navigation order refused");
  if (states[0]!.sessionName !== "Current mock session" || states[2]!.sessionName !== "Older mock session") throw new Error("Quiet public role names refused");
  const reloaded = states[1]!; const restored = states[3]!;
  const start = Date.parse(String(reloaded.runtimeStartedAt)); const last = Date.parse(String(reloaded.runtimeLastActivityAt));
  if (!Number.isFinite(start) || !Number.isFinite(last) || start < Math.floor(inputAt) || last < start || last > hellos[1]!.receivedAt
    || hellos[1]!.receivedAt - last < 30_000 || stopAt - inputAt < 30_000
    || reloaded.runtimeStartedAt !== restored.runtimeStartedAt || reloaded.runtimeLastActivityAt !== restored.runtimeLastActivityAt
    || typeof reloaded.sessionFile !== "string" || reloaded.sessionFile !== restored.sessionFile || reloaded.sessionFile === states[2]!.sessionFile) throw new Error("Quiet genuine live activity/time-map continuity refused");
  for (const state of [reloaded, restored]) {
    const runtime = state.runtime;
    if (!object(runtime) || runtime.isRunning !== true || runtime.startedAt !== reloaded.runtimeStartedAt || runtime.lastActivityAt !== reloaded.runtimeLastActivityAt
      || runtime.pendingMessageCount !== 0 || state.isStreaming !== true) throw new Error("Quiet active native runtime refused");
  }
  const oldRuntime = states[2]!.runtime;
  if (!object(oldRuntime) || oldRuntime.isRunning !== false || oldRuntime.startedAt !== undefined || oldRuntime.lastActivityAt !== undefined) throw new Error("Quiet older runtime not empty");
  let starts = 0;
  for (const row of events) {
    if (!object(row.payload) || row.payload.sessionId !== current || !object(row.payload.event)) throw new Error("Quiet actual event identity refused");
    const event = row.payload.event;
    if (event.type === "agent_start") { starts++; if (Date.parse(String(event.startedAt)) !== start || row.receivedAt < Math.floor(inputAt)) throw new Error("Quiet native start clock refused"); }
    if (row.receivedAt < stopAt && event.type === "message_update") {
      const delta = event.assistantMessageEvent;
      if (!object(delta) || delta.type !== "start") throw new Error("Quiet model emitted activity while held");
    }
    if (event.type === "message_end" && object(event.message) && event.message.role === "system") assertImageArtifactSystem(event.message);
    if (row.receivedAt < stopAt && (event.type === "message_end" && (!object(event.message) || !["user", "system"].includes(String(event.message.role)))
      || ["turn_end", "agent_end", "agent_settled", "tool_execution_start", "tool_execution_update", "tool_execution_end"].includes(String(event.type)))) throw new Error(`Quiet ended/updated before original Stop: type=${String(event.type)}; role=${object(event.message) ? String(event.message.role) : "none"}; receivedAt=${row.receivedAt}; inputAt=${inputAt}; stopAt=${stopAt}`);
  }
  if (starts !== 1) throw new Error("Quiet genuine single agent start missing");
}
