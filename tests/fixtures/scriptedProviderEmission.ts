import { commandInputChunks, isCommandInputScenario } from "./scriptedProviderCommandInput.js";
import {
  compactionPlans,
  isCompactionScenario,
  isSummaryCallback,
  summaryReadCallId,
  summaryReadIndexes,
  summaryReadPath,
} from "./scriptedProviderCompaction.js";
import { markdownWait } from "./scriptedProviderContexts.js";
import {
  adjacentTextParts,
  checkSignal,
  isQueueScenario,
  plans,
  ScriptedControl,
  seededPlan,
  type Binding,
} from "./scriptedProviderControl.js";
import { customMessageWait } from "./scriptedProviderCustomMessage.js";
import {
  isMarkdownScenario,
  markdownRead,
  markdownResponseChunks,
  markdownResponseDelay,
  markdownToolCallId,
} from "./scriptedProviderMarkdown.js";
import {
  isNativeToolScenario,
  nativeToolCalls,
  nativeToolContent,
  nativeToolPacing,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import type { ScriptedWriter } from "./scriptedProviderWriter.js";

type Reply = {
  control: ScriptedControl;
  binding: Binding;
  request: number;
  finalText: string;
  writer: ScriptedWriter;
  signal?: AbortSignal;
};

async function emitNative(reply: Reply): Promise<void> {
  const { control, binding, request, writer, signal } = reply;
  if (!isNativeToolScenario(binding.scenario)) throw new Error("Expected native tool scenario");
  const kind = nativeToolPlans[binding.scenario].kind;
  const calls = nativeToolCalls(kind, request, binding.sessionId);
  const pacing = nativeToolPacing(kind, calls.length > 0);
  if (pacing.beforeContent) await markdownWait(pacing.beforeContent, control, signal);
  for (const part of nativeToolContent(kind, request, binding.sessionId)) {
    if (part.type === "text") {
      writer.text(part.text);
      if (pacing.afterText) await markdownWait(pacing.afterText, control, signal);
    } else writer.tool(part);
  }
  writer.output.stopReason = calls.length ? "toolUse" : "stop";
}

async function emitMarkdown(reply: Reply): Promise<void> {
  const { control, binding, request, writer, signal } = reply;
  if (!isMarkdownScenario(binding.scenario)) throw new Error("Expected Markdown scenario");
  const index = writer.startText();
  for (const [chunk, delta] of markdownResponseChunks(binding.scenario, request).entries()) {
    checkSignal(signal);
    control.remaining();
    writer.textDelta(index, delta);
    const delay = markdownResponseDelay(binding.scenario, request, chunk);
    if (delay) await markdownWait(delay, control, signal);
  }
  writer.endText(index);
  if (request === 2) {
    writer.tool({
      type: "toolCall",
      id: markdownToolCallId(binding.sessionId),
      name: "read",
      arguments: { path: markdownRead.path },
    });
    writer.output.stopReason = "toolUse";
  }
}

async function emitOrdinary(reply: Reply): Promise<void> {
  const { control, binding, request, writer, signal, finalText } = reply;
  const index = writer.startText();
  const heldPrefix =
    ["stream", "abort", "legacyAbort", "slowTask"].includes(binding.scenario) ||
    (binding.scenario === "routingRoot" && request === 2);
  if (heldPrefix) {
    const prefix = "Prefix — ";
    writer.textDelta(index, prefix);
    control.mark(binding.sessionId, request, "prefix");
    await control.waitGate(binding.sessionId, request, "model", signal);
    checkSignal(signal);
    if (!finalText.startsWith(prefix)) throw new Error("Replacement does not preserve held prefix");
    writer.textDelta(index, finalText.slice(prefix.length));
  } else writer.textDelta(index, finalText);
  writer.endText(index);
  if (binding.scenario === "streamFollow" && request === 2) {
    control.mark(binding.sessionId, request, "prefix");
    await control.waitGate(binding.sessionId, request, "finish", signal);
    checkSignal(signal);
  }
}

export async function emitScriptedResponse(reply: Reply): Promise<void> {
  const { control, binding, request, writer, signal } = reply;
  const { sessionId, scenario } = binding;
  const seeded = seededPlan(scenario);
  if (isCompactionScenario(scenario) && isSummaryCallback(scenario, request)) {
    if (compactionPlans[scenario].slow) await markdownWait(5000, control, signal);
    if (scenario === "branchSummaryRetry") await markdownWait(500, control, signal);
  }
  if (
    scenario === "quietRuntime" ||
    (isQueueScenario(scenario) && request === 1) ||
    (seeded?.gate === "before-final" && request === 2)
  ) {
    control.mark(sessionId, request, "held");
    await control.waitGate(sessionId, request, "model", signal);
    checkSignal(signal);
  }
  if (scenario === "thinkingCard" || scenario === "apiEventStream") {
    writer.thinking([plans.thinkingCard.heading, plans.thinkingCard.body]);
    control.mark(sessionId, request, "thinking-prefix");
    if (scenario === "apiEventStream")
      await markdownWait(plans.thinkingCardAutomatic.automaticMilliseconds, control, signal);
    else await control.waitGate(sessionId, request, "model", signal);
    checkSignal(signal);
    writer.endThinking();
  }
  writer.output.stopReason = "stop";
  if (isNativeToolScenario(scenario)) await emitNative(reply);
  else if (isCompactionScenario(scenario) && scenario !== "branchSummaryRetry" && request === 1) {
    for (const index of summaryReadIndexes)
      writer.tool({
        type: "toolCall",
        id: summaryReadCallId(sessionId, index),
        name: "read",
        arguments: { path: summaryReadPath(index) },
      });
    writer.output.stopReason = "toolUse";
  } else if (isCommandInputScenario(scenario)) {
    const index = writer.startText();
    for (const delta of commandInputChunks(scenario, request)) {
      checkSignal(signal);
      control.remaining();
      writer.textDelta(index, delta);
    }
    writer.endText(index);
  } else if (isMarkdownScenario(scenario) && request > 1) await emitMarkdown(reply);
  else if (scenario === "customMessageCard") {
    const index = writer.startText();
    await customMessageWait("prefix", () => control.remaining(65_000), signal);
    writer.textDelta(index, "streamed prefix");
    writer.textDelta(index, "streamed suffix");
    await customMessageWait("hold", () => control.remaining(65_000), signal);
    writer.endText(index);
  } else if (scenario === "markdownAdjacent") {
    if (reply.finalText !== adjacentTextParts.join("\n\n"))
      throw new Error("Adjacent immutable text replacement refused");
    for (const value of adjacentTextParts) writer.text(value);
  } else if (["tool", "toolError", "incompleteTerminate"].includes(scenario) && request === 1) {
    writer.tool({
      type: "toolCall",
      id: `fixture-${sessionId}`,
      name: scenario === "toolError" ? "fixture_fail" : "fixture_echo",
      arguments: { value: "synthetic" },
    });
    writer.output.stopReason = "toolUse";
  } else await emitOrdinary(reply);
}
