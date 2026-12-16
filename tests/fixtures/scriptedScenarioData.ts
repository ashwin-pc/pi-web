import { attachmentPlans, isAttachmentScenario } from "./scriptedProviderAttachments.js";
import {
  commandInputPlans,
  commandInputRequest,
  isCommandInputScenario,
} from "./scriptedProviderCommandInput.js";
import {
  compactionPlans,
  isCompactionScenario,
  summaryInput,
  summaryOrdinal,
} from "./scriptedProviderCompaction.js";
import { customMessagePlan } from "./scriptedProviderCustomMessage.js";
import {
  isMarkdownScenario,
  markdownPlans,
  streamingMarkdownFixtureBlocks,
} from "./scriptedProviderMarkdown.js";
import {
  isNativeToolScenario,
  nativeToolInput,
  nativeToolPlans,
  nativeToolRequest,
  type NativeToolKind,
} from "./scriptedProviderNativeTools.js";
import {
  isSessionDefaultsScenario,
  sessionDefaultsPlans,
} from "./scriptedProviderSessionDefaults.js";
import { terminatePlan } from "./scriptedProviderTerminate.js";
import { isQuoteScenario, quotePlans } from "./scriptedQuoteData.js";
export const PROVIDER = "pi-web-scripted-baseline";
export const MODEL = "finite-v1";
export const API = "pi-web-scripted-baseline-v1";
export const syntheticProviderMetadata = Object.freeze({
  provider: PROVIDER,
  name: "Synthetic fixture only",
  api: API,
  baseUrl: "https://scripted.invalid",
  apiKey: "synthetic-not-a-credential",
  model: Object.freeze({
    id: MODEL,
    name: "Finite synthetic fixture",
    reasoning: false,
    input: Object.freeze<Array<"text" | "image">>(["text"]),
    contextWindow: 200_000,
    maxTokens: 1024,
    cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
  }),
});
export function scriptedProviderPresentation(kind?: NativeToolKind) {
  // Original Mock exposes off/low/medium/high: the public SDK map declares minimal unsupported.
  return Object.freeze({
    modelName: syntheticProviderMetadata.model.name,
    reasoning: syntheticProviderMetadata.model.reasoning,
    thinkingLevel: "off" as const,
  });
}
export function scriptedProviderMetadataConfig(kind?: NativeToolKind) {
  const value = syntheticProviderMetadata;
  const presentation = scriptedProviderPresentation(kind);
  const cost: { input: number; output: number; cacheRead: number; cacheWrite: number } = {
    ...value.model.cost,
  };
  return {
    name: value.name,
    api: value.api,
    baseUrl: value.baseUrl,
    apiKey: value.apiKey,
    models: [
      {
        ...value.model,
        name: presentation.modelName,
        reasoning: presentation.reasoning,

        input: [...value.model.input],
        cost,
      },
    ],
  };
}
export function scriptedModelsConfig() {
  return { providers: { [syntheticProviderMetadata.provider]: scriptedProviderMetadataConfig() } };
}
export const providerTreeError =
  'Codex error: {"type":"error","error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_in_seconds":120},"status_code":429}';
