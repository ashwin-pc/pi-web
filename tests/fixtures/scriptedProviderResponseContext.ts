import { type SimpleStreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";
import { dirname, join } from "node:path";
import { isAttachmentScenario } from "./scriptedProviderAttachments.js";
import {
  assertCommandInputContext,
  assertCommandInputSignal,
  commandInputText,
  isCommandInputScenario,
} from "./scriptedProviderCommandInput.js";
import {
  assertSummaryAgentContext,
  assertSummarySeedOwner,
  isCompactionScenario,
  isSummaryCallback,
  matchesSummaryContext,
  summaryOutput,
  summaryReadIndexes,
  summaryReadMarker,
} from "./scriptedProviderCompaction.js";
import {
  assertAttachmentContext,
  assertAutomaticThinkingContext,
  assertGenericMarkdownContext,
  assertMarkdownContext,
  assertQueuedContext,
  assertQuotedContext,
  assertSeededContext,
  assertTreeProfileContext,
  text,
} from "./scriptedProviderContexts.js";
import {
  API,
  inspectOwnedAttachment,
  isMessageActionsScenario,
  isQueueScenario,
  isQuoteScenario,
  MODEL,
  plans,
  PROVIDER,
  ScriptedControl,
  seededPlan,
  streamFollowSeed,
} from "./scriptedProviderControl.js";
import { assertCustomMessageContext } from "./scriptedProviderCustomMessage.js";
import { isMarkdownScenario, markdownResponse } from "./scriptedProviderMarkdown.js";
import {
  assertNativeToolContext,
  isNativeToolScenario,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import {
  assertSessionDefaultsContext,
  isSessionDefaultsScenario,
  sessionDefaultsMember,
} from "./scriptedProviderSessionDefaults.js";
import { assertTerminateMessages } from "./scriptedProviderTerminate.js";
export function validateScriptedResponseContext(
  control: ScriptedControl,
  sessionId: string,
  request: number,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  summaryOwnerSessionId?: string,
): { finalText: string; estimateSummaryUsage: boolean } {
  const binding = control.binding(sessionId);
  const plan = plans[binding.scenario];
  let estimateSummaryUsage = false;
  const users = context.messages.filter((item) => item.role === "user");
  const lastUser = users.at(-1);
  if (isNativeToolScenario(binding.scenario)) {
    assertCommandInputSignal(options?.signal);
    control.requireStartupCommands(sessionId);
    if (options?.maxRetries !== 0) throw new Error("Native provider retry disabled");
    assertNativeToolContext(
      context.messages,
      nativeToolPlans[binding.scenario].kind,
      request,
      sessionId,
      { provider: PROVIDER, model: MODEL, api: API },
    );
    control.mark(sessionId, request, "context");
  } else if (isCompactionScenario(binding.scenario)) {
    assertCommandInputSignal(options?.signal);
    control.requireStartupCommands(sessionId);
    if (options?.maxRetries !== 0 || binding.role !== "current")
      throw new Error("Summary callback owner/retry settings refused");
    if (binding.scenario !== "branchSummaryRetry")
      assertSummarySeedOwner(control, sessionId, join(dirname(control.root), "workspace"));
    if (isSummaryCallback(binding.scenario, request)) {
      const proof = control.summaryProof(sessionId);
      if (!summaryOwnerSessionId || !proof || !matchesSummaryContext(context, proof))
        throw new Error("Summary native operation/context phase refused");
      if (
        binding.scenario !== "branchSummaryRetry" &&
        !control.has(sessionId, 1, "summary-controller-input")
      )
        throw new Error("Summary exact handled input missing");
    } else {
      if (summaryOwnerSessionId)
        throw new Error("Summary route cannot impersonate an agent session");
      assertSummaryAgentContext(context, binding.scenario, request, sessionId, {
        provider: PROVIDER,
        model: MODEL,
        api: API,
      });
      if (request === 2 && binding.scenario !== "branchSummaryRetry")
        for (const index of summaryReadIndexes)
          if (!control.has(sessionId, 1, summaryReadMarker(index, "end")))
            throw new Error("Summary read continuation precedes native results");
    }
    estimateSummaryUsage = true;
    control.mark(sessionId, request, "context");
  } else if (binding.scenario === "customMessageCard") {
    if (options?.signal !== undefined && !(options.signal instanceof AbortSignal))
      throw new Error("Custom callback signal is not native");
    control.requireStartupCommands(sessionId);
    if (!control.has(sessionId, 1, "custom-hook-returned"))
      throw new Error("Custom public hook not observed");
    assertCustomMessageContext(context.messages, request);
    control.mark(sessionId, 1, "context");
  } else {
    const expected = control.expectedInput(sessionId, request);
    if (!lastUser || text(lastUser.content) !== expected)
      throw new Error("Unexpected context marker");
  }
  if (binding.scenario === "apiEventStream") {
    assertCommandInputSignal(options?.signal);
    control.requireStartupCommands(sessionId);
    assertAutomaticThinkingContext(context.messages, request, binding.scenario);
    control.mark(sessionId, request, "context");
  }
  if (isSessionDefaultsScenario(binding.scenario)) {
    if (request !== 1) throw new Error("One defaults callback only");
    assertCommandInputSignal(options?.signal);
    control.requireStartupCommands(sessionId);
    const registry = control.sessionDefaultsRegistry();
    if (!registry) throw new Error("Missing defaults registry");
    assertSessionDefaultsContext(
      context.messages,
      binding.scenario,
      sessionDefaultsMember(registry, sessionId).index,
    );
    control.mark(sessionId, 1, "context");
  }
  if (isCommandInputScenario(binding.scenario)) {
    assertCommandInputSignal(options?.signal);
    control.requireStartupCommands(sessionId);
    assertCommandInputContext(context.messages, binding.scenario, request, sessionId, {
      provider: PROVIDER,
      model: MODEL,
      api: API,
    });
    if (
      request === 2 &&
      (!control.has(sessionId, 1, "sdk-tool-end") || !control.has(sessionId, 1, "read-boundary"))
    )
      throw new Error("Missing actual command-input builtin read");
    control.mark(sessionId, request, "context");
  }
  if (isQueueScenario(binding.scenario)) {
    assertQueuedContext(context.messages, request, binding.scenario);
    if (request > 1) {
      if (control.queueInputs(sessionId).length < request - 1)
        throw new Error("Missing queued input admission");
      control.mark(sessionId, request, "context");
    }
  }
  if (isQuoteScenario(binding.scenario))
    assertQuotedContext(
      context.messages,
      binding.scenario,
      Array.from({ length: request }, (_, index) => control.expectedInput(sessionId!, index + 1)),
    );
  if (isAttachmentScenario(binding.scenario)) {
    const receipt = control.attachmentInputReceipt(sessionId, 1);
    if (!receipt.file || !receipt.physical) throw new Error("Missing actual owned pointer");
    inspectOwnedAttachment(
      join(dirname(control.root), "workspace"),
      binding.scenario,
      receipt.file,
      receipt.physical,
    );
    assertAttachmentContext(context.messages, binding.scenario, request, receipt.text);
    control.mark(sessionId, request, "context");
  }

  if (binding.scenario === "markdown") {
    assertGenericMarkdownContext(context.messages, request);
    control.mark(sessionId, 1, "context");
  }

  if (binding.scenario === "providerErrorTree" || isMessageActionsScenario(binding.scenario)) {
    assertTreeProfileContext(context.messages, binding.scenario, request);
    if (request === 2) {
      if (!control.has(sessionId, 2, "input") || !control.has(sessionId, 1, "done"))
        throw new Error("Missing message action input/seed");
      control.mark(sessionId, request, "context");
    }
  }
  if (isMarkdownScenario(binding.scenario)) {
    assertMarkdownContext(context.messages, request, binding.scenario, sessionId);

    if (request > 1) {
      if (!control.has(sessionId, 2, "input") || !control.has(sessionId, 1, "done"))
        throw new Error("Missing Markdown body admission");
      if (
        request === 3 &&
        (!control.has(sessionId, 2, "sdk-tool-end") || !control.has(sessionId, 2, "read-boundary"))
      )
        throw new Error("Missing native read observations");
      control.mark(sessionId, request, "context");
    }
  }
  let finalText: string = isCompactionScenario(binding.scenario)
    ? summaryOutput(binding.scenario, request)
    : isCommandInputScenario(binding.scenario)
      ? commandInputText(binding.scenario, request)
      : (isQuoteScenario(binding.scenario) ||
            isMarkdownScenario(binding.scenario) ||
            isMessageActionsScenario(binding.scenario)) &&
          request === 1
        ? streamFollowSeed.final
        : isMarkdownScenario(binding.scenario)
          ? markdownResponse(binding.scenario, request)
          : plan.final;
  if (isQuoteScenario(binding.scenario) && request > 1) control.mark(sessionId, request, "context");

  const seeded = seededPlan(binding.scenario);
  if (seeded) {
    assertSeededContext(context.messages, request, binding.scenario);
    finalText = request === 1 ? seeded.seedFinal : seeded.bodyFinal;
    if (request === 2) {
      if (!control.has(sessionId, 2, "input") || !control.has(sessionId, 1, "done"))
        throw new Error("Routing seed not completed/admitted");
      control.mark(sessionId, request, "context");
    }
  }
  if (binding.scenario === "twoTurn" && request === 2) {
    if (
      !control.has(sessionId, 2, "input") ||
      users.length !== 2 ||
      text(users[0]!.content) !== plans.twoTurn.input ||
      !context.messages.some(
        (item) =>
          item.role === "assistant" &&
          item.stopReason === "stop" &&
          text(item.content) === plans.twoTurn.final,
      )
    )
      throw new Error("Retained SDK context missing");
    control.mark(sessionId, request, "context");
    finalText = "Second retained context verified.";
  }
  if (binding.scenario === "incompleteTerminate") {
    assertCommandInputSignal(options?.signal);
    control.requireStartupCommands(sessionId);
    if (
      binding.role !== "current" ||
      options?.maxRetries !== 0 ||
      control.has(sessionId, 2, "input")
    )
      throw new Error("Terminate callback owner refused");
    if (
      request === 2 &&
      (!control.has(sessionId, 1, "native-sdk-ended") ||
        !control.has(sessionId, 1, "sdk-tool-end") ||
        !control.has(sessionId, 1, "tool-final"))
    )
      throw new Error("Terminate continuation precedes real SDK end");
    assertTerminateMessages(context.messages, sessionId, request === 1 ? "input" : "tail", {
      provider: PROVIDER,
      model: MODEL,
      api: API,
      name: binding.name,
    });
    control.mark(sessionId, request, "context");
    if (request === 2) control.mark(sessionId, request, "tool-result");
  }
  if ((binding.scenario === "tool" || binding.scenario === "toolError") && request === 2) {
    const toolName = binding.scenario === "tool" ? "fixture_echo" : "fixture_fail";
    const results = context.messages.filter((item) => item.role === "toolResult");
    const result = results.at(-1);
    if (
      results.length !== 1 ||
      !result ||
      result.toolCallId !== `fixture-${sessionId}` ||
      result.toolName !== toolName ||
      result.isError !== (binding.scenario === "toolError") ||
      text(result.content) !==
        (binding.scenario === "tool" ? "Echo: synthetic" : "fixture tool failure")
    )
      throw new Error("Actual SDK tool result mismatch");
    control.mark(sessionId, request, "tool-result");
  }

  return { finalText, estimateSummaryUsage };
}
