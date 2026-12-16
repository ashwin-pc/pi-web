import type { TranscriptContext } from "@earendil-works/pi-ai";
import {
  assertSummaryReadResult,
  compactionPlans,
  CompactionScenario,
  compactionSeedFinal,
  compactionSeedInput,
  isSummaryCallback,
  object,
  summaryInput,
  summaryOrdinal,
  summaryReadCallId,
  summaryReadIndexes,
  summaryReadPath,
} from "./scriptedCompactionData.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
export function assertSummaryAgentContext(
  context: TranscriptContext,
  scenario: CompactionScenario,
  request: number,
  owner: string,
  identity: { provider: string; model: string; api: string },
): void {
  summaryOrdinal(scenario, request);
  if (isSummaryCallback(scenario, request))
    throw new Error("Summary request is not an ordinary agent turn");
  context.messages
    .filter((message) => message.role === "system")
    .forEach(assertImageArtifactSystem);
  const turns = context.messages.filter((message) => message.role !== "system");
  const userText = (value: unknown, text: string) =>
    object(value) &&
    value.role === "user" &&
    JSON.stringify(value.content) === JSON.stringify([{ type: "text", text }]);
  if (scenario === "branchSummaryRetry") {
    if (turns.length !== 1 || !userText(turns[0], summaryInput(scenario, request)))
      throw new Error("Branch setup must use actual isolated active branches");
    return;
  }
  if (!userText(turns[0], compactionSeedInput))
    throw new Error("Summary actual seed input missing");
  if (request === 1) {
    if (turns.length !== 1) throw new Error("Summary seed must start empty");
    return;
  }
  const assistant = turns[1];
  const calls = summaryReadIndexes.map((index) => ({
    type: "toolCall",
    id: summaryReadCallId(owner, index),
    name: "read",
    arguments: { path: summaryReadPath(index) },
  }));
  if (
    assistant?.role !== "assistant" ||
    assistant.provider !== identity.provider ||
    assistant.model !== identity.model ||
    assistant.api !== identity.api ||
    assistant.stopReason !== "toolUse" ||
    JSON.stringify(assistant.content) !== JSON.stringify(calls)
  )
    throw new Error("Summary actual native read batch missing");
  for (const index of summaryReadIndexes) {
    const result = turns[index + 2];
    if (
      result?.role !== "toolResult" ||
      result.toolCallId !== summaryReadCallId(owner, index) ||
      result.toolName !== "read"
    )
      throw new Error("Summary native result order/identity refused");
    assertSummaryReadResult(index, result, result.isError);
  }
  if (request === 2) {
    if (turns.length !== 10) throw new Error("Summary read continuation history refused");
    return;
  }
  const final = turns[10];
  if (
    scenario !== "compactionVisual" ||
    request !== 3 ||
    turns.length !== 12 ||
    final?.role !== "assistant" ||
    final.provider !== identity.provider ||
    final.model !== identity.model ||
    final.api !== identity.api ||
    final.stopReason !== "stop" ||
    JSON.stringify(final.content) !==
      JSON.stringify([{ type: "text", text: compactionSeedFinal }]) ||
    !userText(turns[11], compactionPlans.compactionVisual.input)
  )
    throw new Error("Summary visual original prompt/history refused");
}
export function assertEstimatedSummaryUsage(value: unknown): void {
  if (
    !object(value) ||
    !["input", "output", "cacheRead", "cacheWrite", "totalTokens"].every(
      (key) =>
        typeof value[key] === "number" &&
        Number.isSafeInteger(value[key]) &&
        (value[key] as number) >= 0,
    ) ||
    (value.input as number) <= 0 ||
    value.cacheRead !== 0 ||
    value.cacheWrite !== 0 ||
    value.totalTokens !== (value.input as number) + (value.output as number) ||
    JSON.stringify(value.cost) !==
      JSON.stringify({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 })
  )
    throw new Error("Native fixture-estimated usage refused");
}
