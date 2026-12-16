import type { TranscriptContext } from "@earendil-works/pi-ai";
import {
  collectEntriesForBranchSummary,
  convertToLlm,
  DEFAULT_COMPACTION_SETTINGS,
  findCutPoint,
  prepareBranchEntries,
  serializeConversation,
  type ExtensionContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { branchReplyA, CompactionScenario, id, object, session } from "./scriptedCompactionData.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
export interface SummaryProof {
  readonly version: 1;
  readonly nonce: string;
  readonly ownerSessionId: string;
  readonly scenario: CompactionScenario;
  readonly source: "agent_end:public-session-projection";
  readonly mode: "turn-prefix" | "branch";
  readonly fromId: string;
  readonly targetId: string;
  readonly tokensBefore: number;
  readonly conversationSha256: string;
  readonly conversationBytes: number;
  readonly entryIds: readonly string[];
}
export function assertSummaryProof(
  value: unknown,
  nonce: string,
  ownerSessionId: string,
  scenario: CompactionScenario,
): asserts value is SummaryProof {
  if (
    !object(value) ||
    value.version !== 1 ||
    value.nonce !== nonce ||
    value.ownerSessionId !== ownerSessionId ||
    value.scenario !== scenario ||
    value.source !== "agent_end:public-session-projection" ||
    value.mode !== (scenario === "branchSummaryRetry" ? "branch" : "turn-prefix") ||
    !id(value.fromId) ||
    !id(value.targetId) ||
    typeof value.tokensBefore !== "number" ||
    !Number.isSafeInteger(value.tokensBefore) ||
    value.tokensBefore <= (scenario === "branchSummaryRetry" ? 0 : 20000) ||
    typeof value.conversationSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.conversationSha256) ||
    typeof value.conversationBytes !== "number" ||
    !Number.isSafeInteger(value.conversationBytes) ||
    value.conversationBytes <= 0 ||
    value.conversationBytes > 32768 ||
    !Array.isArray(value.entryIds) ||
    value.entryIds.length < 2 ||
    value.entryIds.length > 32 ||
    value.entryIds.some((value) => !id(value)) ||
    new Set(value.entryIds).size !== value.entryIds.length
  )
    throw new Error("Summary actual public-source proof refused");
  session(ownerSessionId);
}
export function assertSummaryRoutingHistory(
  nativeRoutingId: string,
  ownerSessionId: string,
  attempts: readonly {
    readonly sessionId: string | null;
    readonly ownerSessionId?: string;
    readonly outcome: string;
  }[],
): void {
  session(ownerSessionId);
  if (
    nativeRoutingId === ownerSessionId ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      nativeRoutingId,
    ) ||
    attempts.length > 64 ||
    attempts.filter(
      (value) =>
        value.sessionId === nativeRoutingId &&
        value.ownerSessionId === undefined &&
        value.outcome === "started",
    ).length !== 1 ||
    attempts.some((value) =>
      value.ownerSessionId === ownerSessionId
        ? value.sessionId !== nativeRoutingId || value.outcome !== "error"
        : value.sessionId === nativeRoutingId &&
          (value.ownerSessionId !== undefined || value.outcome !== "started"),
    )
  )
    throw new Error("Native summary routing reused across owners/operations/retired phases");
}
export function captureSummaryProof(
  ctx: Pick<ExtensionContext, "sessionManager" | "getContextUsage">,
  scenario: CompactionScenario,
  nonce: string,
): SummaryProof {
  const manager = ctx.sessionManager;
  const entries = manager.getBranch();
  const usage = ctx.getContextUsage();
  const fromId = manager.getLeafId();
  if (
    !fromId ||
    entries.length > 48 ||
    !usage ||
    typeof usage.tokens !== "number" ||
    !Number.isSafeInteger(usage.tokens)
  )
    throw new Error("Summary actual context/token evidence missing");
  if (
    entries.some(
      (entry) =>
        !["message", "session_info", "model_change", "thinking_level_change"].includes(entry.type),
    )
  )
    throw new Error("Summary setup cannot contain prior edits/compactions");
  let targetId: string;
  let selected: SessionEntry[];
  let conversation: string;
  if (scenario === "branchSummaryRetry") {
    const target = manager
      .getEntries()
      .filter(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          JSON.stringify(entry.message.content) ===
            JSON.stringify([{ type: "text", text: branchReplyA }]),
      );
    if (target.length !== 1) throw new Error("Summary real branch A target absent");
    targetId = target[0]!.id;
    selected = collectEntriesForBranchSummary(manager, fromId, targetId).entries;
    conversation = serializeConversation(
      convertToLlm(
        prepareBranchEntries(
          selected,
          usage.contextWindow - DEFAULT_COMPACTION_SETTINGS.reserveTokens,
        ).messages,
      ),
    );
  } else {
    const cut = findCutPoint(
      entries,
      0,
      entries.length,
      DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
    );
    if (
      !cut.isSplitTurn ||
      cut.turnStartIndex < 0 ||
      entries
        .slice(0, cut.turnStartIndex)
        .some((entry) => entry.type === "message" && entry.message.role !== "system")
    )
      throw new Error("Expected exactly one real split-turn prefix, not two summaries");
    targetId = entries[cut.firstKeptEntryIndex]!.id;
    selected = entries.slice(cut.turnStartIndex, cut.firstKeptEntryIndex);
    const messages = selected.flatMap((entry) =>
      entry.type === "message" && entry.message.role !== "system" ? [entry.message] : [],
    );
    if (messages.filter((message) => message.role === "toolResult").length !== 8)
      throw new Error("Eligible prefix lacks eight actual reads");
    conversation = serializeConversation(convertToLlm(messages));
  }
  const value: SummaryProof = {
    version: 1,
    nonce,
    ownerSessionId: manager.getSessionId(),
    scenario,
    source: "agent_end:public-session-projection",
    mode: scenario === "branchSummaryRetry" ? "branch" : "turn-prefix",
    fromId,
    targetId,
    tokensBefore: usage.tokens,
    conversationSha256: createHash("sha256").update(conversation).digest("hex"),
    conversationBytes: Buffer.byteLength(conversation),
    entryIds: Object.freeze(selected.map((entry) => entry.id)),
  };
  assertSummaryProof(value, nonce, manager.getSessionId(), scenario);
  return Object.freeze(value);
}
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
export function matchesSummaryContext(context: TranscriptContext, proof: SummaryProof): boolean {
  context.messages
    .filter((message) => message.role === "system")
    .forEach(assertImageArtifactSystem);
  const system = context.messages[0];
  if (
    context.messages.length !== 2 ||
    system?.role !== "system" ||
    system.content !== nativeSummarySystem ||
    system.toolsAdded !== undefined ||
    system.toolsRemoved !== undefined ||
    system.sections !== undefined
  )
    return false;
  const turns = context.messages.filter((message) => message.role !== "system");
  const user = turns[0];
  if (
    turns.length !== 1 ||
    user?.role !== "user" ||
    !Array.isArray(user.content) ||
    user.content.length !== 1 ||
    user.content[0]?.type !== "text"
  )
    return false;
  const text = user.content[0].text;
  const begin = proof.mode === "turn-prefix" ? "# Conversation\n" : "<conversation>\n";
  const end = proof.mode === "turn-prefix" ? "\n\n# Instructions\n" : "\n</conversation>\n\n";
  if (!text.startsWith(begin)) return false;
  const boundary = text.indexOf(end, begin.length);
  if (boundary < 0) return false;
  const conversation = text.slice(begin.length, boundary);
  const instructions = text.slice(boundary + end.length);
  const mode =
    instructions ===
    (proof.mode === "turn-prefix" ? nativeTurnPrefixInstructions : nativeBranchInstructions);
  return (
    mode &&
    Buffer.byteLength(conversation) === proof.conversationBytes &&
    createHash("sha256").update(conversation).digest("hex") === proof.conversationSha256
  );
}
