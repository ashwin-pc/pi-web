import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ScriptedControl } from "./scriptedProviderControl.js";
export const compactionPlans = Object.freeze({
  compactionSummary: Object.freeze({
    input: "compact context",
    callbacks: 3,
    preparation: 2,
    slow: false,
  }),
  compactionAnimation: Object.freeze({
    input: "slow compaction foreground task",
    callbacks: 3,
    preparation: 2,
    slow: true,
  }),
  compactionVisual: Object.freeze({
    input: "Summarize the launch decisions and supporting evidence.",
    callbacks: 4,
    preparation: 3,
    slow: false,
  }),
  branchSummaryRetry: Object.freeze({
    input: "Prepare launch evidence branch A.",
    callbacks: 5,
    preparation: 2,
    slow: false,
  }),
});
export type CompactionScenario = keyof typeof compactionPlans;
export function isCompactionScenario(value: unknown): value is CompactionScenario {
  return typeof value === "string" && Object.hasOwn(compactionPlans, value);
}
export const compactionSeedInput = "Can you add image attachments?";
export const compactionSeedFinal =
  "## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n".repeat(
    18,
  );
export const compactionSummaryText = "Mock compacted context summary.";
export const compactionVisualReply = "Mock response.";
export const branchInputB = "Prepare launch evidence branch B.";
export const branchReplyA = "Launch evidence branch A is ready.";
export const branchReplyB = "Launch evidence branch B is ready.";
export const branchRetryFailure = "summary provider busy (503)";
export const summaryReadIndexes = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7] as const);
export type SummaryReadIndex = (typeof summaryReadIndexes)[number];
export const summaryReadMarkers = Object.freeze([
  "summary-read-0-start",
  "summary-read-0-admitted",
  "summary-read-0-end",
  "summary-read-1-start",
  "summary-read-1-admitted",
  "summary-read-1-end",
  "summary-read-2-start",
  "summary-read-2-admitted",
  "summary-read-2-end",
  "summary-read-3-start",
  "summary-read-3-admitted",
  "summary-read-3-end",
  "summary-read-4-start",
  "summary-read-4-admitted",
  "summary-read-4-end",
  "summary-read-5-start",
  "summary-read-5-admitted",
  "summary-read-5-end",
  "summary-read-6-start",
  "summary-read-6-admitted",
  "summary-read-6-end",
  "summary-read-7-start",
  "summary-read-7-admitted",
  "summary-read-7-end",
] as const);
export function summaryReadMarker(
  index: SummaryReadIndex,
  phase: "start" | "admitted" | "end",
): (typeof summaryReadMarkers)[number] {
  if (!summaryReadIndexes.includes(index) || !["start", "admitted", "end"].includes(phase))
    throw new Error("Summary finite read phase refused");
  return summaryReadMarkers[index * 3 + ["start", "admitted", "end"].indexOf(phase)]!;
}
export function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(value);
}
export function session(value: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value))
    throw new Error("Summary actual session ID refused");
  return value;
}
export type SummarySeedQuery = Readonly<
  Pick<ScriptedControl, "root" | "nonce" | "binding" | "loadedSessions" | "has" | "attempts">
