import {
  type Api,
  type AssistantMessage,
  type Model,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  API,
  checkSignal,
  inputForRequest,
  isMessageActionsScenario,
  isQueueScenario,
  isQuoteScenario,
  MODEL,
  plans,
  PROVIDER,
  quotePlans,
  ScriptedControl,
  seededPlan,
  streamFollowSeed,
  TOOLS,
  type Scenario,
} from "./scriptedProviderControl.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import {
  assertMarkdownReadCall,
  isMarkdownScenario,
  markdownRead,
  markdownToolCallId,
  streamingMarkdownFixtureBlocks,
} from "./scriptedProviderMarkdown.js";
export function assertAutomaticThinkingContext(
  messages: TranscriptContext["messages"],
  request: number,
  scenario: "thinkingCardAutomatic" | "apiEventStream" = "thinkingCardAutomatic",
): void {
  messages.filter((item) => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter((item) => item.role !== "system");
  const user = turns[0];
  if (
    request !== 1 ||
    turns.length !== 1 ||
    user?.role !== "user" ||
    (typeof user.content === "string"
      ? user.content !== plans[scenario].input
      : JSON.stringify(user.content) !==
        JSON.stringify([{ type: "text", text: plans[scenario].input }]))
  )
    throw new Error("Automatic thinking requires exact empty-history first input");
}
export function fixtureModelState(
  model: Pick<Model<Api>, "id" | "provider" | "api"> | undefined,
): "absent" | "expected" | "unexpected" {
  return !model
    ? "absent"
    : model.id === MODEL && model.provider === PROVIDER && model.api === API
      ? "expected"
      : "unexpected";
}
export function assertFixtureModel(
  model: Pick<Model<Api>, "id" | "provider" | "api"> | undefined,
): void {
  const state = fixtureModelState(model);
  if (state !== "expected")
    throw new Error(
      state === "absent"
        ? "Wrong fixture model/API: absent-model"
        : "Wrong fixture model/API: unexpected-model",
    );
}
export function assertFixtureTools(names: readonly string[]): void {
  if (names.length !== TOOLS.length || TOOLS.some((name) => !names.includes(name)))
    throw new Error("Wrong fixture active tools");
}
export function message(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    content: [],
    stopReason: "pending",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}
export function text(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") {
    if (content.length > 100_000) throw new Error("Context text bound");
    return content;
  }
  if (content.length > 64) throw new Error("Context block bound");
  let result = "";
  for (const block of content) {
    if (block.type === "text" && block.text) {
      if (block.text.length + result.length > 100_000) throw new Error("Context text bound");
      result += block.text;
    }
  }
  return result;
}
export function assertRoutingContext(
  messages: TranscriptContext["messages"],
  request: number,
): void {
  assertSeededContext(messages, request, "routingRoot");
}
export function assertSeededContext(
  messages: TranscriptContext["messages"],
  request: number,
  scenario: Scenario,
): void {
  const plan = seededPlan(scenario);
  if (!plan) throw new Error("Not a finite seeded plan");
  const users = messages.filter((item) => item.role === "user");
  const assistants = messages.filter((item) => item.role === "assistant");
  if (request === 1) {
    if (users.length !== 1 || text(users[0]!.content) !== plan.seedInput || assistants.length !== 0)
      throw new Error("Unexpected routing seed context");
  } else if (request === 2) {
    const seed = assistants[0];
    if (
      users.length !== 2 ||
      text(users[0]!.content) !== plan.seedInput ||
      text(users[1]!.content) !== plan.bodyInput ||
      assistants.length !== 1 ||
      !seed ||
      seed.stopReason !== "stop" ||
      text(seed.content) !== plan.seedFinal ||
      seed.provider !== PROVIDER ||
      seed.model !== MODEL ||
      seed.api !== API
    )
      throw new Error("Retained routing seed context missing");
  } else throw new Error("Unexpected routing context ordinal");
}
export function assertQueuedContext(
  messages: TranscriptContext["messages"],
  request: number,
  scenario: Scenario,
): void {
  if (!isQueueScenario(scenario)) throw new Error("Not a finite queue plan");
  inputForRequest(scenario, request); // Per-plan2/4 bound, never a global ordinal widening.
  const turns = messages.filter((item) => item.role !== "system");
  if (turns.length !== request * 2 - 1) throw new Error("Unexpected queued context length");
  for (let index = 0; index < turns.length; index++) {
    const item = turns[index]!;
    if (index % 2 === 0) {
      if (item.role !== "user" || text(item.content) !== inputForRequest(scenario, index / 2 + 1))
        throw new Error("Unexpected queued user order");
    } else if (
      item.role !== "assistant" ||
      item.stopReason !== "stop" ||
      text(item.content) !== plans[scenario].final ||
      item.provider !== PROVIDER ||
      item.model !== MODEL ||
      item.api !== API
    )
      throw new Error("Missing completed queued assistant context");
  }
}
export function assertQuotedContext(
  messages: TranscriptContext["messages"],
  scenario: Scenario,
  expectedInputs: readonly string[],
): void {
  if (
    !isQuoteScenario(scenario) ||
    expectedInputs.length < 1 ||
    expectedInputs.length > quotePlans[scenario].requests ||
    expectedInputs[0] !== streamFollowSeed.input ||
    (scenario === "quotePairs" &&
      expectedInputs.length > 1 &&
      expectedInputs[1] !== "Create another response")
  )
    throw new Error("Invalid finite quote context plan");
  const turns = messages.filter((item) => item.role !== "system");
  if (turns.length !== expectedInputs.length * 2 - 1)
    throw new Error("Unexpected quote context length");
  for (let index = 0; index < turns.length; index++) {
    const item = turns[index]!;
    if (index % 2 === 0) {
      if (item.role !== "user" || text(item.content) !== expectedInputs[index / 2])
        throw new Error("Unexpected quote user context");
    } else if (
      item.role !== "assistant" ||
      item.stopReason !== "stop" ||
      item.provider !== PROVIDER ||
      item.api !== API ||
      item.model !== MODEL ||
      text(item.content) !== (index === 1 ? streamFollowSeed.final : "Mock response.")
    )
      throw new Error("Missing actual completed quote history");
  }
}
export function assertAttachmentContext(
  messages: TranscriptContext["messages"],
  _scenario: Scenario,
  request: number,
  firstText: string,
): void {
  const turns = messages.filter((message) => message.role !== "system");
  const user = turns[0];
  if (
    request !== 1 ||
    turns.length !== 1 ||
    user?.role !== "user" ||
    (typeof user.content === "string"
      ? user.content !== firstText
      : user.content.length !== 1 ||
        user.content[0]?.type !== "text" ||
        user.content[0].text !== firstText)
  )
    throw new Error("Attachment bytes entered the model or pointer input changed");
}

