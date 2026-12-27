import type { PiWebHelperAnswer, PiWebHelperRequest } from "../../src/extensions.js";

/**
 * The helper model: one model, chosen once in Preferences, that pi-web and
 * its extensions ask for quick side tasks. Text in, text out. pi-web owns the
 * choice of model, the credentials, the time limit and the wording of every
 * failure, so a caller needs one call and no provider code.
 */

export const HELPER_TIMEOUT_MS = 30_000;
export const HELPER_DEFAULT_MAX_TOKENS = 1_000;
export const HELPER_MAX_TOKENS = 4_000;
export const HELPER_MAX_PROMPT_LENGTH = 200_000;
export const HELPER_MAX_SYSTEM_LENGTH = 20_000;
const reasoningLevels = ["off", "low", "medium", "high"] as const;

type ModelRef = { provider: string; id: string };
type Answer = { content?: unknown; stopReason?: unknown; errorMessage?: unknown };
/** The two things asked of Pi's model runtime. Kept this narrow so tests need no provider. */
export type HelperModels = {
  getModel(provider: string, id: string): ModelRef | undefined;
  streamSimple(model: any, context: { systemPrompt?: string; messages: unknown[] }, options: Record<string, unknown>): { result(): Promise<Answer> };
};

export type HelperModelDependencies = {
  models: HelperModels;
  /** The model chosen in Preferences, if any. */
  chosen(): Promise<ModelRef | undefined> | ModelRef | undefined;
  timeoutMs?: number;
};

function normalized(request: unknown) {
  const value = request && typeof request === "object" ? request as Record<string, unknown> : {};
  if (typeof value.prompt !== "string" || !value.prompt.trim()) throw new TypeError("helper.complete needs a prompt");
  if (value.prompt.length > HELPER_MAX_PROMPT_LENGTH) throw new TypeError(`helper.complete prompt is longer than ${HELPER_MAX_PROMPT_LENGTH} characters`);
  if (value.system !== undefined && (typeof value.system !== "string" || value.system.length > HELPER_MAX_SYSTEM_LENGTH)) {
    throw new TypeError(`helper.complete system must be text of at most ${HELPER_MAX_SYSTEM_LENGTH} characters`);
  }
  if (value.maxTokens !== undefined && (!Number.isInteger(value.maxTokens) || (value.maxTokens as number) < 1)) throw new TypeError("helper.complete maxTokens must be a positive whole number");
  if (value.reasoning !== undefined && !reasoningLevels.includes(value.reasoning as typeof reasoningLevels[number])) throw new TypeError(`helper.complete reasoning must be one of ${reasoningLevels.join(", ")}`);
  if (value.signal !== undefined && !(value.signal instanceof AbortSignal)) throw new TypeError("helper.complete signal must be an AbortSignal");
  return {
    prompt: value.prompt,
    system: value.system as string | undefined,
    maxTokens: Math.min((value.maxTokens as number | undefined) ?? HELPER_DEFAULT_MAX_TOKENS, HELPER_MAX_TOKENS),
    reasoning: (value.reasoning as PiWebHelperRequest["reasoning"]) ?? "off",
    signal: value.signal as AbortSignal | undefined,
  };
}

export function createHelperModel(deps: HelperModelDependencies) {
  const timeoutMs = deps.timeoutMs ?? HELPER_TIMEOUT_MS;

  /** The chosen model when it is still available, otherwise the session's own. */
  async function resolve(sessionModel: unknown): Promise<ModelRef | undefined> {
    const chosen = await deps.chosen();
    const model = chosen ? deps.models.getModel(chosen.provider, chosen.id) : undefined;
    if (model) return model;
    const own = sessionModel as Partial<ModelRef> | undefined;
    return own && typeof own.provider === "string" && typeof own.id === "string" ? own as ModelRef : undefined;
  }

  async function complete(sessionModel: unknown, input: PiWebHelperRequest): Promise<PiWebHelperAnswer> {
    const request = normalized(input);
    const model = await resolve(sessionModel);
    if (!model) throw new Error("No model is available. Choose a Helper model in Preferences.");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (request.signal?.aborted) cancel();
    request.signal?.addEventListener("abort", cancel, { once: true });
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Race as well as abort, so a provider that ignores the signal cannot hold a caller up.
      const stopped = new Promise<never>((_resolve, reject) => {
        const stop = () => reject(new Error("The request was cancelled."));
        if (controller.signal.aborted) stop();
        else controller.signal.addEventListener("abort", stop, { once: true });
        timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
      });
      const answer = await Promise.race([
        deps.models.streamSimple(model, {
          ...(request.system ? { systemPrompt: request.system } : {}),
          messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
        }, {
          maxTokens: request.maxTokens,
          signal: controller.signal,
          ...(request.reasoning !== "off" ? { reasoning: request.reasoning } : {}),
        }).result(),
        stopped,
      ]);
      if (answer.stopReason === "error" || answer.stopReason === "aborted") {
        throw new Error(typeof answer.errorMessage === "string" && answer.errorMessage.trim() ? answer.errorMessage.trim() : "The helper model did not answer.");
      }
      const text = (Array.isArray(answer.content) ? answer.content : [])
        .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text).join("\n").trim();
      if (!text) throw new Error("The helper model returned no text.");
      return { text, model: { provider: model.provider, id: model.id } };
    } catch (error) {
      if (timedOut) throw new Error(`The helper model did not answer in ${Math.round(timeoutMs / 1000)} seconds.`);
      throw error;
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", cancel);
    }
  }

  return { complete };
}
