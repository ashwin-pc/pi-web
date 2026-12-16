import {
  getCurrentTools,
  type Api,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  assertSummaryRoutingHistory,
  assertSummarySeedOwner,
  branchRetryFailure,
  fixtureEstimatedUsage,
  isCompactionScenario,
  matchesSummaryContext,
} from "./scriptedProviderCompaction.js";
import { assertFixtureModel, assertFixtureTools } from "./scriptedProviderContexts.js";
import {
  checkSignal,
  providerTreeError,
  ScriptedControl,
  sessionKey,
  type AttemptReceipt,
} from "./scriptedProviderControl.js";
import { emitScriptedResponse } from "./scriptedProviderEmission.js";
import { isMarkdownScenario } from "./scriptedProviderMarkdown.js";
import {
  isNativeToolScenario,
  nativeToolNames,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import { applyScriptedPayload } from "./scriptedProviderPayload.js";
import { validateScriptedResponseContext } from "./scriptedProviderResponseContext.js";
import { ScriptedWriter } from "./scriptedProviderWriter.js";
export function makeScriptedStream(control: ScriptedControl) {
  return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    const writer = new ScriptedWriter(model);
    const { stream, output } = writer;
    let lease: ReturnType<ScriptedControl["acquire"]> | undefined;
    let sessionId: string | undefined;
    let estimateSummaryUsage = false;
    let summaryOwnerSessionId: string | undefined; // Never replaces the native options.sessionId in attempt records.
    let setupError: unknown;
    let finiteTreeError = false;
    let finiteRetryError: string | undefined;
    let attempt: AttemptReceipt | undefined;
    try {
      attempt = control.beginAttempt(options?.sessionId); // Invocation observation precedes all request admission guards.
      // A native Stop may arrive after the custom commit but before this actual
      // callback. Validate its context/identity before observing that aborted signal.
      if (options?.signal?.aborted) {
        const custom =
          typeof options.sessionId === "string" &&
          control.binding(options.sessionId).scenario === "customMessageCard";
        if (!custom) checkSignal(options.signal);
      } else checkSignal(options?.signal);
      assertFixtureModel(model);
      const nativeRoutingId = sessionKey(options?.sessionId ?? "");
      if (existsSync(join(control.root, `${nativeRoutingId}.binding.json`)))
        sessionId = nativeRoutingId;
      else {
        if (
          options?.cacheRetention !== "none" ||
          !(options.signal instanceof AbortSignal) ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
            nativeRoutingId,
          )
        )
          throw new Error("Unowned native routing ID");
        const candidates = control.loadedSessions().filter((value) => {
          const binding = control.binding(value.sessionId);
          if (!isCompactionScenario(binding.scenario) || binding.role !== "current") return false;
          const proof = control.summaryProof(value.sessionId);
          if (proof && binding.scenario !== "branchSummaryRetry")
            assertSummarySeedOwner(
              control,
              value.sessionId,
              join(dirname(control.root), "workspace"),
            );
          return !!proof && matchesSummaryContext(context, proof);
        });
        if (candidates.length !== 1)
          throw new Error("Native summary routing requires one exact actual-owner proof");
        sessionId = candidates[0]!.sessionId;
        summaryOwnerSessionId = sessionId;
        assertSummaryRoutingHistory(nativeRoutingId, sessionId, control.attempts());
      }
      if (context.messages.length > 128) throw new Error("Context message bound");
      for (const item of context.messages) {
        if (
          item.role === "system" &&
          ((item.toolsAdded?.length ?? 0) > 32 || (item.toolsRemoved?.length ?? 0) > 32)
        )
          throw new Error("Context tool declaration bound");
      }
      const names = getCurrentTools(context.messages).map((tool) => tool.name);
      const scenario = control.binding(sessionId).scenario;
      if (isNativeToolScenario(scenario)) {
        if (
          JSON.stringify([...names].sort()) !==
          JSON.stringify([...nativeToolNames(nativeToolPlans[scenario].kind)].sort())
        )
          throw new Error("Native actual model builtin set refused");
      } else if (isCompactionScenario(scenario)) {
        if (
          summaryOwnerSessionId
            ? names.length !== 0
            : scenario === "branchSummaryRetry"
              ? false
              : names.length !== 1 || names[0] !== "read"
        )
          throw new Error("Summary actual tool context refused");
        if (!summaryOwnerSessionId && scenario === "branchSummaryRetry") assertFixtureTools(names);
      } else if (isMarkdownScenario(scenario) && control.has(sessionId, 2, "input")) {
        if (names.length !== 1 || names[0] !== "read")
          throw new Error("Wrong Markdown model tools");
      } else assertFixtureTools(names);
      lease = control.acquire(sessionId); // Synchronous, including exclusive durable key, before hook/await.
    } catch (error) {
      setupError = error;
    }
    const run = async () => {
      try {
        if (setupError) throw setupError;
        if (!lease || !sessionId) throw new Error("Missing request lease");
        const { request } = lease;
        const binding = control.binding(sessionId);
        if (!control.has(sessionId, 1, "input")) throw new Error("No public input admission");
        const prepared = validateScriptedResponseContext(
          control,
          sessionId,
          request,
          context,
          options,
          summaryOwnerSessionId,
        );
        let finalText = prepared.finalText;
        estimateSummaryUsage = prepared.estimateSummaryUsage;
        checkSignal(options?.signal);
        finalText = await applyScriptedPayload(
          control,
          model,
          options,
          binding,
          request,
          finalText,
        );
        checkSignal(options?.signal);
        // There is no HTTP response; do not fabricate an onResponse callback.
        if (binding.scenario === "providerError") throw new Error("fixture provider failure");
        if (binding.scenario === "providerErrorTree") {
          finiteTreeError = true;
          throw new Error("finite provider tree presentation error");
        }

        if (binding.scenario === "branchSummaryRetry" && (request === 3 || request === 4)) {
          finiteRetryError = branchRetryFailure;
          throw new Error("finite native summary transient failure");
        }
        stream.push({ type: "start", partial: output });
        await emitScriptedResponse({
          control,
          binding,
          request,
          finalText,
          writer,
          signal: options?.signal,
        });
        checkSignal(options?.signal);
        control.mark(sessionId, request, "done");
      } catch (error) {
        writer.closeOpenBlocks();
        output.stopReason = options?.signal?.aborted ? "aborted" : "error";
        // Never export arbitrary thrown data (which could contain input/hook secrets).
        output.errorMessage =
          output.stopReason === "aborted"
            ? "fixture aborted"
            : finiteTreeError
              ? providerTreeError
              : finiteRetryError !== undefined
                ? finiteRetryError
                : error instanceof Error && error.message === "fixture provider failure"
                  ? error.message
                  : "fixture request refused";
        if (lease && sessionId) {
          try {
            if (
              control.binding(sessionId).scenario === "customMessageCard" &&
              options?.signal instanceof AbortSignal &&
              options.signal.aborted
            )
              control.mark(sessionId, 1, "custom-model-aborted");
            control.mark(sessionId, lease.request, output.stopReason);
          } catch {
            output.errorMessage += "; receipt cleanup failed";
          }
        }
      } finally {
        if (estimateSummaryUsage) output.usage = fixtureEstimatedUsage(context, output);
        try {
          if (attempt)
            control.finishAttempt(
              attempt,
              output.stopReason === "stop" || output.stopReason === "toolUse"
                ? "done"
                : output.stopReason === "aborted"
                  ? "aborted"
                  : lease
                    ? "error"
                    : "refused",
              lease?.request,
              summaryOwnerSessionId,
            );
        } catch {
          output.stopReason = "error";
          output.errorMessage = "fixture attempt receipt failed";
        }
        if (output.stopReason === "stop" || output.stopReason === "toolUse")
          stream.push({ type: "done", reason: output.stopReason, message: output });
        else {
          output.stopReason = output.stopReason === "aborted" ? "aborted" : "error";
          stream.push({ type: "error", reason: output.stopReason, error: output });
        }
        lease?.release();
        stream.end();
      }
    };
    void run();
    return stream;
  };
}