export const TOOLS = ["fixture_echo", "fixture_fail"] as const;
export const markdownPlan = Object.freeze({
  input: "please return markdown",
  final: "Here is **bold** markdown.\n\n- one\n- two\n\n```ts\nconst answer = 42;\n```",
});
export const mermaidPlan = Object.freeze({
  input: "please return mermaid",
  final:
    "Here is a Mermaid diagram:\n\n```mermaid\ngraph TD\n  A[Default dark node] --> B[Pastel node]\n  style B fill:#dbeafe\n```",
});
export const thinkingCardPlan = Object.freeze({
  input: "please show a thinking card",
  heading: "**Inspecting request**\n\n",
  body: "First I will inspect the request and decide what to answer.",
  final: "Final answer after thinking.",
});
export const plans = Object.freeze({
  incompleteTerminate: terminatePlan,
  ...nativeToolPlans,
  minimalScrollAutomatic: Object.freeze({
    input: "slow pending tool refresh",
    prefix: "Let me check that for you. ",
    final: "Done reading.",
    prefixMilliseconds: 750,
    boundaryMilliseconds: 80,
    readMilliseconds: 3000,
  }),
  thinkingCardAutomatic: Object.freeze({ ...thinkingCardPlan, automaticMilliseconds: 800 }),
  apiEventStream: Object.freeze({
    ...thinkingCardPlan,
    input: "thinking card",
    automaticMilliseconds: 800,
  }),
  customMessageCard: customMessagePlan,
  ...commandInputPlans,
  ...sessionDefaultsPlans,
  plain: Object.freeze({ input: "fixture:plain", final: "Plain fixture complete." }),
  legacyAbort: Object.freeze({
    input: "slow background task",
    final: "Prefix — **雪🙂**\nTail complete.",
  }),
  routingRoot: Object.freeze({
    input: "Can you add image attachments?",
    final: "Current routing setup complete.",
    secondInput: "slow background task",
    secondFinal: "Prefix — **雪🙂**\nTail complete.",
  }),
  routingOlder: Object.freeze({
    input: "Review the mobile composer layout",
    final: "Older routing setup complete.",
  }),
  quietRuntime: Object.freeze({ input: "quiet runtime", final: "Mock response." }),
  slowBackground: Object.freeze({ input: "slow background task", final: "Mock response." }),
  quietBackground: Object.freeze({
    input: "slow quiet runtime background task",
    final: "Mock response.",
  }),
  quietForeground: Object.freeze({
    input: "slow quiet runtime foreground task",
    final: "Mock response.",
  }),
  budgetRegression: Object.freeze({ input: "budget regression", final: "Mock response." }),
  slowTask: Object.freeze({
    input: "slow running task",
    final: "Prefix — **雪🙂**\nTail complete.",
  }),
  thinkingCard: thinkingCardPlan,
  markdown: markdownPlan,
  htmlInteractive: Object.freeze({
    input: "please return html preview",
    final:
      'Interactive result:\n\n```html-preview\n<style>body{margin:8px}.widget{display:inline-block;width:240px;background:#eef;padding:8px}#more{height:180px}</style><div class="widget"><button onclick="more.hidden=!more.hidden">Toggle</button><span id="ran">waiting</span><div id="more" hidden></div></div><script>ran.textContent=\'script ran\'</script>\n```',
  }),
  htmlStable: Object.freeze({
    input: "please return stable html preview",
    final:
      'Stable previews:\n\n```html-preview\n<style>html,body{margin:0}.full{box-sizing:border-box;width:100%;padding:12px;background:#eef}</style><div class="full">Full-width preview</div>\n```\n\n```html-preview\nBare preview text\n```',
  }),
  mermaidValid: mermaidPlan,
  mermaidInvalid: Object.freeze({
    input: "please return invalid mermaid",
    final: "Here is an invalid Mermaid diagram:\n\n```mermaid\ngraph TD\n  A --> B\n  A -->\n```",
  }),
  stream: Object.freeze({ input: "fixture:stream", final: "Prefix — **雪🙂**\nTail complete." }),
  tool: Object.freeze({ input: "fixture:tool", final: "Echo verified." }),
  toolError: Object.freeze({ input: "fixture:tool-error", final: "Tool failure verified." }),
  providerErrorTree: Object.freeze({ input: "provider error", final: "" }),
  messageRerun: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  messageContinue: Object.freeze({ input: "branch followup", final: "Mock response." }),
  providerError: Object.freeze({
    input: "fixture:provider-error",
    final: "fixture provider failure",
  }),
  abort: Object.freeze({ input: "fixture:abort", final: "Prefix — **雪🙂**\nTail complete." }),
  twoTurn: Object.freeze({ input: "fixture:first", final: "First retained." }),
  queueSteer: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  queueRefresh: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  queueFollowUp: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  queueThree: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  streamFollow: Object.freeze({
    input: "slow pending tool refresh",
    final: "Let me check that for you.",
  }),
  quoteEditor: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  quoteCollapsed: Object.freeze({
    input: "Can you add image attachments?",
    final: "Mock response.",
  }),
  quotePairs: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  attachmentApiInvalidPng: Object.freeze({
    input: attachmentPlans.attachmentApiInvalidPng.input,
    final: "Mock response.",
  }),
  compactionSummary: Object.freeze({
    input: compactionPlans.compactionSummary.input,
    final: "Mock compacted context summary.",
  }),
  compactionAnimation: Object.freeze({
    input: compactionPlans.compactionAnimation.input,
    final: "Mock compacted context summary.",
  }),
  compactionVisual: Object.freeze({
    input: compactionPlans.compactionVisual.input,
    final: "Mock compacted context summary.",
  }),
  branchSummaryRetry: Object.freeze({
    input: compactionPlans.branchSummaryRetry.input,
    final: "Mock compacted context summary.",
  }),
  markdownCorePaced: Object.freeze({
    input: markdownPlans.markdownCorePaced.input,
    final: streamingMarkdownFixtureBlocks[1],
  }),
  markdownCoreBursty: Object.freeze({
    input: markdownPlans.markdownCoreBursty.input,
    final: streamingMarkdownFixtureBlocks[1],
  }),
  markdownSelectionPaced: Object.freeze({
    input: markdownPlans.markdownSelectionPaced.input,
    final: streamingMarkdownFixtureBlocks[1],
  }),
  markdownAdjacent: Object.freeze({
    input: "streaming markdown adjacent indexes",
    final:
      "## Adjacent block zero\n\nFirst independent buffer.\n\n## Adjacent block one\n\nSecond independent buffer.",
  }),
});
export type Scenario = keyof typeof plans;
export type MessageActionsScenario = "messageRerun" | "messageContinue";
export function isMessageActionsScenario(value: unknown): value is MessageActionsScenario {
  return value === "messageRerun" || value === "messageContinue";
}
export const queuePlans = Object.freeze({
  queueSteer: Object.freeze({
    mode: "steer" as const,
    inputs: Object.freeze(["steer it this way"]),
  }),
  queueRefresh: Object.freeze({
    mode: "steer" as const,
    inputs: Object.freeze(["keep this queued through refresh"]),
  }),
  queueFollowUp: Object.freeze({
    mode: "followUp" as const,
    inputs: Object.freeze(["summarize after that"]),
  }),
  queueThree: Object.freeze({
    mode: "steer" as const,
    inputs: Object.freeze(["first queued steer", "second queued steer", "third queued steer"]),
  }),
});
export const adjacentTextParts = Object.freeze([
  "## Adjacent block zero\n\nFirst independent buffer.",
  "## Adjacent block one\n\nSecond independent buffer.",
] as const);
export type QueueScenario = keyof typeof queuePlans;
export function isQueueScenario(value: unknown): value is QueueScenario {
  return typeof value === "string" && Object.hasOwn(queuePlans, value);
}
export interface QueueInputReceipt {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly sequence: number;
  readonly mode: "steer" | "followUp";
  readonly text: string;
}
export const runtimeScenarios = ["slowBackground", "quietBackground", "quietForeground"] as const;
export type RuntimeScenario = (typeof runtimeScenarios)[number];
export function isRuntimeScenario(value: unknown): value is RuntimeScenario {
  return typeof value === "string" && (runtimeScenarios as readonly string[]).includes(value);
}
export const roleNames = Object.freeze({
  current: "Current mock session",
  older: "Older mock session",
});
export type RoleName = keyof typeof roleNames;
export function isRoleName(value: unknown): value is RoleName {
  return value === "current" || value === "older";
}
export const streamFollowSeed = Object.freeze({
  input: "Can you add image attachments?",
  final:
    "## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n".repeat(
      18,
    ),
});
export interface SeededPlan {
  readonly seedInput: string;
  readonly seedFinal: string;
  readonly bodyInput: string;
  readonly bodyFinal: string;
  readonly gate: "prefix" | "before-final";
}
export function seededPlan(scenario: Scenario): SeededPlan | undefined {
  if (scenario === "routingRoot")
    return {
      seedInput: plans.routingRoot.input,
      seedFinal: plans.routingRoot.final,
      bodyInput: plans.routingRoot.secondInput,
      bodyFinal: plans.routingRoot.secondFinal,
      gate: "prefix",
    };
  if (scenario === "streamFollow")
    return {
      seedInput: streamFollowSeed.input,
      seedFinal: streamFollowSeed.final,
      bodyInput: plans.streamFollow.input,
      bodyFinal: plans.streamFollow.final,
      gate: "before-final",
    };
  if (isRuntimeScenario(scenario))
    return {
      seedInput: plans.routingRoot.input,
      seedFinal: plans.routingRoot.final,
      bodyInput: plans[scenario].input,
      bodyFinal: plans[scenario].final,
      gate: "before-final",
    };
  return undefined;
}
export function inputForRequest(scenario: Scenario, request: number): string {
  if (isNativeToolScenario(scenario)) {
    nativeToolRequest(scenario, request);
    return nativeToolInput(nativeToolPlans[scenario].kind, 1);
  }
  if (isCompactionScenario(scenario)) return summaryInput(scenario, request);
  if (scenario === "apiEventStream") {
    if (request !== 1) throw new Error("One API event input only");
    return plans.apiEventStream.input;
  }

  if (scenario === "customMessageCard") {
    if (request !== 1) throw new Error("One custom message request only");
    return customMessagePlan.input;
  }

  if (isSessionDefaultsScenario(scenario))
    throw new Error("Defaults input requires actual owned role authority");
  if (isCommandInputScenario(scenario)) {
    commandInputRequest(scenario, request);
    return commandInputPlans[scenario].wireInput;
  }
  if (isAttachmentScenario(scenario)) {
    throw new Error("Attachment first input requires actual owned pointer authority");
  }

  if (isMessageActionsScenario(scenario)) {
    if (request !== 1 && request !== 2) throw new Error("Invalid message action request ordinal");
    return request === 1 ? streamFollowSeed.input : plans[scenario].input;
  }
  if (isMarkdownScenario(scenario)) {
    if (request !== 1 && request !== 2 && request !== 3)
      throw new Error("Invalid Markdown request ordinal");
    return request === 1 ? streamFollowSeed.input : markdownPlans[scenario].wireInput; // Callback3 continues the SAME user input2.
  }
  if (isQuoteScenario(scenario)) {
    if (request === 1) return streamFollowSeed.input;
    if (scenario === "quotePairs" && request === 2) return "Create another response";
    throw new Error("Quoted submission requires bound source/range authority");
  }
  if (isQueueScenario(scenario)) {
    if (
      !Number.isSafeInteger(request) ||
      request < 1 ||
      request > queuePlans[scenario].inputs.length + 1
    )
      throw new Error("Invalid queue request ordinal");
    return request === 1 ? plans[scenario].input : queuePlans[scenario].inputs[request - 2]!;
  }
  if (request !== 1 && request !== 2) throw new Error("Invalid input request ordinal");
  const seeded = seededPlan(scenario);
  return seeded
    ? request === 1
      ? seeded.seedInput
      : seeded.bodyInput
    : scenario === "twoTurn" && request === 2
      ? "fixture:second"
      : plans[scenario].input;
}
export function isScenario(value: unknown): value is Scenario {
  return typeof value === "string" && Object.hasOwn(plans, value);
}
export function maximumRequests(scenario: Scenario): number {
  if (isNativeToolScenario(scenario)) return nativeToolPlans[scenario].requests;
  if (isCompactionScenario(scenario)) return compactionPlans[scenario].callbacks;

  return isCommandInputScenario(scenario)
    ? commandInputPlans[scenario].requests
    : isAttachmentScenario(scenario)
      ? attachmentPlans[scenario].requests
      : isMarkdownScenario(scenario)
        ? 3
        : isQueueScenario(scenario)
          ? queuePlans[scenario].inputs.length + 1
          : isQuoteScenario(scenario)
            ? quotePlans[scenario].requests
            : isMessageActionsScenario(scenario) ||
                ["tool", "toolError", "twoTurn", "incompleteTerminate"].includes(scenario) ||
                seededPlan(scenario)
              ? 2
              : 1;
}
export function requestOrdinalForScenario(scenario: Scenario, request: number): number {
  if (isNativeToolScenario(scenario)) return nativeToolRequest(scenario, request);
  if (isCompactionScenario(scenario)) return summaryOrdinal(scenario, request);

  if (
    request === 1 ||
    request === 2 ||
    ((request === 3 || request === 4) && scenario === "queueThree") ||
    (request === 3 && (scenario === "quotePairs" || isMarkdownScenario(scenario)))
  )
    return request;
  throw new Error("Invalid scenario request ordinal");
}
