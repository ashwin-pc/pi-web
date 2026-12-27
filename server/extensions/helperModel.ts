import { clampThinkingLevel } from "@earendil-works/pi-ai";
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
/**
 * Tokens for thinking the caller did not ask for, given on top of the caller's
 * limit, by the lowest level the model can be asked for.
 */
export const HELPER_FORCED_THINKING_ROOM: Readonly<Record<string, number>> = { minimal: 2_000, low: 4_000, medium: 8_000 };
const HELPER_FORCED_THINKING_ROOM_AT_MOST = 16_000;

type ModelRef = { provider: string; id: string };
type Answer = { content?: unknown; stopReason?: unknown; errorMessage?: unknown };
/** What the helper needs from the host. Kept this narrow so tests need no provider. */
export type HelperModelDependencies = {
  /** The model chosen in Preferences, if any. */
  chosen(): Promise<ModelRef | undefined> | ModelRef | undefined;
  /** That model, when this session is still offered it: the same list Preferences shows. */
  offered(session: unknown, model: ModelRef): ModelRef | undefined;
  /** The session's own model, used when nothing is chosen or the choice is no longer offered. */
  own(session: unknown): ModelRef | undefined;
  stream(model: any, context: { systemPrompt?: string; messages: unknown[] }, options: Record<string, unknown>): { result(): Promise<Answer> };
  timeoutMs?: number;
};

/**
 * What to ask this model for, given the reasoning the caller asked for.
 *
 * A level the caller names is passed on as it is, with the caller's limit.
 * That is the caller's choice, and Pi's providers already give a model with a
 * thinking budget room for it.
 *
 * "off" means the caller wants a quick answer. Some models cannot stop
 * thinking; the quickest those can do is their lowest level, so that is what
 * they are asked for. Pi decides which level that is. This thinking the
 * caller never asked for gets room of its own: a provider counts thinking
 * against the same limit as the answer, so without it a short limit is spent
 * on thinking and no answer is written.
 */
export function reasoningPlan(model: unknown, requested: NonNullable<PiWebHelperRequest["reasoning"]>): { reasoning?: string; room: number } {
  if (requested !== "off") return { reasoning: requested, room: 0 };
  let lowest: string = "off";
  try { lowest = clampThinkingLevel((model ?? {}) as never, "off"); } catch { /* a model Pi cannot read is asked as before */ }
  if (lowest === "off") return { room: 0 };
  return { reasoning: lowest, room: HELPER_FORCED_THINKING_ROOM[lowest] ?? HELPER_FORCED_THINKING_ROOM_AT_MOST };
}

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

  /** The chosen model while it is still offered, otherwise the session's own. */
  async function resolve(session: unknown): Promise<ModelRef | undefined> {
    const chosen = await deps.chosen();
    const model = (chosen ? deps.offered(session, chosen) : undefined) ?? deps.own(session);
    return model && typeof model.provider === "string" && typeof model.id === "string" ? model : undefined;
  }

  async function complete(session: unknown, input: PiWebHelperRequest): Promise<PiWebHelperAnswer> {
    const request = normalized(input);
    // A caller that has already given up costs nothing: no model is looked up or called.
    if (request.signal?.aborted) throw new Error("The request was cancelled.");
    const model = await resolve(session);
    if (!model) throw new Error("No model is available. Choose a Helper model in Preferences.");
    if (request.signal?.aborted) throw new Error("The request was cancelled.");
    const plan = reasoningPlan(model, request.reasoning);
    // The caller's limit is on the answer. Thinking it did not ask for gets its own room, within what the model allows.
    const modelLimit = (model as { maxTokens?: unknown }).maxTokens;
    const maxTokens = Math.min(request.maxTokens + plan.room, typeof modelLimit === "number" && modelLimit > 0 ? modelLimit : Infinity);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    request.signal?.addEventListener("abort", cancel, { once: true });
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Race as well as abort, so a provider that ignores the signal cannot hold a caller up.
      const stopped = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("The request was cancelled.")), { once: true });
        timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
      });
      const answer = await Promise.race([
        deps.stream(model, {
          ...(request.system ? { systemPrompt: request.system } : {}),
          messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
        }, {
          maxTokens,
          signal: controller.signal,
          ...(plan.reasoning ? { reasoning: plan.reasoning } : {}),
        }).result(),
        stopped,
      ]);
      if (answer.stopReason === "error" || answer.stopReason === "aborted") {
        throw new Error(typeof answer.errorMessage === "string" && answer.errorMessage.trim() ? answer.errorMessage.trim() : "The helper model did not answer.");
      }
      const text = (Array.isArray(answer.content) ? answer.content : [])
        .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text).join("\n").trim();
      if (!text) {
        throw new Error(answer.stopReason === "length"
          ? "The helper model reached its length limit before writing an answer."
          : "The helper model returned no text.");
      }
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