>;
export function assertSummarySeedOwner(
  control: SummarySeedQuery,
  ownerSessionId: string,
  workspace: string,
): void {
  session(ownerSessionId);
  if (workspace !== join(dirname(control.root), "workspace"))
    throw new Error("Summary workspace/owner root mismatch");
  const loaded = control.loadedSessions();
  if (
    loaded.length < 1 ||
    loaded.length > 2 ||
    new Set(loaded.map((row) => row.sessionId)).size !== loaded.length ||
    loaded.some((row) => row.nonce !== control.nonce || row.version !== 1)
  )
    throw new Error("Summary loaded owner/nonce cardinality refused");
  const bindings = loaded.map((row) => {
    session(row.sessionId);
    const binding = control.binding(row.sessionId);
    if (
      binding.version !== 1 ||
      binding.nonce !== control.nonce ||
      binding.sessionId !== row.sessionId
    )
      throw new Error("Summary binding owner/nonce refused");
    return binding;
  });
  const owner = bindings.find((row) => row.sessionId === ownerSessionId);
  if (
    !owner ||
    owner.role !== "current" ||
    !isCompactionScenario(owner.scenario) ||
    owner.scenario === "branchSummaryRetry"
  )
    throw new Error("Summary evidence owner/profile refused");
  const others = bindings.filter((row) => row.sessionId !== ownerSessionId);
  if (others.length) {
    const older = others[0]!;
    if (
      owner.scenario !== "compactionAnimation" ||
      older.scenario !== "routingOlder" ||
      older.role !== "older" ||
      !control.has(ownerSessionId, 2, "done") ||
      !control.has(older.sessionId, 1, "input") ||
      !control.has(older.sessionId, 1, "done")
    )
      throw new Error("Summary finite seeded older ownership refused");
    // Full native older history/startup/attempt proof stays in Host.verifySeededOlder.
  }
}
export function summaryReadPath(index: SummaryReadIndex): string {
  if (!summaryReadIndexes.includes(index)) throw new Error("Summary finite read index refused");
  return `compaction-evidence/evidence-${index}.txt`;
}
export function summaryReadText(index: SummaryReadIndex): string {
  if (!summaryReadIndexes.includes(index)) throw new Error("Summary finite read index refused");
  return (
    `Evidence ${index + 1}: preserve launch decisions, customer needs, and measured outcomes.`.padEnd(
      95,
      " ",
    ) + "\n"
  ).repeat(128);
}
export function summaryReadCallId(sessionId: string, index: SummaryReadIndex): string {
  if (!summaryReadIndexes.includes(index)) throw new Error("Summary finite read index refused");
  return `summary-read-${session(sessionId)}-${index}`;
}
export function summaryReadIndex(sessionId: string, callId: unknown): SummaryReadIndex {
  const index = summaryReadIndexes.find((value) => summaryReadCallId(sessionId, value) === callId);
  if (index === undefined) throw new Error("Foreign native summary read call");
  return index;
}
export function assertSummaryReadCall(
  sessionId: string,
  callId: unknown,
  name: unknown,
  args: unknown,
): SummaryReadIndex {
  const index = summaryReadIndex(sessionId, callId);
  if (name !== "read" || JSON.stringify(args) !== JSON.stringify({ path: summaryReadPath(index) }))
    throw new Error("Summary native read arguments refused");
  return index;
}
export function assertSummaryReadResult(
  index: SummaryReadIndex,
  result: unknown,
  isError: unknown,
): void {
  if (
    !object(result) ||
    isError !== false ||
    JSON.stringify(result.content) !==
      JSON.stringify([{ type: "text", text: summaryReadText(index) }]) ||
    (result.details !== undefined && JSON.stringify(result.details) !== "{}")
  )
    throw new Error("Summary native read result refused");
}
export function summaryOrdinal(scenario: CompactionScenario, request: number): number {
  if (
    !Number.isSafeInteger(request) ||
    request < 1 ||
    request > compactionPlans[scenario].callbacks
  )
    throw new Error("Summary finite callback ordinal refused");
  return request;
}
export function isSummaryCallback(scenario: CompactionScenario, request: number): boolean {
  summaryOrdinal(scenario, request);
  return request > compactionPlans[scenario].preparation;
}
export function summaryInput(scenario: CompactionScenario, request: number): string {
  summaryOrdinal(scenario, request);
  if (scenario === "branchSummaryRetry")
    return request === 1 ? compactionPlans[scenario].input : branchInputB;
  return scenario === "compactionVisual" && request >= 3
    ? compactionPlans[scenario].input
    : compactionSeedInput;
}
export function summaryOutput(scenario: CompactionScenario, request: number): string {
  summaryOrdinal(scenario, request);
  if (isSummaryCallback(scenario, request)) return compactionSummaryText;
  if (scenario === "branchSummaryRetry") return request === 1 ? branchReplyA : branchReplyB;
  return request === 1 ? "" : request === 2 ? compactionSeedFinal : compactionVisualReply;
}
export function fixtureEstimatedUsage(
  context: TranscriptContext,
  output: AssistantMessage,
): AssistantMessage["usage"] {
  const input = context.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  const generated = estimateTokens(output);
  return {
    input,
    output: generated,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + generated,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}
export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export interface SummaryFileIdentity {
  readonly path: string;
}
export function inspectSummaryFiles(
  workspace: string,
  expected?: readonly SummaryFileIdentity[],
): readonly SummaryFileIdentity[] {
  return summaryReadIndexes.map((index, position) => {
    const path = join(workspace, summaryReadPath(index));
    if (expected && expected[position]?.path !== path)
      throw new Error("Summary source belongs to another workspace");
    if (readFileSync(path, "utf8") !== summaryReadText(index))
      throw new Error("SDK summary input file contents changed");
    return { path };
  });
}
export function prepareSummaryFiles(workspace: string): readonly SummaryFileIdentity[] {
  mkdirSync(join(workspace, "compaction-evidence"), { recursive: true });
  for (const index of summaryReadIndexes)
    writeFileSync(join(workspace, summaryReadPath(index)), summaryReadText(index));
  return inspectSummaryFiles(workspace);
}
