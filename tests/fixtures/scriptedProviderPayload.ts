import { type Api, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { isAttachmentScenario } from "./scriptedProviderAttachments.js";
import { commandInputText, isCommandInputScenario } from "./scriptedProviderCommandInput.js";
import { isCompactionScenario, summaryOutput } from "./scriptedProviderCompaction.js";
import {
  checkSignal,
  isMessageActionsScenario,
  isQuoteScenario,
  plans,
  ScriptedControl,
  streamFollowSeed,
} from "./scriptedProviderControl.js";
import { customMessagePlan } from "./scriptedProviderCustomMessage.js";
import {
  isMarkdownScenario,
  markdownResponse,
  streamingMarkdownFixtureBlocks,
} from "./scriptedProviderMarkdown.js";
import { isNativeToolScenario } from "./scriptedProviderNativeTools.js";
import { isSessionDefaultsScenario } from "./scriptedProviderSessionDefaults.js";
import { terminatePlan } from "./scriptedProviderTerminate.js";
export function payloadText(value: unknown, maximum = 512): string {
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    value.text.length > maximum
  )
    throw new Error("Unsupported fixture payload replacement");
  return value.text;
}
export async function payloadHook(
  options: SimpleStreamOptions | undefined,
  payload: { text: string },
  model: Model<Api>,
  remaining: number,
): Promise<unknown> {
  checkSignal(options?.signal);
  if (!options?.onPayload) return undefined;
  return new Promise((resolve, reject) => {
    const signal = options.signal;
    let finished = false;
    const finish = (failed: boolean, value: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      failed ? reject(value) : resolve(value);
    };
    const abort = () => finish(true, new Error("fixture aborted"));
    const timer = setTimeout(
      () => finish(true, new Error("Fixture hook deadline exceeded")),
      remaining,
    );
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    try {
      Promise.resolve(options.onPayload?.(payload, model)).then(
        (value) => finish(false, value),
        (error) => finish(true, error),
      );
    } catch (error) {
      finish(true, error);
    }
  });
}
export async function applyScriptedPayload(
  control: ScriptedControl,
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
  binding: ReturnType<ScriptedControl["binding"]>,
  request: number,
  finalText: string,
): Promise<string> {
  const plan = plans[binding.scenario];
  const payload = { text: finalText };
  const replacement = await payloadHook(options, payload, model, control.remaining());
  finalText = payloadText(
    replacement === undefined ? payload : replacement,
    isCompactionScenario(binding.scenario)
      ? summaryOutput(binding.scenario, request).length
      : isCommandInputScenario(binding.scenario)
        ? commandInputText(binding.scenario, request).length
        : (binding.scenario === "streamFollow" ||
              isQuoteScenario(binding.scenario) ||
              isMarkdownScenario(binding.scenario) ||
              isMessageActionsScenario(binding.scenario)) &&
            request === 1
          ? streamFollowSeed.final.length
          : isMarkdownScenario(binding.scenario)
            ? streamingMarkdownFixtureBlocks[request === 2 ? 0 : 1].length
            : 512,
  );
  if (isNativeToolScenario(binding.scenario) && finalText !== plan.final)
    throw new Error("Native immutable model payload refused");
  if (
    isCompactionScenario(binding.scenario) &&
    finalText !== summaryOutput(binding.scenario, request)
  )
    throw new Error("Summary immutable model output refused");

  if (binding.scenario === "apiEventStream" && finalText !== plans.thinkingCardAutomatic.final)
    throw new Error("Automatic thinking immutable final refused");

  if (binding.scenario === "incompleteTerminate" && finalText !== terminatePlan.final)
    throw new Error("Terminate immutable output refused");

  if (binding.scenario === "customMessageCard" && finalText !== customMessagePlan.final)
    throw new Error("Custom immutable payload refused");

  if (isSessionDefaultsScenario(binding.scenario) && finalText !== "Mock response.")
    throw new Error("Defaults immutable ordinary payload refused");
  if (
    isCommandInputScenario(binding.scenario) &&
    finalText !== commandInputText(binding.scenario, request)
  )
    throw new Error("Next-four immutable payload replacement refused");
  if (
    isMarkdownScenario(binding.scenario) &&
    finalText !==
      (request === 1 ? streamFollowSeed.final : markdownResponse(binding.scenario, request))
  )
    throw new Error("Rich immutable payload replacement refused");
  if (isAttachmentScenario(binding.scenario) && finalText !== "Mock response.")
    throw new Error("Finite pointer payload replacement refused");

  return finalText;
}
