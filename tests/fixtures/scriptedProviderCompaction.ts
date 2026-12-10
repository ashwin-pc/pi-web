import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ScriptedControl } from "./scriptedProviderControl.js";
import { collectEntriesForBranchSummary, convertToLlm, DEFAULT_COMPACTION_SETTINGS, estimateTokens, findCutPoint, prepareBranchEntries, serializeConversation, type ExtensionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";

/** Four user-approved SDK-only adaptations; no configurable history/gate service. */
export const compactionPlans = Object.freeze({
  compactionSummary: Object.freeze({ input: "compact context", callbacks: 3, preparation: 2, slow: false }),
  compactionAnimation: Object.freeze({ input: "slow compaction foreground task", callbacks: 3, preparation: 2, slow: true }),
  compactionVisual: Object.freeze({ input: "Summarize the launch decisions and supporting evidence.", callbacks: 4, preparation: 3, slow: false }),
  branchSummaryRetry: Object.freeze({ input: "Prepare launch evidence branch A.", callbacks: 5, preparation: 2, slow: false }),
});
export type CompactionScenario = keyof typeof compactionPlans;
export function isCompactionScenario(value: unknown): value is CompactionScenario { return typeof value === "string" && Object.hasOwn(compactionPlans, value); }
export const compactionSeedInput = "Can you add image attachments?";
export const compactionSeedFinal = ("## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n").repeat(18);
export const compactionSummaryText = "Mock compacted context summary.";
export const compactionVisualReply = "Mock response.";
export const branchInputB = "Prepare launch evidence branch B.";
export const branchReplyA = "Launch evidence branch A is ready.";
export const branchReplyB = "Launch evidence branch B is ready.";
export const branchRetryFailure = "summary provider busy (503)";
export const summaryReadIndexes = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7] as const);
export type SummaryReadIndex = typeof summaryReadIndexes[number];
export const summaryReadMarkers = Object.freeze([
  "summary-read-0-start", "summary-read-0-admitted", "summary-read-0-end", "summary-read-1-start", "summary-read-1-admitted", "summary-read-1-end",
  "summary-read-2-start", "summary-read-2-admitted", "summary-read-2-end", "summary-read-3-start", "summary-read-3-admitted", "summary-read-3-end",
  "summary-read-4-start", "summary-read-4-admitted", "summary-read-4-end", "summary-read-5-start", "summary-read-5-admitted", "summary-read-5-end",
  "summary-read-6-start", "summary-read-6-admitted", "summary-read-6-end", "summary-read-7-start", "summary-read-7-admitted", "summary-read-7-end",
] as const);
export function summaryReadMarker(index: SummaryReadIndex, phase: "start" | "admitted" | "end"): typeof summaryReadMarkers[number] {
  if (!summaryReadIndexes.includes(index) || !["start", "admitted", "end"].includes(phase)) throw new Error("Summary finite read phase refused");
  return summaryReadMarkers[index * 3 + ["start", "admitted", "end"].indexOf(phase)]!;
}
function id(value: unknown): value is string { return typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(value); }
function session(value: string): string { if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) throw new Error("Summary actual session ID refused"); return value; }
export type SummarySeedQuery = Readonly<Pick<ScriptedControl, "root" | "nonce" | "binding" | "loadedSessions" | "has" | "visualRegistry" | "attempts">>;
/** Read-only ownership check. Stable paths identify files, never SDK sessions. */
export function assertSummarySeedOwner(control: SummarySeedQuery, ownerSessionId: string, workspace: string): void {
  session(ownerSessionId);
  if (workspace !== join(dirname(control.root), "workspace")) throw new Error("Summary workspace/owner root mismatch");
  const loaded = control.loadedSessions();
  if (loaded.length < 1 || loaded.length > 2 || new Set(loaded.map(row => row.sessionId)).size !== loaded.length
    || loaded.some(row => row.nonce !== control.nonce || row.version !== 1)) throw new Error("Summary loaded owner/nonce cardinality refused");
  const bindings = loaded.map(row => {
    session(row.sessionId); const binding = control.binding(row.sessionId);
    if (binding.version !== 1 || binding.nonce !== control.nonce || binding.sessionId !== row.sessionId) throw new Error("Summary binding owner/nonce refused");
    return binding;
  });
  const owner = bindings.find(row => row.sessionId === ownerSessionId);
  if (!owner || owner.role !== "current" || !isCompactionScenario(owner.scenario) || owner.scenario === "branchSummaryRetry") throw new Error("Summary evidence owner/profile refused");
  const others = bindings.filter(row => row.sessionId !== ownerSessionId);
  if (owner.scenario === "compactionVisual") {
    // The canonical registry already verifies genuine startup/New lineage and source.
    // The starter may omit role; only created.sessionId selects the evidence owner, never a count of current roles.
    const registry = control.visualRegistry();
    if (!registry || registry.plan.nonce !== control.nonce || registry.plan.scenario !== "compactionVisual" || registry.plan.cwd !== workspace
      || registry.root.nonce !== control.nonce || !registry.created || registry.created.nonce !== control.nonce || registry.created.sessionId !== ownerSessionId
      || registry.root.sessionId !== registry.plan.rootId || registry.plan.rootId === ownerSessionId
      || others.length !== 1 || others[0]?.sessionId !== registry.plan.rootId || others[0].scenario !== "compactionVisual" || others[0].role !== undefined && others[0].role !== "current"
      || control.has(registry.plan.rootId, 1, "input") || control.attempts().some(row => row.sessionId === registry.plan.rootId || row.ownerSessionId === registry.plan.rootId)) throw new Error("Summary actual visual created-owner/empty-starter refused");
  } else if (others.length) {
    const older = others[0]!;
    if (owner.scenario !== "compactionAnimation" || older.scenario !== "routingOlder" || older.role !== "older"
      || !control.has(ownerSessionId, 2, "done") || !control.has(older.sessionId, 1, "input") || !control.has(older.sessionId, 1, "done")) throw new Error("Summary finite seeded older ownership refused");
    // Full native older history/startup/attempt proof stays in Host.verifySeededOlder.
  }
}
export function summaryReadPath(index: SummaryReadIndex): string {
  if (!summaryReadIndexes.includes(index)) throw new Error("Summary finite read index refused"); return `compaction-evidence/evidence-${index}.txt`;
}
export function summaryReadText(index: SummaryReadIndex): string {
  if (!summaryReadIndexes.includes(index)) throw new Error("Summary finite read index refused");
  return (`Evidence ${index + 1}: preserve launch decisions, customer needs, and measured outcomes.`.padEnd(95, " ") + "\n").repeat(128);
}
export function summaryReadCallId(sessionId: string, index: SummaryReadIndex): string { if (!summaryReadIndexes.includes(index)) throw new Error("Summary finite read index refused"); return `summary-read-${session(sessionId)}-${index}`; }
export function summaryReadIndex(sessionId: string, callId: unknown): SummaryReadIndex {
  const index = summaryReadIndexes.find(value => summaryReadCallId(sessionId, value) === callId);
  if (index === undefined) throw new Error("Foreign native summary read call"); return index;
}
export function assertSummaryReadCall(sessionId: string, callId: unknown, name: unknown, args: unknown): SummaryReadIndex {
  const index = summaryReadIndex(sessionId, callId);
  if (name !== "read" || JSON.stringify(args) !== JSON.stringify({ path: summaryReadPath(index) })) throw new Error("Summary native read arguments refused"); return index;
}
export function assertSummaryReadResult(index: SummaryReadIndex, result: unknown, isError: unknown): void {
  if (!object(result) || isError !== false || JSON.stringify(result.content) !== JSON.stringify([{ type: "text", text: summaryReadText(index) }])
    || result.details !== undefined && JSON.stringify(result.details) !== "{}") throw new Error("Summary native read result refused");
}
export interface SummaryFileIdentity { readonly dev: number; readonly ino: number; readonly size: number; readonly uid: number; readonly mode: number }
export function inspectSummaryFiles(workspace: string, uid: number, expected?: readonly SummaryFileIdentity[]): readonly SummaryFileIdentity[] {
  for (const path of [workspace, join(workspace, "compaction-evidence")]) {
    const st = lstatSync(path); if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) throw new Error("Summary owned directory refused");
  }
  const observed = summaryReadIndexes.map(index => {
    const path = join(workspace, summaryReadPath(index)); const before = lstatSync(path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== uid || (before.mode & 0o7777) !== 0o600 || before.size !== 12288 || before.size > 16384 || realpathSync(path) !== path) throw new Error("Summary owned input refused");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size || opened.uid !== before.uid || opened.mode !== before.mode || opened.nlink !== 1) throw new Error("Summary input identity changed");
      const bytes = Buffer.alloc(opened.size); let offset = 0;
      while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Summary input truncated"); offset += count; }
      const after = fstatSync(fd); const afterPath = lstatSync(path);
      if (afterPath.isSymbolicLink() || afterPath.dev !== opened.dev || afterPath.ino !== opened.ino || after.nlink !== 1 || after.uid !== opened.uid || after.mode !== opened.mode
        || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || !bytes.equals(Buffer.from(summaryReadText(index)))) throw new Error("Summary input bytes changed");
      return Object.freeze({ dev: opened.dev, ino: opened.ino, size: opened.size, uid: opened.uid, mode: opened.mode });
    } finally { closeSync(fd); }
  });
  if (expected && JSON.stringify(observed) !== JSON.stringify(expected)) throw new Error("Summary owned input provenance changed"); return Object.freeze(observed);
}
export function prepareSummaryFiles(workspace: string, uid: number): readonly SummaryFileIdentity[] {
  mkdirSync(join(workspace, "compaction-evidence"), { mode: 0o700 });
  for (const index of summaryReadIndexes) writeFileSync(join(workspace, summaryReadPath(index)), summaryReadText(index), { flag: "wx", mode: 0o600 });
  return inspectSummaryFiles(workspace, uid);
}
export function summaryOrdinal(scenario: CompactionScenario, request: number): number {
  if (!Number.isSafeInteger(request) || request < 1 || request > compactionPlans[scenario].callbacks) throw new Error("Summary finite callback ordinal refused"); return request;
}
export function isSummaryCallback(scenario: CompactionScenario, request: number): boolean { summaryOrdinal(scenario, request); return request > compactionPlans[scenario].preparation; }
export function summaryInput(scenario: CompactionScenario, request: number): string {
  summaryOrdinal(scenario, request);
  if (scenario === "branchSummaryRetry") return request === 1 ? compactionPlans[scenario].input : branchInputB;
  return scenario === "compactionVisual" && request >= 3 ? compactionPlans[scenario].input : compactionSeedInput;
}
export function summaryOutput(scenario: CompactionScenario, request: number): string {
  summaryOrdinal(scenario, request);
  if (isSummaryCallback(scenario, request)) return compactionSummaryText;
  if (scenario === "branchSummaryRetry") return request === 1 ? branchReplyA : branchReplyB;
  return request === 1 ? "" : request === 2 ? compactionSeedFinal : compactionVisualReply;
}
export function fixtureEstimatedUsage(context: TranscriptContext, output: AssistantMessage): AssistantMessage["usage"] {
  const input = context.messages.reduce((sum, message) => sum + estimateTokens(message), 0); const generated = estimateTokens(output);
  return { input, output: generated, cacheRead: 0, cacheWrite: 0, totalTokens: input + generated, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}
export function assertSummaryAgentContext(context: TranscriptContext, scenario: CompactionScenario, request: number, owner: string, identity: { provider: string; model: string; api: string }): void {
  summaryOrdinal(scenario, request); if (isSummaryCallback(scenario, request)) throw new Error("Summary request is not an ordinary agent turn");
  context.messages.filter(message => message.role === "system").forEach(assertImageArtifactSystem);
  const turns = context.messages.filter(message => message.role !== "system");
  const userText = (value: unknown, text: string) => object(value) && value.role === "user" && JSON.stringify(value.content) === JSON.stringify([{ type: "text", text }]);
  if (scenario === "branchSummaryRetry") {
    if (turns.length !== 1 || !userText(turns[0], summaryInput(scenario, request))) throw new Error("Branch setup must use actual isolated active branches"); return;
  }
  if (!userText(turns[0], compactionSeedInput)) throw new Error("Summary actual seed input missing");
  if (request === 1) { if (turns.length !== 1) throw new Error("Summary seed must start empty"); return; }
  const assistant = turns[1];
  const calls = summaryReadIndexes.map(index => ({ type: "toolCall", id: summaryReadCallId(owner, index), name: "read", arguments: { path: summaryReadPath(index) } }));
  if (assistant?.role !== "assistant" || assistant.provider !== identity.provider || assistant.model !== identity.model || assistant.api !== identity.api || assistant.stopReason !== "toolUse" || JSON.stringify(assistant.content) !== JSON.stringify(calls)) throw new Error("Summary actual native read batch missing");
  for (const index of summaryReadIndexes) {
    const result = turns[index + 2];
    if (result?.role !== "toolResult" || result.toolCallId !== summaryReadCallId(owner, index) || result.toolName !== "read") throw new Error("Summary native result order/identity refused");
    assertSummaryReadResult(index, result, result.isError);
  }
  if (request === 2) { if (turns.length !== 10) throw new Error("Summary read continuation history refused"); return; }
  const final = turns[10];
  if (scenario !== "compactionVisual" || request !== 3 || turns.length !== 12 || final?.role !== "assistant" || final.provider !== identity.provider || final.model !== identity.model || final.api !== identity.api || final.stopReason !== "stop"
    || JSON.stringify(final.content) !== JSON.stringify([{ type: "text", text: compactionSeedFinal }]) || !userText(turns[11], compactionPlans.compactionVisual.input)) throw new Error("Summary visual original prompt/history refused");
}
export function assertEstimatedSummaryUsage(value: unknown): void {
  if (!object(value) || !["input", "output", "cacheRead", "cacheWrite", "totalTokens"].every(key => typeof value[key] === "number" && Number.isSafeInteger(value[key]) && (value[key] as number) >= 0)
    || (value.input as number) <= 0 || value.cacheRead !== 0 || value.cacheWrite !== 0 || value.totalTokens !== (value.input as number) + (value.output as number)
    || JSON.stringify(value.cost) !== JSON.stringify({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 })) throw new Error("Native fixture-estimated usage refused");
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export interface SummaryProof {
  readonly version: 1; readonly nonce: string; readonly ownerSessionId: string; readonly scenario: CompactionScenario;
  readonly source: "agent_end:public-session-projection"; readonly mode: "turn-prefix" | "branch";
  readonly fromId: string; readonly targetId: string; readonly tokensBefore: number;
  readonly conversationSha256: string; readonly conversationBytes: number; readonly entryIds: readonly string[];
}
export function assertSummaryProof(value: unknown, nonce: string, ownerSessionId: string, scenario: CompactionScenario): asserts value is SummaryProof {
  if (!object(value) || Object.keys(value).length !== 12 || Object.keys(value).some(key => !["version", "nonce", "ownerSessionId", "scenario", "source", "mode", "fromId", "targetId", "tokensBefore", "conversationSha256", "conversationBytes", "entryIds"].includes(key))
    || value.version !== 1 || value.nonce !== nonce || value.ownerSessionId !== ownerSessionId || value.scenario !== scenario
    || value.source !== "agent_end:public-session-projection" || value.mode !== (scenario === "branchSummaryRetry" ? "branch" : "turn-prefix")
    || !id(value.fromId) || !id(value.targetId) || typeof value.tokensBefore !== "number" || !Number.isSafeInteger(value.tokensBefore) || value.tokensBefore <= (scenario === "branchSummaryRetry" ? 0 : 20000)
    || typeof value.conversationSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.conversationSha256)
    || typeof value.conversationBytes !== "number" || !Number.isSafeInteger(value.conversationBytes) || value.conversationBytes <= 0 || value.conversationBytes > 32768
    || !Array.isArray(value.entryIds) || value.entryIds.length < 2 || value.entryIds.length > 32 || value.entryIds.some(value => !id(value)) || new Set(value.entryIds).size !== value.entryIds.length) throw new Error("Summary actual public-source proof refused");
  session(ownerSessionId);
}
/** Read-only operation accounting; a routing UUID is never a physical-session alias. */
export function assertSummaryRoutingHistory(nativeRoutingId: string, ownerSessionId: string, attempts: readonly { readonly sessionId: string | null; readonly ownerSessionId?: string; readonly outcome: string }[]): void {
  session(ownerSessionId);
  if (nativeRoutingId === ownerSessionId || !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(nativeRoutingId) || attempts.length > 64
    || attempts.filter(value => value.sessionId === nativeRoutingId && value.ownerSessionId === undefined && value.outcome === "started").length !== 1
    || attempts.some(value => value.ownerSessionId === ownerSessionId ? value.sessionId !== nativeRoutingId || value.outcome !== "error"
      : value.sessionId === nativeRoutingId && (value.ownerSessionId !== undefined || value.outcome !== "started"))) throw new Error("Native summary routing reused across owners/operations/retired phases");
}
export function captureSummaryProof(ctx: Pick<ExtensionContext, "sessionManager" | "getContextUsage">, scenario: CompactionScenario, nonce: string): SummaryProof {
  const manager = ctx.sessionManager; const entries = manager.getBranch(); const usage = ctx.getContextUsage(); const fromId = manager.getLeafId();
  if (!fromId || entries.length > 48 || !usage || typeof usage.tokens !== "number" || !Number.isSafeInteger(usage.tokens)) throw new Error("Summary actual context/token evidence missing");
  if (entries.some(entry => !["message", "session_info", "model_change", "thinking_level_change"].includes(entry.type))) throw new Error("Summary setup cannot contain prior edits/compactions");
  let targetId: string; let selected: SessionEntry[]; let conversation: string;
  if (scenario === "branchSummaryRetry") {
    const target = manager.getEntries().filter(entry => entry.type === "message" && entry.message.role === "assistant" && JSON.stringify(entry.message.content) === JSON.stringify([{ type: "text", text: branchReplyA }]));
    if (target.length !== 1) throw new Error("Summary real branch A target absent"); targetId = target[0]!.id;
    selected = collectEntriesForBranchSummary(manager, fromId, targetId).entries;
    conversation = serializeConversation(convertToLlm(prepareBranchEntries(selected, usage.contextWindow - DEFAULT_COMPACTION_SETTINGS.reserveTokens).messages));
  } else {
    const cut = findCutPoint(entries, 0, entries.length, DEFAULT_COMPACTION_SETTINGS.keepRecentTokens);
    if (!cut.isSplitTurn || cut.turnStartIndex < 0 || entries.slice(0, cut.turnStartIndex).some(entry => entry.type === "message" && entry.message.role !== "system")) throw new Error("Expected exactly one real split-turn prefix, not two summaries");
    targetId = entries[cut.firstKeptEntryIndex]!.id; selected = entries.slice(cut.turnStartIndex, cut.firstKeptEntryIndex);
    const messages = selected.flatMap(entry => entry.type === "message" && entry.message.role !== "system" ? [entry.message] : []);
    if (messages.filter(message => message.role === "toolResult").length !== 8) throw new Error("Eligible prefix lacks eight actual reads");
    conversation = serializeConversation(convertToLlm(messages));
  }
  const value: SummaryProof = { version: 1, nonce, ownerSessionId: manager.getSessionId(), scenario, source: "agent_end:public-session-projection", mode: scenario === "branchSummaryRetry" ? "branch" : "turn-prefix", fromId, targetId, tokensBefore: usage.tokens,
    conversationSha256: createHash("sha256").update(conversation).digest("hex"), conversationBytes: Buffer.byteLength(conversation), entryIds: Object.freeze(selected.map(entry => entry.id)) };
  assertSummaryProof(value, nonce, manager.getSessionId(), scenario); return Object.freeze(value);
}
// Validation literals only, pinned to public SDK0.87.1 summarization source; never injected into model context.
export const nativeSummarySystem = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;
export const nativeTurnPrefixInstructions = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`;
export const nativeBranchInstructions = `Create a structured summary of this conversation branch for context when returning later.

Use this EXACT format:

## Goal
[What was the user trying to accomplish in this branch?]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Work that was started but not finished]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [What should happen next to continue this work]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;
/** Compare a genuine SDK-generated summary request; never manufacture/replace its context or routing ID. */
export function matchesSummaryContext(context: TranscriptContext, proof: SummaryProof): boolean {
  context.messages.filter(message => message.role === "system").forEach(assertImageArtifactSystem);
  const system = context.messages[0];
  if (context.messages.length !== 2 || system?.role !== "system" || system.content !== nativeSummarySystem || system.toolsAdded !== undefined || system.toolsRemoved !== undefined || system.sections !== undefined) return false;
  const turns = context.messages.filter(message => message.role !== "system"); const user = turns[0];
  if (turns.length !== 1 || user?.role !== "user" || !Array.isArray(user.content) || user.content.length !== 1 || user.content[0]?.type !== "text") return false;
  const text = user.content[0].text;
  const begin = proof.mode === "turn-prefix" ? "# Conversation\n" : "<conversation>\n";
  const end = proof.mode === "turn-prefix" ? "\n\n# Instructions\n" : "\n</conversation>\n\n";
  if (!text.startsWith(begin)) return false; const boundary = text.indexOf(end, begin.length); if (boundary < 0) return false;
  const conversation = text.slice(begin.length, boundary); const instructions = text.slice(boundary + end.length);
  const mode = instructions === (proof.mode === "turn-prefix" ? nativeTurnPrefixInstructions : nativeBranchInstructions);
  return mode && Buffer.byteLength(conversation) === proof.conversationBytes && createHash("sha256").update(conversation).digest("hex") === proof.conversationSha256;
}