export function assertGenericMarkdownContext(
  messages: TranscriptContext["messages"],
  request: number,
): void {
  const turns = messages.filter((item) => item.role !== "system");
  const user = turns[0];
  if (request !== 1 || turns.length !== 1 || user?.role !== "user")
    throw new Error("Unexpected generic markdown context");
  const content = user.content;
  if (
    typeof content === "string"
      ? content !== plans.markdown.input
      : content.length !== 1 ||
        content[0]?.type !== "text" ||
        content[0].text !== plans.markdown.input
  )
    throw new Error("Wrong generic markdown user input");
}
export function assertTreeProfileContext(
  messages: TranscriptContext["messages"],
  scenario: Scenario,
  request: number,
): void {
  const turns = messages.filter((item) => item.role !== "system");
  const user = (index: number, expected: string) => {
    const item = turns[index];
    return (
      item?.role === "user" &&
      (typeof item.content === "string"
        ? item.content === expected
        : item.content.length === 1 &&
          item.content[0]?.type === "text" &&
          item.content[0].text === expected)
    );
  };
  if (scenario === "providerErrorTree") {
    if (request !== 1 || turns.length !== 1 || !user(0, plans.providerErrorTree.input))
      throw new Error("Unexpected provider error tree context");
    return;
  }
  if (!isMessageActionsScenario(scenario) || (request !== 1 && request !== 2))
    throw new Error("Invalid message action context plan");
  if (request === 1 || scenario === "messageRerun") {
    // Rerun's actual active branch starts before the selected user, NOT the old linear transcript.
    if (turns.length !== 1 || !user(0, streamFollowSeed.input))
      throw new Error("Unexpected actual rerun/seed branch");
  } else {
    const seed = turns[1];
    if (
      turns.length !== 3 ||
      !user(0, streamFollowSeed.input) ||
      seed?.role !== "assistant" ||
      seed.stopReason !== "stop" ||
      seed.provider !== PROVIDER ||
      seed.api !== API ||
      seed.model !== MODEL ||
      seed.content.length !== 1 ||
      seed.content[0]?.type !== "text" ||
      seed.content[0].text !== streamFollowSeed.final ||
      !user(2, plans.messageContinue.input)
    )
      throw new Error("Unexpected actual continue branch");
  }
}
export function assertMarkdownContext(
  messages: TranscriptContext["messages"],
  request: number,
  scenario: Scenario,
  sessionId: string,
): void {
  if (!isMarkdownScenario(scenario) || ![1, 2, 3].includes(request))
    throw new Error("Invalid Markdown context plan");

  const turns = messages.filter((item) => item.role !== "system");
  if (
    turns.length !== (request === 1 ? 1 : request === 2 ? 3 : 5) ||
    turns[0]?.role !== "user" ||
    text(turns[0].content) !== streamFollowSeed.input
  )
    throw new Error("Wrong Markdown seed context");

  if (request === 1) return;
  const seed = turns[1];
  const user = turns[2];
  if (
    seed?.role !== "assistant" ||
    seed.stopReason !== "stop" ||
    seed.provider !== PROVIDER ||
    seed.model !== MODEL ||
    seed.api !== API ||
    text(seed.content) !== streamFollowSeed.final ||
    user?.role !== "user" ||
    text(user.content) !== inputForRequest(scenario, 2)
  )
    throw new Error("Missing actual Markdown seed/user");

  if (request === 2) return;
  const read = markdownRead;
  const prior = turns[3];
  const result = turns[4];
  if (
    prior?.role !== "assistant" ||
    prior.stopReason !== "toolUse" ||
    prior.provider !== PROVIDER ||
    prior.model !== MODEL ||
    prior.api !== API ||
    prior.content.length !== 2 ||
    prior.content[0]?.type !== "text" ||
    prior.content[0].text !== streamingMarkdownFixtureBlocks[0] ||
    prior.content[1]?.type !== "toolCall"
  )
    throw new Error("Missing actual pre-read assistant");
  assertMarkdownReadCall(
    scenario,
    sessionId,
    prior.content[1].name,
    prior.content[1].id,
    prior.content[1].arguments,
  );
  if (
    result?.role !== "toolResult" ||
    result.toolName !== "read" ||
    result.toolCallId !== markdownToolCallId(sessionId) ||
    result.isError !== false ||
    result.content.length !== 1 ||
    result.content[0]?.type !== "text" ||
    result.content[0].text !== read.contents
  )
    throw new Error("Actual builtin read result mismatch");
}
export async function markdownWait(
  milliseconds: number,
  control: ScriptedControl,
  signal?: AbortSignal,
): Promise<void> {
  checkSignal(signal);
  if (control.remaining() < milliseconds) throw new Error("Markdown fixed budget exhausted");
  if (!milliseconds) return;
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new Error("fixture aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
  checkSignal(signal);
  control.remaining();
}
