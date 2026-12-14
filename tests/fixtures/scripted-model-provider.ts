import { terminatePlan, terminateEchoResult, assertTerminateMessages, assertTerminateEntries } from "./scriptedProviderTerminate.js";
import { assertQuietElapsedPlan, assertQuietContext } from "./scriptedProviderQuietElapsed.js";
import { inspectCompactToolFile } from "./scriptedProviderCompactTool.js";
import { nativeToolNewRegistry, isNativeToolScenario, nativeToolPlans, nativeToolNames, nativeToolCalls, nativeToolContent, nativeToolInput, nativeToolNeedsNew, nativeToolNewName, nativeToolDelay, nativeToolPacing, assertNativeToolLoadout, assertNativeToolCall, assertNativeToolResult, assertNativeToolContext, inspectNativeToolFile, type NativeToolKind } from "./scriptedProviderNativeTools.js";
import { compactionPlans, isCompactionScenario, isSummaryCallback, summaryOutput, summaryInput, summaryReadIndexes, summaryReadPath, summaryReadCallId, summaryReadIndex, summaryReadMarker, assertSummaryReadCall, assertSummaryReadResult, assertSummarySeedOwner, inspectSummaryFiles, captureSummaryProof, matchesSummaryContext, assertSummaryRoutingHistory, assertSummaryAgentContext, fixtureEstimatedUsage, branchRetryFailure } from "./scriptedProviderCompaction.js";
import { websiteStoryPlan, registerWebsiteStoryUi } from "./scriptedProviderWebsiteStory.js";
import { websiteStoryBootstrap, websiteStoryStartups, websiteOutput, websiteNames, websiteCalls, websiteToolMarker, assertWebsiteTools, assertWebsiteCall, assertWebsiteResult, assertWebsiteContext, inspectWebsiteFiles } from "./scriptedProviderWebsiteStoryRuntime.js";
import { assertRecommendedAddonContext, recommendedAddonTurn, registerRecommendedAddonCore } from "./scriptedProviderRecommendedAddons.js";
import { requiredRecommendedAddonTurn } from "./recommendedAddonsRuntime.js";
import { githubReferenceBootstrap, assertGithubContext, registerGithubReference } from "./scriptedProviderGithubReference.js";
import { visualRecoveryText, visualRecoveryError, recoveryHeading, recoveryThought, assertRecoveryInput, assertVisualRecoveryContext, captureVisualRecovery, visualRecoveryHookDiagnostic } from "./scriptedProviderVisualRecovery.js";
import { retryErrorPlan, retryError, assertRetryContext, assertRetryAssistant, captureRetrySnapshot } from "./scriptedProviderRetry.js";
import { customMessagePlan, customMessagePayload, customMessageWait, assertCustomMessageInput, assertCustomMessageHook, assertCustomMessageContext, assertCustomAbortedAssistant } from "./scriptedProviderCustomMessage.js";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, getCurrentTools, Type, type AssistantMessage, type Model, type Api, type TranscriptContext, type SimpleStreamOptions, type ToolCall } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ExtensionContext, type InputEvent, type InputEventResult, type ProviderConfig } from "@earendil-works/pi-coding-agent";
import { API, MODEL, PROVIDER, TOOLS, scriptedProviderMetadataConfig, scriptedProviderPresentation, ScriptedControl, verifyScriptedControlOwner, checkSignal, plans, seededPlan, inputForRequest, isQueueScenario, isQuoteScenario, quotePlans, adjacentTextParts, streamFollowSeed, providerTreeError, isMessageActionsScenario, sessionKey, nativeInputRefusalMarkers, type NativeInputRefusalMarker, type Scenario, type AttemptReceipt } from "./scriptedProviderControl.js";

import { isGalleryScenario, galleryContextReply, galleryReplyText } from "./scriptedProviderGallery.js";
import { isVisualScenario, visualInputs, visualInitialDelay, assertVisualContext } from "./scriptedProviderVisual.js";
import { isMarkdownScenario, streamingMarkdownFixtureBlocks, markdownRead, markdownToolCallId, markdownBoundaryDelay, markdownResponse, markdownResponseChunks, markdownResponseDelay, assertBuiltinReadTools, assertMarkdownReadCall, assertMarkdownReadPhase } from "./scriptedProviderMarkdown.js";

import { isRevealScenario, isControlledRevealScenario, revealPlans, revealFinal, revealChunk, assertControlledRevealMessages } from "./scriptedProviderReveal.js";
import { artifactPlan, isArtifactScenario, assertArtifactContext, assertArtifactInput, assertImageArtifactSystem, inspectImageArtifacts } from "./scriptedProviderImageArtifact.js";
import { isSessionDefaultsScenario, sessionDefaultsMember, sessionDefaultsInput, assertSessionDefaultsName, assertSessionDefaultsContext } from "./scriptedProviderSessionDefaults.js";
import { isNextFourScenario, nextFourRead, nextFourText, nextFourChunks, nextFourChunkDelay, nextFourInteractionPause, nextFourReadDelay, nextFourToolCallId, assertNextFourReadCall, assertNextFourReadPhase, assertNextFourContext, assertNextFourInput, assertNextFourSignal, assertEmptyPublicCommands } from "./scriptedProviderNextFour.js";

import { isAttachmentScenario, attachmentPlans, attachmentReportOutput } from "./scriptedProviderAttachments.js";
import { inspectOwnedAttachment } from "./scriptedProviderControl.js";

/** Original mock presentation/artifact branches append a complete message, not live text deltas. */
export function isFinalOnlyPresentationScenario(scenario: Scenario): boolean {
  return scenario === "recommendedAddons" || scenario === "githubReference" || scenario === "retryErrors" || isGalleryScenario(scenario) || isArtifactScenario(scenario) || isVisualScenario(scenario);
}

export function assertAutomaticThinkingContext(messages: TranscriptContext["messages"], request: number, scenario: "thinkingCardAutomatic" | "apiEventApproved" = "thinkingCardAutomatic"): void {
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system"); const user = turns[0];
  if (request !== 1 || turns.length !== 1 || user?.role !== "user" || (typeof user.content === "string" ? user.content !== plans[scenario].input
    : JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: plans[scenario].input }]))) throw new Error("Automatic thinking requires exact empty-history first input");
}
export function fixtureModelState(model: Pick<Model<Api>, "id" | "provider" | "api"> | undefined): "absent" | "expected" | "unexpected" {
  return !model ? "absent" : model.id === MODEL && model.provider === PROVIDER && model.api === API ? "expected" : "unexpected";
}
export function assertFixtureModel(model: Pick<Model<Api>, "id" | "provider" | "api"> | undefined): void {
  const state = fixtureModelState(model);
  if (state !== "expected") throw new Error(state === "absent" ? "Wrong fixture model/API: absent-model" : "Wrong fixture model/API: unexpected-model");
}
export function assertFixtureTools(names: readonly string[]): void {
  if (names.length !== TOOLS.length || TOOLS.some(name => !names.includes(name))) throw new Error("Wrong fixture active tools");
}
function message(model: Model<Api>): AssistantMessage {
  return { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), content: [], stopReason: "pending",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
function text(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") { if (content.length > 100_000) throw new Error("Context text bound"); return content; }
  if (content.length > 64) throw new Error("Context block bound");
  let result = "";
  for (const block of content) { if (block.type === "text" && block.text) { if (block.text.length + result.length > 100_000) throw new Error("Context text bound"); result += block.text; } }
  return result;
}
export function assertRoutingContext(messages: TranscriptContext["messages"], request: number): void {
  assertSeededContext(messages, request, "routingRoot");
}
export function assertSeededContext(messages: TranscriptContext["messages"], request: number, scenario: Scenario): void {
  const plan = seededPlan(scenario); if (!plan) throw new Error("Not a finite seeded plan");
  const users = messages.filter(item => item.role === "user");
  const assistants = messages.filter(item => item.role === "assistant");
  if (request === 1) {
    if (users.length !== 1 || text(users[0]!.content) !== plan.seedInput || assistants.length !== 0) throw new Error("Unexpected routing seed context");
  } else if (request === 2) {
    const seed = assistants[0];
    if (users.length !== 2 || text(users[0]!.content) !== plan.seedInput
      || text(users[1]!.content) !== plan.bodyInput || assistants.length !== 1
      || !seed || seed.stopReason !== "stop" || text(seed.content) !== plan.seedFinal
      || seed.provider !== PROVIDER || seed.model !== MODEL || seed.api !== API) throw new Error("Retained routing seed context missing");
  } else throw new Error("Unexpected routing context ordinal");
}
export function assertQueuedContext(messages: TranscriptContext["messages"], request: number, scenario: Scenario): void {
  if (!isQueueScenario(scenario)) throw new Error("Not a finite queue plan");
  inputForRequest(scenario, request); // Per-plan2/4 bound, never a global ordinal widening.
  const turns = messages.filter(item => item.role !== "system");
  if (turns.length !== request * 2 - 1) throw new Error("Unexpected queued context length");
  for (let index = 0; index < turns.length; index++) {
    const item = turns[index]!;
    if (index % 2 === 0) {
      if (item.role !== "user" || text(item.content) !== inputForRequest(scenario, index / 2 + 1)) throw new Error("Unexpected queued user order");
    } else if (item.role !== "assistant" || item.stopReason !== "stop" || text(item.content) !== plans[scenario].final
      || item.provider !== PROVIDER || item.model !== MODEL || item.api !== API) throw new Error("Missing completed queued assistant context");
  }
}
export function assertQuotedContext(messages: TranscriptContext["messages"], scenario: Scenario, expectedInputs: readonly string[]): void {
  if (!isQuoteScenario(scenario) || expectedInputs.length < 1 || expectedInputs.length > quotePlans[scenario].requests
    || expectedInputs[0] !== streamFollowSeed.input || (scenario === "quotePairs" && expectedInputs.length > 1 && expectedInputs[1] !== "Create another response")) throw new Error("Invalid finite quote context plan");
  const turns = messages.filter(item => item.role !== "system");
  if (turns.length !== expectedInputs.length * 2 - 1) throw new Error("Unexpected quote context length");
  for (let index = 0; index < turns.length; index++) {
    const item = turns[index]!;
    if (index % 2 === 0) {
      if (item.role !== "user" || text(item.content) !== expectedInputs[index / 2]) throw new Error("Unexpected quote user context");
    } else if (item.role !== "assistant" || item.stopReason !== "stop" || item.provider !== PROVIDER || item.api !== API || item.model !== MODEL
      || text(item.content) !== (index === 1 ? streamFollowSeed.final : "Mock response.")) throw new Error("Missing actual completed quote history");
  }
}
export function assertAttachmentContext(messages: TranscriptContext["messages"], scenario: Scenario, request: number, firstText: string): void {
  if (!isAttachmentScenario(scenario) || (request !== 1 && !(request === 2 && attachmentPlans[scenario].requests === 2))) throw new Error("Invalid pointer context ordinal");
  const turns = messages.filter(item => item.role !== "system");
  const user = (index: number, expected: string) => {
    const item = turns[index]; return item?.role === "user" && (typeof item.content === "string" ? item.content === expected
      : item.content.length === 1 && item.content[0]?.type === "text" && item.content[0].text === expected);
  };
  if (turns.length !== (request === 1 ? 1 : 3) || !user(0, firstText)) throw new Error("Actual pointer user context mismatch");
  if (request === 2) {
    const prior = turns[1];
    if (prior?.role !== "assistant" || prior.stopReason !== "stop" || prior.provider !== PROVIDER || prior.api !== API || prior.model !== MODEL
      || prior.content.length !== 1 || prior.content[0]?.type !== "text" || prior.content[0].text !== "Mock response." || !user(2, inputForRequest(scenario, 2))) throw new Error("Actual report continuation context mismatch");
  }
}
export function assertGenericMarkdownContext(messages: TranscriptContext["messages"], request: number): void {
  const turns = messages.filter(item => item.role !== "system"); const user = turns[0];
  if (request !== 1 || turns.length !== 1 || user?.role !== "user") throw new Error("Unexpected generic markdown context");
  const content = user.content;
  if (typeof content === "string" ? content !== plans.markdown.input
    : content.length !== 1 || content[0]?.type !== "text" || content[0].text !== plans.markdown.input) throw new Error("Wrong generic markdown user input");
}
export function assertRevealContext(messages: TranscriptContext["messages"], scenario: Scenario, request: number): void {
  if (isControlledRevealScenario(scenario)) messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system"); const user = turns[0];
  if (!isRevealScenario(scenario) || request !== 1 || turns.length !== 1 || user?.role !== "user") throw new Error("Unexpected finite reveal context");
  const content = user.content;
  if (typeof content === "string" ? content !== revealPlans[scenario].input
    : content.length !== 1 || content[0]?.type !== "text" || content[0].text !== revealPlans[scenario].input) throw new Error("Wrong finite reveal user input");
}
export function assertTreeProfileContext(messages: TranscriptContext["messages"], scenario: Scenario, request: number): void {
  const turns = messages.filter(item => item.role !== "system");
  const user = (index: number, expected: string) => {
    const item = turns[index]; return item?.role === "user" && (typeof item.content === "string" ? item.content === expected
      : item.content.length === 1 && item.content[0]?.type === "text" && item.content[0].text === expected);
  };
  if (scenario === "providerErrorTree") {
    if (request !== 1 || turns.length !== 1 || !user(0, plans.providerErrorTree.input)) throw new Error("Unexpected provider error tree context");
    return;
  }
  if (!isMessageActionsScenario(scenario) || (request !== 1 && request !== 2)) throw new Error("Invalid message action context plan");
  if (request === 1 || scenario === "messageRerun") {
    // Rerun's actual active branch starts before the selected user, NOT the old linear transcript.
    if (turns.length !== 1 || !user(0, streamFollowSeed.input)) throw new Error("Unexpected actual rerun/seed branch");
  } else {
    const seed = turns[1];
    if (turns.length !== 3 || !user(0, streamFollowSeed.input)
      || seed?.role !== "assistant" || seed.stopReason !== "stop" || seed.provider !== PROVIDER || seed.api !== API || seed.model !== MODEL
      || seed.content.length !== 1 || seed.content[0]?.type !== "text" || seed.content[0].text !== streamFollowSeed.final || !user(2, plans.messageContinue.input)) throw new Error("Unexpected actual continue branch");
  }
}
export function assertMarkdownContext(messages: TranscriptContext["messages"], request: number, scenario: Scenario, sessionId: string): void {
  if ((!isMarkdownScenario(scenario) && scenario !== "minimalScrollAutomatic") || ![1, 2, 3].includes(request)) throw new Error("Invalid Markdown context plan");
  const minimal = scenario === "minimalScrollAutomatic";
  if (minimal) messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system");
  if (turns.length !== (request === 1 ? 1 : request === 2 ? 3 : 5)
    || turns[0]?.role !== "user" || text(turns[0].content) !== streamFollowSeed.input) throw new Error("Wrong Markdown seed context");
  if (minimal && typeof turns[0]?.content !== "string" && JSON.stringify(turns[0]?.content) !== JSON.stringify([{ type: "text", text: streamFollowSeed.input }])) throw new Error("Minimal seed must be text only");
  if (request === 1) return;
  const seed = turns[1]; const user = turns[2];
  if (seed?.role !== "assistant" || seed.stopReason !== "stop" || seed.provider !== PROVIDER || seed.model !== MODEL || seed.api !== API
    || text(seed.content) !== streamFollowSeed.final || user?.role !== "user" || text(user.content) !== inputForRequest(scenario, 2)) throw new Error("Missing actual Markdown seed/user");
  if (minimal && (JSON.stringify(seed.content) !== JSON.stringify([{ type: "text", text: streamFollowSeed.final }])
    || typeof user.content !== "string" && JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: plans.minimalScrollAutomatic.input }]))) throw new Error("Minimal actual seed/body parts refused");
  if (request === 2) return;
  const read = minimal ? nextFourRead("interleavingRead")! : markdownRead;
  const prior = turns[3]; const result = turns[4];
  if (prior?.role !== "assistant" || prior.stopReason !== "toolUse" || prior.provider !== PROVIDER || prior.model !== MODEL || prior.api !== API
    || prior.content.length !== 2 || prior.content[0]?.type !== "text" || prior.content[0].text !== (minimal ? plans.minimalScrollAutomatic.prefix : streamingMarkdownFixtureBlocks[0])
    || prior.content[1]?.type !== "toolCall") throw new Error("Missing actual pre-read assistant");
  if (minimal) assertNextFourReadCall("interleavingRead", sessionId, prior.content[1].name, prior.content[1].id, prior.content[1].arguments);
  else assertMarkdownReadCall(scenario, sessionId, prior.content[1].name, prior.content[1].id, prior.content[1].arguments);
  if (result?.role !== "toolResult" || result.toolName !== "read" || result.toolCallId !== (minimal ? nextFourToolCallId(sessionId) : markdownToolCallId(sessionId)) || result.isError !== false
    || result.content.length !== 1 || result.content[0]?.type !== "text" || result.content[0].text !== read.contents) throw new Error("Actual builtin read result mismatch");
}
/** Chunk waits use ONLY the provider's real supplied signal; no fabricated signal. */
async function markdownWait(milliseconds: number, control: ScriptedControl, signal?: AbortSignal): Promise<void> {
  checkSignal(signal); if (control.remaining() < milliseconds) throw new Error("Markdown fixed budget exhausted");
  if (!milliseconds) return;
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new Error("fixture aborted")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, milliseconds);
    signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
  });
  checkSignal(signal); control.remaining();
}
function payloadText(value: unknown, maximum = 512): string {
  if (typeof value !== "object" || value === null || !("text" in value) || typeof value.text !== "string" || value.text.length > maximum) throw new Error("Unsupported fixture payload replacement");
  return value.text;
}

async function payloadHook(options: SimpleStreamOptions | undefined, payload: { text: string }, model: Model<Api>, remaining: number): Promise<unknown> {
  checkSignal(options?.signal);
  if (!options?.onPayload) return undefined;
  return new Promise((resolve, reject) => {
    const signal = options.signal;
    let finished = false;
    const finish = (failed: boolean, value: unknown) => { if (finished) return; finished = true; clearTimeout(timer); signal?.removeEventListener("abort", abort); failed ? reject(value) : resolve(value); };
    const abort = () => finish(true, new Error("fixture aborted"));
    const timer = setTimeout(() => finish(true, new Error("Fixture hook deadline exceeded")), remaining);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { Promise.resolve(options.onPayload?.(payload, model)).then(value => finish(false, value), error => finish(true, error)); }
    catch (error) { finish(true, error); }
  });
}

/** Unit-callable provider transport. This function is NOT an agent/session implementation. */
export function makeScriptedStream(control: ScriptedControl) {
  return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    const stream = createAssistantMessageEventStream(); const output = message(model);
    let lease: ReturnType<ScriptedControl["acquire"]> | undefined;
    let sessionId: string | undefined;
    let estimateSummaryUsage = false;
    let summaryOwnerSessionId: string | undefined; // Never replaces the native options.sessionId in attempt records.
    let setupError: unknown;
    let textOpen = false; let thinkingOpen = false; let finiteTreeError = false; let finiteRetryError: string | undefined;
    let attempt: AttemptReceipt | undefined;
    try {
      attempt = control.beginAttempt(options?.sessionId); // Invocation observation precedes all request admission guards.
      // A native Stop may arrive after the custom commit but before this actual
      // callback. Validate its context/identity before observing that aborted signal.
      if (options?.signal?.aborted) {
        const custom = typeof options.sessionId === "string" && control.binding(options.sessionId).scenario === "customMessageCard";
        if (!custom) checkSignal(options.signal);
      } else checkSignal(options?.signal);
      assertFixtureModel(model);
      const nativeRoutingId = sessionKey(options?.sessionId ?? "");
      if (existsSync(join(control.root, `${nativeRoutingId}.binding.json`))) sessionId = nativeRoutingId;
      else {
        if (options?.cacheRetention !== "none" || !(options.signal instanceof AbortSignal) || !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(nativeRoutingId)) throw new Error("Unowned native routing ID");
        const candidates = control.loadedSessions().filter(value => { const binding = control.binding(value.sessionId); if (!isCompactionScenario(binding.scenario) || binding.role !== "current") return false;
          const proof = control.summaryProof(value.sessionId);
          if (proof && binding.scenario !== "branchSummaryRetry") assertSummarySeedOwner(control, value.sessionId, join(dirname(control.root), "workspace"));
          return !!proof && matchesSummaryContext(context, proof); });
        if (candidates.length !== 1) throw new Error("Native summary routing requires one exact actual-owner proof");
        sessionId = candidates[0]!.sessionId; summaryOwnerSessionId = sessionId;
        assertSummaryRoutingHistory(nativeRoutingId, sessionId, control.attempts());
      }
      if (context.messages.length > 128) throw new Error("Context message bound");
      for (const item of context.messages) {
        if (item.role === "system" && ((item.toolsAdded?.length ?? 0) > 32 || (item.toolsRemoved?.length ?? 0) > 32)) throw new Error("Context tool declaration bound");
      }
      const names = getCurrentTools(context.messages).map(tool => tool.name);
      const scenario = control.binding(sessionId).scenario;
      if (isNativeToolScenario(scenario)) {
        if (JSON.stringify([...names].sort()) !== JSON.stringify([...nativeToolNames(nativeToolPlans[scenario].kind)].sort())) throw new Error("Native actual model builtin set refused");
      } else if (isCompactionScenario(scenario)) {
        if (summaryOwnerSessionId ? names.length !== 0 : scenario === "branchSummaryRetry" ? false : names.length !== 1 || names[0] !== "read") throw new Error("Summary actual tool context refused");
        if (!summaryOwnerSessionId && scenario === "branchSummaryRetry") assertFixtureTools(names);
      } else if (scenario === "websiteStory") {
        if (names.length !== 2 || !names.includes("read") || !names.includes("write")) throw new Error("Website actual model tools refused");
      } else if (((isMarkdownScenario(scenario) || scenario === "minimalScrollAutomatic") && control.has(sessionId, 2, "input")) || (isNextFourScenario(scenario) && nextFourRead(scenario))) {
        if (names.length !== 1 || names[0] !== "read") throw new Error("Wrong Markdown model tools");
      } else assertFixtureTools(names);
      lease = control.acquire(sessionId); // Synchronous, including exclusive durable key, before hook/await.
    } catch (error) { setupError = error; }
    const run = async () => {
      try {
        if (setupError) throw setupError;
        if (!lease || !sessionId) throw new Error("Missing request lease");
        const { request } = lease; const binding = control.binding(sessionId); const plan = plans[binding.scenario];
        if (!control.has(sessionId, 1, "input")) throw new Error("No public input admission");
        const users = context.messages.filter(item => item.role === "user");
        const lastUser = users.at(-1);
        if (binding.scenario === "quietRuntime" && existsSync(join(control.root, "quiet-elapsed.json"))) {
          assertQuietElapsedPlan(control.read("quiet-elapsed.json"), control.nonce, sessionId);
          if (binding.role !== "current" || options?.maxRetries !== 0) throw new Error("Quiet elapsed callback authority refused");
          assertQuietContext(context.messages, request, options?.signal); control.requireStartupCommands(sessionId);
          control.mark(sessionId, request, "context");
        }
        if (isNativeToolScenario(binding.scenario)) {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (options?.maxRetries !== 0) throw new Error("Native provider retry disabled");
          assertNativeToolContext(context.messages, nativeToolPlans[binding.scenario].kind, request, sessionId, { provider: PROVIDER, model: MODEL, api: API });
          control.mark(sessionId, request, "context");
        } else if (isCompactionScenario(binding.scenario)) {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (options?.maxRetries !== 0 || binding.role !== "current") throw new Error("Summary callback owner/retry settings refused");
          if (binding.scenario !== "branchSummaryRetry") assertSummarySeedOwner(control, sessionId, join(dirname(control.root), "workspace"));
          if (isSummaryCallback(binding.scenario, request)) {
            const proof = control.summaryProof(sessionId);
            if (!summaryOwnerSessionId || !proof || !matchesSummaryContext(context, proof)) throw new Error("Summary native operation/context phase refused");
            if (binding.scenario !== "compactionVisual" && binding.scenario !== "branchSummaryRetry" && !control.has(sessionId, 1, "summary-controller-input")) throw new Error("Summary exact handled input missing");
          } else {
            if (summaryOwnerSessionId) throw new Error("Summary route cannot impersonate an agent session");
            assertSummaryAgentContext(context, binding.scenario, request, sessionId, { provider: PROVIDER, model: MODEL, api: API });
            if (request === 2 && binding.scenario !== "branchSummaryRetry") for (const index of summaryReadIndexes) if (!control.has(sessionId, 1, summaryReadMarker(index, "end"))) throw new Error("Summary read continuation precedes native results");
          }
          estimateSummaryUsage = true; control.mark(sessionId, request, "context");
        } else if (binding.scenario === "websiteStory") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (options?.maxRetries !== 0 || binding.role !== "current" || websiteStoryStartups(control)[0]?.sessionId !== sessionId) throw new Error("Website callback authority refused");
          assertWebsiteContext(context.messages, sessionId, request, { provider: PROVIDER, model: MODEL, api: API });
          if (request === 2 && (!control.has(sessionId, 1, "website-read-end") || !control.has(sessionId, 1, "website-write-end"))) throw new Error("Website continuation precedes actual SDK results");
          inspectWebsiteFiles(join(dirname(control.root), "workspace"), control.identity.uid, request === 2, request === 2 ? websiteOutput(control, sessionId) : undefined);
          control.mark(sessionId, request, "context");
        } else if (binding.scenario === "recommendedAddons") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (options?.maxRetries !== 0) throw new Error("Recommended add-ons provider retries must remain disabled");
          assertRecommendedAddonContext(context.messages, control.recommendedAddonIndex(sessionId), request);
          inspectImageArtifacts(join(dirname(control.root), "workspace"), control.identity.uid, undefined, "visual"); control.mark(sessionId, request, "context");
        } else if (binding.scenario === "githubReference") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (!githubReferenceBootstrap(control)) throw new Error("GitHub startup authority missing");
          assertGithubContext(context.messages, request, options?.maxRetries); control.mark(sessionId, request, "context");
        } else if (binding.scenario === "visualRecovery") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (control.visualRegistry()?.created?.sessionId !== sessionId) throw new Error("Recovery callback actual New owner");
          assertVisualRecoveryContext(context.messages, request, { provider: PROVIDER, model: MODEL, api: API }, options?.maxRetries);
          inspectImageArtifacts(join(dirname(control.root), "workspace"), control.identity.uid, undefined, "visual"); control.mark(sessionId, request, "context");
        } else if (binding.scenario === "retryErrors") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          assertRetryContext(context.messages, request, options?.maxRetries); control.mark(sessionId, request, "context");
        } else if (binding.scenario === "customMessageCard") {
          if (options?.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new Error("Custom callback signal is not native");
          control.requireStartupCommands(sessionId);
          if (!control.has(sessionId, 1, "custom-hook-returned")) throw new Error("Custom public hook not observed");
          assertCustomMessageContext(context.messages, request); control.mark(sessionId, 1, "context");
        } else if (isGalleryScenario(binding.scenario)) {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          const kind = galleryContextReply(context.messages, binding.scenario, request, control.galleryInputs(sessionId), { provider: PROVIDER, model: MODEL, api: API });
          control.galleryReply(sessionId, request, kind);
          inspectImageArtifacts(join(dirname(control.root), "workspace"), control.identity.uid); control.mark(sessionId, request, "context");
        } else if (isVisualScenario(binding.scenario)) {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (control.visualRegistry()?.created?.sessionId !== sessionId) throw new Error("Starter visual session cannot prompt");
          assertVisualContext(context.messages, binding.scenario, request, plan.final, { provider: PROVIDER, model: MODEL, api: API }, binding.scenario === "visualQueue" ? control.visualQueuedInputs(sessionId).length : 0);
          inspectImageArtifacts(join(dirname(control.root), "workspace"), control.identity.uid, undefined, "visual"); control.mark(sessionId, request, "context");
        } else {
          const expected = control.expectedInput(sessionId, request);
          if (!lastUser || text(lastUser.content) !== expected) throw new Error("Unexpected context marker");
        }
        if (binding.scenario === "thinkingCardAutomatic" || binding.scenario === "apiEventApproved") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          assertAutomaticThinkingContext(context.messages, request, binding.scenario); control.mark(sessionId, request, "context");
        }
        if (isSessionDefaultsScenario(binding.scenario)) {
          if (request !== 1) throw new Error("One defaults callback only");
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          const registry = control.sessionDefaultsRegistry(); if (!registry) throw new Error("Missing defaults registry");
          assertSessionDefaultsContext(context.messages, binding.scenario, sessionDefaultsMember(registry, sessionId).index); control.mark(sessionId, 1, "context");
        }
        if (isNextFourScenario(binding.scenario)) {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          assertNextFourContext(context.messages, binding.scenario, request, sessionId, { provider: PROVIDER, model: MODEL, api: API });
          if (request === 2 && (!control.has(sessionId, 1, "sdk-tool-end") || !control.has(sessionId, 1, "read-boundary"))) throw new Error("Missing actual next-four builtin read");
          control.mark(sessionId, request, "context");
        }
        if (isQueueScenario(binding.scenario)) {
          assertQueuedContext(context.messages, request, binding.scenario);
          if (request > 1) {
            if (control.queueInputs(sessionId).length < request - 1) throw new Error("Missing queued input admission");
            control.mark(sessionId, request, "context");
          }
        }
        if (isQuoteScenario(binding.scenario)) assertQuotedContext(context.messages, binding.scenario,
          Array.from({ length: request }, (_, index) => control.expectedInput(sessionId!, index + 1)));
        if (isAttachmentScenario(binding.scenario)) {
          const receipt = control.attachmentInputReceipt(sessionId, 1);
          if (!receipt.file || !receipt.physical) throw new Error("Missing actual owned pointer");
          inspectOwnedAttachment(join(dirname(control.root), "workspace"), control.identity.uid, binding.scenario, receipt.file, receipt.physical);
          assertAttachmentContext(context.messages, binding.scenario, request, receipt.text);
          control.mark(sessionId, request, "context");
        }
        if (isArtifactScenario(binding.scenario)) {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          assertArtifactContext(binding.scenario, context.messages, request);
          inspectImageArtifacts(join(dirname(control.root), "workspace"), control.identity.uid);
          control.mark(sessionId, 1, "context");
        }
        if (binding.scenario === "markdown") { assertGenericMarkdownContext(context.messages, request); control.mark(sessionId, 1, "context"); }
        if (isRevealScenario(binding.scenario)) {
          assertRevealContext(context.messages, binding.scenario, request);
          if (isControlledRevealScenario(binding.scenario)) {
            assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
            if (options?.maxRetries !== 0) throw new Error("Controlled reveal provider retries must remain disabled");
          }
          control.mark(sessionId, 1, "context");
        }
        if (binding.scenario === "providerErrorTree" || isMessageActionsScenario(binding.scenario)) {
          assertTreeProfileContext(context.messages, binding.scenario, request);
          if (request === 2) {
            if (!control.has(sessionId, 2, "input") || !control.has(sessionId, 1, "done")) throw new Error("Missing message action input/seed");
            control.mark(sessionId, request, "context");
          }
        }
        if (isMarkdownScenario(binding.scenario) || binding.scenario === "minimalScrollAutomatic") {
          if (binding.scenario === "minimalScrollAutomatic") { assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId); }
          assertMarkdownContext(context.messages, request, binding.scenario, sessionId);
          if (binding.scenario === "minimalScrollAutomatic" && request === 1) control.mark(sessionId, request, "context");
          if (request > 1) {
            if (!control.has(sessionId, 2, "input") || !control.has(sessionId, 1, "done")) throw new Error("Missing Markdown body admission");
            if (request === 3 && (!control.has(sessionId, 2, "sdk-tool-end") || !control.has(sessionId, 2, "read-boundary"))) throw new Error("Missing native read observations");
            control.mark(sessionId, request, "context");
          }
        }
        let finalText: string = isCompactionScenario(binding.scenario) ? summaryOutput(binding.scenario, request) : binding.scenario === "websiteStory" ? (request === 1 ? websiteStoryPlan.intro : websiteStoryPlan.final) : binding.scenario === "recommendedAddons" ? requiredRecommendedAddonTurn(control.recommendedAddonIndex(sessionId)).final : binding.scenario === "minimalScrollAutomatic" ? (request === 1 ? streamFollowSeed.final : request === 2 ? plans.minimalScrollAutomatic.prefix : plans.minimalScrollAutomatic.final) : isGalleryScenario(binding.scenario) ? galleryReplyText(binding.scenario, control.galleryReply(sessionId, request)) : isNextFourScenario(binding.scenario) ? nextFourText(binding.scenario, request)
          : (isQuoteScenario(binding.scenario) || isMarkdownScenario(binding.scenario) || isMessageActionsScenario(binding.scenario)) && request === 1 ? streamFollowSeed.final
          : isMarkdownScenario(binding.scenario) ? markdownResponse(binding.scenario, request)
          : isAttachmentScenario(binding.scenario) && request === 2 ? attachmentReportOutput : plan.final;
        if (isQuoteScenario(binding.scenario) && request > 1) control.mark(sessionId, request, "context");
        if (binding.scenario === "visualRecovery") finalText = visualRecoveryText(request);
        const seeded = seededPlan(binding.scenario);
        if (seeded) {
          assertSeededContext(context.messages, request, binding.scenario);
          finalText = request === 1 ? seeded.seedFinal : seeded.bodyFinal;
          if (request === 2) {
            if (!control.has(sessionId, 2, "input") || !control.has(sessionId, 1, "done")) throw new Error("Routing seed not completed/admitted");
            control.mark(sessionId, request, "context");
          }
        }
        if (binding.scenario === "twoTurn" && request === 2) {
          if (!control.has(sessionId, 2, "input") || users.length !== 2 || text(users[0]!.content) !== plans.twoTurn.input
            || !context.messages.some(item => item.role === "assistant" && item.stopReason === "stop" && text(item.content) === plans.twoTurn.final)) throw new Error("Retained SDK context missing");
          control.mark(sessionId, request, "context"); finalText = "Second retained context verified.";
        }
        if (binding.scenario === "incompleteTerminate") {
          assertNextFourSignal(options?.signal); control.requireStartupCommands(sessionId);
          if (binding.role !== "current" || options?.maxRetries !== 0 || control.has(sessionId, 2, "input")) throw new Error("Terminate callback owner refused");
          if (request === 2 && (!control.has(sessionId, 1, "native-sdk-ended") || !control.has(sessionId, 1, "sdk-tool-end") || !control.has(sessionId, 1, "tool-final"))) throw new Error("Terminate continuation precedes real SDK end");
          assertTerminateMessages(context.messages, sessionId, request === 1 ? "input" : "tail", { provider: PROVIDER, model: MODEL, api: API, name: binding.name });
          control.mark(sessionId, request, "context");
          if (request === 2) control.mark(sessionId, request, "tool-result");
        }
        if ((binding.scenario === "tool" || binding.scenario === "toolError") && request === 2) {
          const toolName = binding.scenario === "tool" ? "fixture_echo" : "fixture_fail";
          const results = context.messages.filter(item => item.role === "toolResult");
          const result = results.at(-1);
          if (results.length !== 1 || !result || result.toolCallId !== `fixture-${sessionId}` || result.toolName !== toolName
            || result.isError !== (binding.scenario === "toolError") || text(result.content) !== (binding.scenario === "tool" ? "Echo: synthetic" : "fixture tool failure")) throw new Error("Actual SDK tool result mismatch");
          control.mark(sessionId, request, "tool-result");
        }
        checkSignal(options?.signal);
        const payload = { text: finalText };
        const replacement = await payloadHook(options, payload, model, control.remaining());
        finalText = payloadText(replacement === undefined ? payload : replacement,
          isCompactionScenario(binding.scenario) ? summaryOutput(binding.scenario, request).length : isNextFourScenario(binding.scenario) ? nextFourText(binding.scenario, request).length
            : (binding.scenario === "minimalScrollAutomatic" || binding.scenario === "streamFollow" || isQuoteScenario(binding.scenario) || isMarkdownScenario(binding.scenario) || isMessageActionsScenario(binding.scenario)) && request === 1 ? streamFollowSeed.final.length
            : isMarkdownScenario(binding.scenario) ? streamingMarkdownFixtureBlocks[request === 2 ? 0 : 1].length : 512);
        if (isNativeToolScenario(binding.scenario) && finalText !== plan.final) throw new Error("Native immutable model payload refused");
        if (isCompactionScenario(binding.scenario) && finalText !== summaryOutput(binding.scenario, request)) throw new Error("Summary immutable model output refused");
        if (binding.scenario === "websiteStory" && finalText !== (request === 1 ? websiteStoryPlan.intro : websiteStoryPlan.final)) throw new Error("Website immutable model text refused");
        if (binding.scenario === "recommendedAddons" && finalText !== requiredRecommendedAddonTurn(control.recommendedAddonIndex(sessionId)).final) throw new Error("Recommended add-ons immutable scene payload refused");
        if (binding.scenario === "minimalScrollAutomatic" && finalText !== (request === 1 ? streamFollowSeed.final : request === 2 ? plans.minimalScrollAutomatic.prefix : plans.minimalScrollAutomatic.final)) throw new Error("Minimal immutable model text refused");
        if ((binding.scenario === "thinkingCardAutomatic" || binding.scenario === "apiEventApproved") && finalText !== plans.thinkingCardAutomatic.final) throw new Error("Automatic thinking immutable final refused");
        if (binding.scenario === "visualRecovery" && finalText !== visualRecoveryText(request)) throw new Error("Recovery immutable model payload refused");
        if (binding.scenario === "incompleteTerminate" && finalText !== terminatePlan.final) throw new Error("Terminate immutable output refused");
        if (binding.scenario === "retryErrors" && finalText !== retryErrorPlan.final) throw new Error("Retry immutable recovery payload refused");
        if (binding.scenario === "customMessageCard" && finalText !== customMessagePlan.final) throw new Error("Custom immutable payload refused");
        if (isGalleryScenario(binding.scenario) && finalText !== galleryReplyText(binding.scenario, control.galleryReply(sessionId, request))) throw new Error("Gallery immutable final-only payload refused");
        if (isVisualScenario(binding.scenario) && finalText !== plan.final) throw new Error("Visual immutable payload refused");
        if (isArtifactScenario(binding.scenario) && finalText !== artifactPlan(binding.scenario).final) throw new Error("Finite artifact immutable text payload refused");
        if (isSessionDefaultsScenario(binding.scenario) && finalText !== "Mock response.") throw new Error("Defaults immutable ordinary payload refused");
        if (isNextFourScenario(binding.scenario) && finalText !== nextFourText(binding.scenario, request)) throw new Error("Next-four immutable payload replacement refused");
        if (isMarkdownScenario(binding.scenario) && finalText !== (request === 1 ? streamFollowSeed.final : markdownResponse(binding.scenario, request))) throw new Error("Rich immutable payload replacement refused");
        if (isAttachmentScenario(binding.scenario) && finalText !== (request === 2 ? attachmentReportOutput : "Mock response.")) throw new Error("Finite pointer payload replacement refused");
        if (isRevealScenario(binding.scenario) && finalText !== revealFinal(binding.scenario)) throw new Error("Finite reveal payload replacement refused");
        checkSignal(options?.signal);
        // There is no HTTP response; do not fabricate an onResponse callback.
        if (binding.scenario === "providerError") throw new Error("fixture provider failure");
        if (binding.scenario === "providerErrorTree") { finiteTreeError = true; throw new Error("finite provider tree presentation error"); }
        if (binding.scenario === "visualRecovery" && request >= 3) { finiteRetryError = visualRecoveryError(request); throw new Error("finite native visual recovery model failure"); }
        if (binding.scenario === "retryErrors" && request < 5) { finiteRetryError = retryError(request); throw new Error("finite retryable model failure"); }
        if (binding.scenario === "branchSummaryRetry" && (request === 3 || request === 4)) { finiteRetryError = branchRetryFailure; throw new Error("finite native summary transient failure"); }
        stream.push({ type: "start", partial: output });
        if (isCompactionScenario(binding.scenario) && isSummaryCallback(binding.scenario, request)) {
          if (compactionPlans[binding.scenario].slow) await markdownWait(5000, control, options?.signal);
          if (binding.scenario === "branchSummaryRetry") await markdownWait(500, control, options?.signal);
        }
        if (binding.scenario === "attachmentCorrelation") await markdownWait(750, control, options?.signal);
        if (binding.scenario === "visualQueue" && request === 1) await markdownWait(visualInitialDelay, control, options?.signal);
        if (binding.scenario === "quietRuntime" || (isQueueScenario(binding.scenario) && request === 1) || (seeded?.gate === "before-final" && request === 2)) {
          control.mark(sessionId, request, "held");
          await control.waitGate(sessionId, request, "model", options?.signal); checkSignal(options?.signal);
        }
        if (binding.scenario === "thinkingCard" || binding.scenario === "thinkingCardAutomatic" || binding.scenario === "apiEventApproved" || binding.scenario === "visualRecovery" && request === 2) {
          const thought = { type: "thinking" as const, thinking: "" }; output.content.push(thought);
          thinkingOpen = true; stream.push({ type: "thinking_start", contentIndex: 0, partial: output });
          const heading = binding.scenario === "visualRecovery" ? recoveryHeading : plans.thinkingCard.heading;
          const body = binding.scenario === "visualRecovery" ? recoveryThought.slice(recoveryHeading.length) : plans.thinkingCard.body;
          thought.thinking = heading;
          stream.push({ type: "thinking_delta", contentIndex: 0, delta: heading, partial: output });
          thought.thinking += body;
          stream.push({ type: "thinking_delta", contentIndex: 0, delta: body, partial: output });
          control.mark(sessionId, request, "thinking-prefix");
          if (binding.scenario === "thinkingCardAutomatic" || binding.scenario === "apiEventApproved" || binding.scenario === "visualRecovery") await markdownWait(plans.thinkingCardAutomatic.automaticMilliseconds, control, options?.signal);
          else await control.waitGate(sessionId, request, "model", options?.signal);
          checkSignal(options?.signal);
          stream.push({ type: "thinking_end", contentIndex: 0, content: thought.thinking, partial: output }); thinkingOpen = false;
        }
        if (isNativeToolScenario(binding.scenario)) {
          const kind = nativeToolPlans[binding.scenario].kind; const calls = nativeToolCalls(kind, request, sessionId);
          const pacing = nativeToolPacing(kind, calls.length > 0);
          if (pacing.beforeContent) await markdownWait(pacing.beforeContent, control, options?.signal);
          for (const part of nativeToolContent(kind, request, sessionId)) {
            const contentIndex = output.content.length;
            if (part.type === "text" && typeof part.text === "string") {
              const block = { type: "text" as const, text: part.text }; output.content.push(block);
              stream.push({ type: "text_start", contentIndex, partial: output }); stream.push({ type: "text_delta", contentIndex, delta: block.text, partial: output }); stream.push({ type: "text_end", contentIndex, content: block.text, partial: output });
              if (pacing.afterText) await markdownWait(pacing.afterText, control, options?.signal);
            } else if (part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string" && part.arguments && typeof part.arguments === "object") {
              const call: ToolCall = { type: "toolCall", id: part.id, name: part.name, arguments: {} }; output.content.push(call);
              stream.push({ type: "toolcall_start", contentIndex, partial: output }); call.arguments = part.arguments;
              stream.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(call.arguments), partial: output }); stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: output });
            } else throw new Error("Closed native model part refused");
          }
          output.stopReason = calls.length ? "toolUse" : "stop";
        } else if (isCompactionScenario(binding.scenario) && binding.scenario !== "branchSummaryRetry" && request === 1) {
          for (const index of summaryReadIndexes) {
            const toolCall: ToolCall = { type: "toolCall", id: summaryReadCallId(sessionId, index), name: "read", arguments: { path: summaryReadPath(index) } };
            output.content.push(toolCall);
            stream.push({ type: "toolcall_start", contentIndex: index, partial: output });
            stream.push({ type: "toolcall_delta", contentIndex: index, delta: JSON.stringify(toolCall.arguments), partial: output });
            stream.push({ type: "toolcall_end", contentIndex: index, toolCall, partial: output });
          }
          output.stopReason = "toolUse";
        } else if (binding.scenario === "websiteStory") {
          const block = { type: "text" as const, text: "" }; output.content.push(block); textOpen = true;
          stream.push({ type: "text_start", contentIndex: 0, partial: output }); block.text = finalText;
          stream.push({ type: "text_delta", contentIndex: 0, delta: finalText, partial: output });
          stream.push({ type: "text_end", contentIndex: 0, content: finalText, partial: output }); textOpen = false;
          if (request === 1) for (const [index, expected] of websiteCalls(sessionId).entries()) {
            const call: ToolCall = { type: "toolCall", id: expected.id, name: expected.name, arguments: {} }; output.content.push(call);
            stream.push({ type: "toolcall_start", contentIndex: index + 1, partial: output }); call.arguments = expected.arguments;
            stream.push({ type: "toolcall_delta", contentIndex: index + 1, delta: JSON.stringify(call.arguments), partial: output });
            stream.push({ type: "toolcall_end", contentIndex: index + 1, toolCall: call, partial: output });
          }
          output.stopReason = request === 1 ? "toolUse" : "stop";
        } else if (binding.scenario === "minimalScrollAutomatic" && request > 1) {
          const profile = plans.minimalScrollAutomatic;
          await markdownWait(request === 2 ? profile.prefixMilliseconds : profile.boundaryMilliseconds, control, options?.signal);
          const block = { type: "text" as const, text: "" }; output.content.push(block); textOpen = true;
          stream.push({ type: "text_start", contentIndex: 0, partial: output }); block.text = finalText;
          stream.push({ type: "text_delta", contentIndex: 0, delta: finalText, partial: output });
          stream.push({ type: "text_end", contentIndex: 0, content: finalText, partial: output }); textOpen = false;
          await markdownWait(profile.boundaryMilliseconds, control, options?.signal);
          if (request === 2) {
            const call: ToolCall = { type: "toolCall", id: nextFourToolCallId(sessionId), name: "read", arguments: {} }; output.content.push(call);
            stream.push({ type: "toolcall_start", contentIndex: 1, partial: output }); call.arguments = { path: nextFourRead("interleavingRead")!.path };
            stream.push({ type: "toolcall_delta", contentIndex: 1, delta: JSON.stringify(call.arguments), partial: output });
            stream.push({ type: "toolcall_end", contentIndex: 1, toolCall: call, partial: output }); output.stopReason = "toolUse";
          } else output.stopReason = "stop";
        } else if (isNextFourScenario(binding.scenario)) {
          // Exact interleaving/progress inputs do not match the mock's /slow|running/750ms branch.
          if (binding.scenario === "sanitizedPaced" && request === 2) await markdownWait(nextFourInteractionPause(binding.scenario, "after-read"), control, options?.signal);
          if ((binding.scenario === "compactTool" || binding.scenario === "interleavingRead" || binding.scenario === "runningTimerRead") && request === 2) await markdownWait(nextFourChunkDelay(binding.scenario, request, 0), control, options?.signal);
          const block = { type: "text" as const, text: "" }; output.content.push(block); textOpen = true;
          stream.push({ type: "text_start", contentIndex: 0, partial: output });
          const chunks = nextFourChunks(binding.scenario, request);
          for (let index = 0; index < chunks.length; index++) {
            const delta = chunks[index]!;
            checkSignal(options?.signal); control.remaining(); block.text += delta;
            stream.push({ type: "text_delta", contentIndex: 0, delta, partial: output });
            if (binding.scenario === "collapsePaced" || binding.scenario === "sanitizedPaced") await markdownWait(nextFourChunkDelay(binding.scenario, request, index), control, options?.signal);
          }
          if (binding.scenario === "sanitizedPaced" && request === 1) await markdownWait(nextFourInteractionPause(binding.scenario, "before-first-text-end"), control, options?.signal);
          stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: output }); textOpen = false;
          if (binding.scenario === "compactTool" || binding.scenario === "interleavingRead" || binding.scenario === "runningTimerRead") await markdownWait(nextFourChunkDelay(binding.scenario, request, 0), control, options?.signal);
          const read = nextFourRead(binding.scenario);
          if (read && request === 1) {
            const toolCall: ToolCall = { type: "toolCall", id: nextFourToolCallId(sessionId), name: "read", arguments: {} };
            output.content.push(toolCall); stream.push({ type: "toolcall_start", contentIndex: 1, partial: output });
            toolCall.arguments = { path: read.path };
            stream.push({ type: "toolcall_delta", contentIndex: 1, delta: JSON.stringify(toolCall.arguments), partial: output });
            stream.push({ type: "toolcall_end", contentIndex: 1, toolCall, partial: output }); output.stopReason = "toolUse";
          } else output.stopReason = "stop";
        } else if (isRevealScenario(binding.scenario)) {
          const block = { type: "text" as const, text: "" }; output.content.push(block); textOpen = true;
          stream.push({ type: "text_start", contentIndex: 0, partial: output });
          for (let index = 0; index < revealPlans[binding.scenario].chunks.length; index++) {
            checkSignal(options?.signal); control.remaining();
            const delta = revealPlans[binding.scenario].chunks[index]!; block.text += delta;
            stream.push({ type: "text_delta", contentIndex: 0, delta, partial: output });
            if (isControlledRevealScenario(binding.scenario)) {
              // ACK means model publication, never a DOM observation or fabricated SDK event.
              control.mark(sessionId, 1, index === 0 ? "prefix" : "reveal-continuation");
              await control.waitGate(sessionId, 1, index === 0 ? "model" : "finish", options?.signal);
              checkSignal(options?.signal);
            } else {
              // Original automatic profiles keep every original wait unchanged.
              await markdownWait(revealChunk(binding.scenario, index).wait, control, options?.signal);
            }
          }
          stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: output }); textOpen = false;
          output.stopReason = "stop";
        } else if (isMarkdownScenario(binding.scenario) && request > 1) {
          const block = { type: "text" as const, text: "" }; output.content.push(block); textOpen = true;
          stream.push({ type: "text_start", contentIndex: 0, partial: output });
          for (const [index, delta] of markdownResponseChunks(binding.scenario, request).entries()) {
            checkSignal(options?.signal); control.remaining(); block.text += delta;
            stream.push({ type: "text_delta", contentIndex: 0, delta, partial: output });
            const delay = markdownResponseDelay(binding.scenario, request, index);
            if (delay) await markdownWait(delay, control, options?.signal);
          }
          stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: output }); textOpen = false;
          if (request === 2) {
            const toolCall: ToolCall = { type: "toolCall", id: markdownToolCallId(sessionId), name: "read", arguments: {} };
            output.content.push(toolCall); stream.push({ type: "toolcall_start", contentIndex: 1, partial: output });
            toolCall.arguments = { path: markdownRead.path };
            stream.push({ type: "toolcall_delta", contentIndex: 1, delta: JSON.stringify(toolCall.arguments), partial: output });
            stream.push({ type: "toolcall_end", contentIndex: 1, toolCall, partial: output }); output.stopReason = "toolUse";
          } else output.stopReason = "stop";
        } else if (binding.scenario === "customMessageCard") {
          const block = { type: "text" as const, text: "" }; output.content.push(block); textOpen = true;
          stream.push({ type: "text_start", contentIndex: 0, partial: output });
          await customMessageWait("prefix", () => control.remaining(65_000), options?.signal);
          block.text = "streamed prefix"; stream.push({ type: "text_delta", contentIndex: 0, delta: "streamed prefix", partial: output });
          block.text += "streamed suffix"; stream.push({ type: "text_delta", contentIndex: 0, delta: "streamed suffix", partial: output });
          await customMessageWait("hold", () => control.remaining(65_000), options?.signal);
          stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: output }); textOpen = false;
          output.stopReason = "stop";
        } else if (binding.scenario === "markdownAdjacent") {
          if (finalText !== adjacentTextParts.join("\n\n")) throw new Error("Adjacent immutable text replacement refused");
          for (const [contentIndex, value] of adjacentTextParts.entries()) {
            const block = { type: "text" as const, text: "" }; output.content.push(block);
            stream.push({ type: "text_start", contentIndex, partial: output }); block.text = value;
            stream.push({ type: "text_delta", contentIndex, delta: value, partial: output });
            stream.push({ type: "text_end", contentIndex, content: value, partial: output });
          }
          output.stopReason = "stop";
        } else if (isFinalOnlyPresentationScenario(binding.scenario)) {
          // Supply a complete model result; the SDK still commits/emits the actual assistant entry.
          // No UI settlement wait or fabricated SDK lifecycle event is involved.
          output.content.push({ type: "text", text: finalText });
          output.stopReason = "stop";
        } else if ((binding.scenario === "tool" || binding.scenario === "toolError" || binding.scenario === "incompleteTerminate") && request === 1) {
          const toolCall: ToolCall = { type: "toolCall", id: `fixture-${sessionId}`, name: binding.scenario === "toolError" ? "fixture_fail" : "fixture_echo", arguments: {} };
          output.content.push(toolCall); stream.push({ type: "toolcall_start", contentIndex: 0, partial: output });
          toolCall.arguments = { value: "synthetic" };
          stream.push({ type: "toolcall_delta", contentIndex: 0, delta: '{"value":"synthetic"}', partial: output });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: output });
          output.stopReason = "toolUse";
        } else {
          const contentIndex = output.content.length;
          const block = { type: "text" as const, text: "" }; output.content.push(block);
          textOpen = true; stream.push({ type: "text_start", contentIndex, partial: output });
          if (["stream", "abort", "legacyAbort", "slowTask"].includes(binding.scenario) || (binding.scenario === "routingRoot" && request === 2)) {
            block.text = "Prefix — "; stream.push({ type: "text_delta", contentIndex, delta: block.text, partial: output });
            control.mark(sessionId, request, "prefix"); await control.waitGate(sessionId, request, "model", options?.signal); checkSignal(options?.signal);
            if (!finalText.startsWith(block.text)) throw new Error("Replacement does not preserve held prefix");
            const tail = finalText.slice(block.text.length); block.text += tail;
            stream.push({ type: "text_delta", contentIndex, delta: tail, partial: output });
          } else { block.text = finalText; stream.push({ type: "text_delta", contentIndex, delta: finalText, partial: output }); }
          stream.push({ type: "text_end", contentIndex, content: block.text, partial: output }); textOpen = false;
          if (binding.scenario === "streamFollow" && request === 2) {
            control.mark(sessionId, request, "prefix"); // Full text ended, but the actual SDK run is STILL live.
            await control.waitGate(sessionId, request, "finish", options?.signal); checkSignal(options?.signal);
          }
          output.stopReason = "stop";
        }
        checkSignal(options?.signal); control.mark(sessionId, request, "done");

      } catch (error) {
        const block = output.content.at(-1);
        if (textOpen && block?.type === "text") { stream.push({ type: "text_end", contentIndex: output.content.length - 1, content: block.text, partial: output }); textOpen = false; }
        const thought = output.content[0];
        if (thinkingOpen && thought?.type === "thinking") { stream.push({ type: "thinking_end", contentIndex: 0, content: thought.thinking, partial: output }); thinkingOpen = false; }
        output.stopReason = options?.signal?.aborted ? "aborted" : "error";
        // Never export arbitrary thrown data (which could contain input/hook secrets).
        output.errorMessage = output.stopReason === "aborted" ? "fixture aborted" : finiteTreeError ? providerTreeError : finiteRetryError !== undefined ? finiteRetryError : error instanceof Error && error.message === "fixture provider failure" ? error.message : "fixture request refused";
        if (lease && sessionId) {
          try {
            if (control.binding(sessionId).scenario === "customMessageCard" && options?.signal instanceof AbortSignal && options.signal.aborted) control.mark(sessionId, 1, "custom-model-aborted");
            control.mark(sessionId, lease.request, output.stopReason);
          }
          catch { output.errorMessage += "; receipt cleanup failed"; }
        }
      } finally {
        if (estimateSummaryUsage) output.usage = fixtureEstimatedUsage(context, output);
        try {
          if (attempt) control.finishAttempt(attempt, output.stopReason === "stop" || output.stopReason === "toolUse" ? "done" : output.stopReason === "aborted" ? "aborted" : lease ? "error" : "refused", lease?.request, summaryOwnerSessionId);
        } catch { output.stopReason = "error"; output.errorMessage = "fixture attempt receipt failed"; }
        if (output.stopReason === "stop" || output.stopReason === "toolUse") stream.push({ type: "done", reason: output.stopReason, message: output });
        else { output.stopReason = output.stopReason === "aborted" ? "aborted" : "error"; stream.push({ type: "error", reason: output.stopReason, error: output }); }
        lease?.release(); stream.end();
      }
    };
    void run(); return stream;
  };
}

/** Fixture-only first-refusal observation, never an SDK input/event/model admission. Writer failures stay fail-closed. */
export function observeNativeInputRefusal(control: ScriptedControl, sessionId: string, marker: NativeInputRefusalMarker): void {
  try {
    if (!nativeInputRefusalMarkers.includes(marker)) return;
    // Failure-only lookup must not adopt an unknown SID through binding's admission check.
    const known = control.read(`${sessionKey(sessionId)}.binding.json`);
    if (!known || typeof known !== "object" || Array.isArray(known) || !("scenario" in known) || !isNativeToolScenario(known.scenario) || !isNativeToolScenario(control.binding(sessionId).scenario)) return;
    if (nativeInputRefusalMarkers.some(code => control.has(sessionId, 1, code))) return;
    control.mark(sessionId, 1, marker);
  } catch { /* Diagnostic failure must not turn the original handled refusal into admission. */ }
}
export function fixtureInputGuard(
  pi: Pick<ExtensionAPI, "getActiveTools" | "getSessionName"> & Partial<Pick<ExtensionAPI, "setActiveTools" | "getAllTools" | "getCommands" | "setSessionName">>,
  control: ScriptedControl,
  event: InputEvent,
  ctx: Pick<ExtensionContext, "model" | "isIdle"> & Partial<Pick<ExtensionContext, "compact">> & { cwd?: string; sessionManager: Pick<ExtensionContext["sessionManager"], "getSessionId"> },
): InputEventResult {
  let nativeFailure: { id: string; step: NativeInputRefusalMarker } | undefined;
  try {
    const id = ctx.sessionManager.getSessionId();
    try { assertFixtureModel(ctx.model); } catch {
      observeNativeInputRefusal(control, id, "native-input-refused-model"); return { action: "handled" };
    }
    const binding = control.binding(id);
    if (event.images?.length) {
      if (isNativeToolScenario(binding.scenario)) observeNativeInputRefusal(control, id, "native-input-refused-images");
      return { action: "handled" };
    }
    if (isNativeToolScenario(binding.scenario)) {
      nativeFailure = { id, step: "native-input-refused-registry" };
      const refuse = (code: NativeInputRefusalMarker): InputEventResult => { observeNativeInputRefusal(control, id, code); return { action: "handled" }; };
      const kind = nativeToolPlans[binding.scenario].kind; const registry = nativeToolNewRegistry(control);
      nativeFailure.step = "native-input-refused-cwd";
      if (ctx.cwd !== join(dirname(control.root), "workspace")) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-source";
      if (event.source !== "interactive") return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-streaming";
      if (event.streamingBehavior !== undefined) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-busy";
      if (control.busy(id)) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-idle";
      if (!ctx.isIdle()) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-owner";
      if (nativeToolNeedsNew(kind) ? registry?.created?.sessionId !== id : binding.role !== "current") return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-sequence";
      const sequence = control.has(id, 1, "input") ? 2 : 1;
      nativeFailure.step = "native-input-refused-text";
      if (event.text !== nativeToolInput(kind, sequence)) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-sequence";
      if (sequence === 2 && (kind !== "visualTool" || control.has(id, 2, "input") || !control.has(id, 2, "native-sdk-ended"))) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-tools";
      if (!pi.getAllTools || !pi.setActiveTools) return refuse(nativeFailure.step);
      nativeFailure.step = "native-input-refused-name";
      if (pi.getSessionName() !== binding.name) {
        if ((kind !== "hero" && kind !== "diffReview") || !pi.setSessionName || ![undefined, "", "New session"].includes(pi.getSessionName())) return refuse(nativeFailure.step);
        pi.setSessionName(nativeToolNewName(kind));
      }
      nativeFailure.step = "native-input-refused-startup"; control.requireStartupCommands(id);
      nativeFailure.step = "native-input-refused-commands"; assertEmptyPublicCommands(pi.getCommands?.());
      nativeFailure.step = "native-input-refused-tools"; pi.setActiveTools([...nativeToolNames(kind)]);
      nativeFailure.step = "native-input-refused-loadout"; assertNativeToolLoadout(kind, pi.getActiveTools(), pi.getAllTools());
      nativeFailure.step = "native-input-refused-file"; inspectNativeToolFile(ctx.cwd, control.identity.uid, kind, "before");
      nativeFailure.step = "native-input-refused-exception"; control.mark(id, sequence, "input"); return { action: "continue" };
    }
    if (isCompactionScenario(binding.scenario)) {
      const scenario = binding.scenario;
      if (binding.role !== "current" || pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace") || event.source !== "interactive" || event.streamingBehavior !== undefined || !ctx.isIdle() || control.busy(id)) return { action: "handled" };
      assertEmptyPublicCommands(pi.getCommands?.()); control.requireStartupCommands(id);
      if (scenario !== "branchSummaryRetry") assertSummarySeedOwner(control, id, ctx.cwd);
      if ((scenario === "compactionSummary" || scenario === "compactionAnimation") && event.text === compactionPlans[scenario].input) {
        const proof = control.summaryProof(id);
        if (!proof || !ctx.compact || control.has(id, 1, "summary-controller-input")) return { action: "handled" };
        control.mark(id, 1, "summary-controller-input");
        ctx.compact({ onComplete: result => {
          if (result.tokensBefore !== proof.tokensBefore || result.firstKeptEntryId !== proof.targetId) throw new Error("Native compaction result disagrees with public source proof");
          control.mark(id, 1, "summary-controller-complete");
        }, onError: () => { control.mark(id, 1, "summary-controller-error"); } });
        return { action: "handled" }; // Honest native controller interception: NO stored user/assistant for this input.
      }
      const request = !control.has(id, 1, "input") ? 1 : scenario === "branchSummaryRetry" ? 2 : 3;
      if (request > 1 && (scenario !== "branchSummaryRetry" && scenario !== "compactionVisual" || !control.has(id, request - 1, "done"))
        || control.has(id, request, "input") || event.text !== summaryInput(scenario, request)) return { action: "handled" };
      if (scenario !== "branchSummaryRetry") {
        if (!pi.getAllTools || !pi.setActiveTools) throw new Error("Public builtin read activation missing");
        inspectSummaryFiles(ctx.cwd, control.identity.uid); assertBuiltinReadTools(["read"], pi.getAllTools()); pi.setActiveTools(["read"]); assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools());
      } else assertFixtureTools(pi.getActiveTools());
      control.mark(id, request, "input"); return { action: "continue" };
    }
    if (isControlledRevealScenario(binding.scenario)) {
      if (binding.role !== "current" || pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace")
        || event.source !== "interactive" || event.streamingBehavior !== undefined || event.text !== revealPlans[binding.scenario].input
        || !ctx.isIdle() || control.busy(id) || control.has(id, 1, "input")) return { action: "handled" };
      assertFixtureTools(pi.getActiveTools()); assertEmptyPublicCommands(pi.getCommands?.()); control.requireStartupCommands(id);
      control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (binding.scenario === "websiteStory") {
      if (binding.role !== "current" || websiteStoryStartups(control)[0]?.sessionId !== id || pi.getSessionName() !== websiteNames.current
        || ctx.cwd !== join(dirname(control.root), "workspace") || event.source !== "interactive" || event.streamingBehavior !== undefined
        || event.text !== websiteStoryPlan.input || !ctx.isIdle() || control.busy(id) || control.has(id, 1, "input")) return { action: "handled" };
      assertWebsiteTools(pi.getActiveTools(), pi.getAllTools?.() ?? []); assertEmptyPublicCommands(pi.getCommands?.()); control.requireStartupCommands(id);
      inspectWebsiteFiles(ctx.cwd, control.identity.uid, false); control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (binding.scenario === "recommendedAddons") {
      const turn = recommendedAddonTurn(control.recommendedAddonIndex(id));
      if (!turn || pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace") || event.source !== "interactive"
        || event.streamingBehavior !== undefined || event.text !== turn.input || !ctx.isIdle() || control.busy(id) || control.has(id, 1, "input")) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools());
      inspectImageArtifacts(ctx.cwd, control.identity.uid, undefined, "visual"); control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (isSessionDefaultsScenario(binding.scenario)) {
      const registry = control.sessionDefaultsRegistry(); if (!registry || registry.plan.scenario !== binding.scenario || ctx.cwd !== registry.plan.cwd) return { action: "handled" };
      const member = sessionDefaultsMember(registry, id);
      if (event.source !== "interactive" || event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input")) return { action: "handled" };
      if (event.text !== sessionDefaultsInput(binding.scenario, member.index) || !pi.setSessionName) return { action: "handled" };
      assertSessionDefaultsName(pi.getSessionName(), binding.scenario, member.index, false);
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools());
      pi.setSessionName(binding.name); // Approved sole blank->prompted transition, before before_agent_start.
      assertSessionDefaultsName(pi.getSessionName(), binding.scenario, member.index, true);
      control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (pi.getSessionName() !== binding.name) return { action: "handled" };
    if (binding.scenario === "thinkingCardAutomatic" || binding.scenario === "apiEventApproved" || binding.scenario === "customMessageCard" || binding.scenario === "retryErrors" || binding.scenario === "githubReference") {
      if (ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      if (binding.scenario === "customMessageCard") {
        assertCustomMessageInput(event.text, event.source, event.streamingBehavior, ctx.isIdle(), control.busy(id), control.has(id, 1, "input"));
      } else if (event.source !== "interactive" || event.streamingBehavior !== undefined || event.text !== plans[binding.scenario].input
        || control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input")) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools());
      control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (binding.scenario === "visualRecovery") {
      if (binding.role !== "current" || control.visualRegistry()?.created?.sessionId !== id || ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      const sequence = !control.has(id, 1, "input") ? 1 : !control.has(id, 2, "input") ? 2 : !control.has(id, 3, "input") ? 3 : 4;
      assertRecoveryInput(event.text, event.source, event.streamingBehavior, ctx.isIdle(), control.busy(id), sequence);
      if (sequence > 1 && (!control.has(id, sequence - 1, "done") || control.has(id, sequence - 1, "error") || control.has(id, sequence - 1, "aborted"))) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools());
      inspectImageArtifacts(ctx.cwd, control.identity.uid, undefined, "visual"); control.mark(id, sequence, "input"); return { action: "continue" };
    }
    if (isGalleryScenario(binding.scenario)) {
      if (binding.role !== "current" || binding.name !== "Current mock session" || ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools());
      inspectImageArtifacts(ctx.cwd, control.identity.uid);
      control.admitGalleryInput(id, event.text, event.source, event.streamingBehavior, ctx.isIdle()); return { action: "continue" };
    }
    if (isVisualScenario(binding.scenario)) {
      if (binding.role !== "current" || control.visualRegistry()?.created?.sessionId !== id || ctx.cwd !== join(dirname(control.root), "workspace") || event.source !== "interactive") return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools()); inspectImageArtifacts(ctx.cwd, control.identity.uid, undefined, "visual");
      if (binding.scenario === "visualQueue" && event.streamingBehavior !== undefined) {
        if (ctx.isIdle()) return { action: "handled" };
        control.admitVisualQueueInput(id, event.text, event.streamingBehavior);
      } else {
        if (event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input") || event.text !== visualInputs[binding.scenario]) return { action: "handled" };
        control.mark(id, 1, "input");
      }
      return { action: "continue" };
    }
    if (isArtifactScenario(binding.scenario)) {
      assertArtifactInput(binding.scenario, event.text, event.source, event.streamingBehavior);
      if (binding.role !== "current" || binding.name !== "Current mock session" || control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input") || ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.()); assertFixtureTools(pi.getActiveTools());
      inspectImageArtifacts(ctx.cwd, control.identity.uid);
      control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (isNextFourScenario(binding.scenario)) {
      if (event.source !== "interactive" || event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input")) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.());
      assertNextFourInput(binding.scenario, event.text); assertFixtureTools(pi.getActiveTools());
      if (nextFourRead(binding.scenario)) {
        if (!pi.getAllTools || !pi.setActiveTools) return { action: "handled" };
        assertBuiltinReadTools(["read"], pi.getAllTools());
        pi.setActiveTools(["read"]); assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools());
      }
      control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (isMarkdownScenario(binding.scenario) || binding.scenario === "minimalScrollAutomatic") {
      if (binding.scenario === "minimalScrollAutomatic") {
        if (event.source !== "interactive" || ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
        control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.());
      }
      if (event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle() || control.has(id, 2, "input")) return { action: "handled" };
      assertFixtureTools(pi.getActiveTools());
      const request = control.has(id, 1, "input") ? 2 : 1;
      if (event.text !== inputForRequest(binding.scenario, request)) return { action: "handled" };
      if (request === 2) {
        if (!control.has(id, 1, "done") || control.has(id, 1, "error") || control.has(id, 1, "aborted") || !pi.getAllTools || !pi.setActiveTools) return { action: "handled" };
        assertBuiltinReadTools(["read"], pi.getAllTools()); // Validate registered builtin BEFORE changing the loadout.
        pi.setActiveTools(["read"]); assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools());
      }
      control.mark(id, request, "input"); return { action: "continue" };
    }
    assertFixtureTools(pi.getActiveTools());
    if (binding.scenario === "incompleteTerminate") {
      if (binding.role !== "current" || ctx.cwd !== join(dirname(control.root), "workspace") || pi.getSessionName() !== binding.name
        || event.source !== "interactive" || event.streamingBehavior !== undefined || event.text !== terminatePlan.input
        || control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input")) return { action: "handled" };
      control.requireStartupCommands(id); assertEmptyPublicCommands(pi.getCommands?.());
      control.mark(id, 1, "input"); return { action: "continue" };
    }
    if (isQuoteScenario(binding.scenario)) {
      if (event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle()) return { action: "handled" };
      control.admitQuotedInput(id, event.text); return { action: "continue" };
    }
    if (isAttachmentScenario(binding.scenario)) {
      if (ctx.cwd !== join(dirname(control.root), "workspace")) return { action: "handled" };
      control.admitAttachmentInput(id, event.text, event.streamingBehavior, ctx.isIdle()); return { action: "continue" };
    }
    if (isRevealScenario(binding.scenario) && (event.streamingBehavior !== undefined || control.has(id, 1, "input"))) return { action: "handled" };
    if (isMessageActionsScenario(binding.scenario)) {
      if (event.streamingBehavior !== undefined || control.busy(id) || !ctx.isIdle() || control.has(id, 2, "input")) return { action: "handled" };
      const request = control.has(id, 1, "input") ? 2 : 1;
      if (event.text !== inputForRequest(binding.scenario, request) || (request === 2 && (!control.has(id, 1, "done")
        || control.has(id, 1, "error") || control.has(id, 1, "aborted")))) return { action: "handled" };
      control.mark(id, request, "input"); return { action: "continue" };
    }
    if (binding.scenario === "providerErrorTree" && (event.streamingBehavior !== undefined || control.has(id, 1, "input"))) return { action: "handled" };
    if (isQueueScenario(binding.scenario)) {
      if (event.streamingBehavior !== undefined) {
        if (ctx.isIdle()) return { action: "handled" };
        control.admitQueueInput(id, event.text, event.streamingBehavior);
      } else {
        if (control.busy(id) || !ctx.isIdle() || control.has(id, 1, "input") || event.text !== plans[binding.scenario].input) return { action: "handled" };
        control.mark(id, 1, "input");
      }
      return { action: "continue" };
    }
    if (control.busy(id) || !ctx.isIdle()) return { action: "handled" };
    const seeded = seededPlan(binding.scenario);
    const request = (binding.scenario === "twoTurn" || seeded !== undefined) && control.has(id, 1, "input") ? 2 : 1;
    if (seeded && request === 2
      && (!control.has(id, 1, "done") || control.has(id, 1, "error") || control.has(id, 1, "aborted"))) return { action: "handled" };
    const expected = inputForRequest(binding.scenario, request);
    if (event.text !== expected) return { action: "handled" };
    control.mark(id, request, "input"); return { action: "continue" };
  } catch {
    if (nativeFailure) observeNativeInputRefusal(control, nativeFailure.id, nativeFailure.step);
    // SDK input-handler exceptions are reported then CONTINUE. Always return handled on refusal.
    return { action: "handled" };
  }
}

export type ScriptedRegistrationAPI = Pick<ExtensionAPI, "registerTool" | "on" | "setActiveTools" | "getActiveTools" | "getSessionName"> & Partial<Pick<ExtensionAPI, "getAllTools" | "getCommands" | "setSessionName" | "setThinkingLevel" | "getThinkingLevel">> & {
  registerProvider(name: string, config: ProviderConfig): void;
};
export function registerScriptedProvider(pi: ScriptedRegistrationAPI, control: ScriptedControl): void {
  const streamSimple = makeScriptedStream(control);
  const registerModelProfile = (kind?: NativeToolKind) => pi.registerProvider(PROVIDER, { ...scriptedProviderMetadataConfig(kind), streamSimple });
  registerModelProfile();
  const parameters = Type.Object({ value: Type.Literal("synthetic") }, { additionalProperties: false });
  pi.registerTool(defineTool({ name: "fixture_echo", label: "Fixture echo", description: "Pure synthetic echo", parameters,
    async execute(toolCallId, args, signal, onUpdate, ctx) {
      checkSignal(signal); const id = ctx.sessionManager.getSessionId(); const binding = control.binding(id);
      if (binding.scenario === "incompleteTerminate") {
        if (binding.role !== "current" || ctx.cwd !== join(dirname(control.root), "workspace") || pi.getSessionName() !== binding.name
          || toolCallId !== `fixture-${id}` || args.value !== "synthetic" || !control.has(id, 1, "input")
          || !control.has(id, 1, "done") || !control.has(id, 1, "sdk-tool-start") || control.has(id, 1, "tool-final")) throw new Error("Terminate actual tool execution refused");
        assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools()); control.requireStartupCommands(id);
        control.mark(id, 1, "tool-final");
        return terminateEchoResult(); // Real execute return; SDK owns ToolResult and clean turn end.
      }
      if (binding.scenario !== "tool" || toolCallId !== `fixture-${id}` || args.value !== "synthetic" || !control.has(id, 1, "done")) throw new Error("fixture tool refused");
      onUpdate?.({ content: [{ type: "text", text: "Echo pending" }], details: undefined }); control.mark(id, 1, "tool-partial");
      try { await control.waitGate(id, 1, "tool", signal); checkSignal(signal); control.mark(id, 1, "tool-final"); }
      catch (primary) {
        try { control.mark(id, 1, signal?.aborted ? "aborted" : "error"); }
        catch (cleanup) { throw new AggregateError([primary, cleanup], "Fixture tool/receipt failure"); }
        throw primary;
      }
      return { content: [{ type: "text", text: "Echo: synthetic" }], details: undefined };
    } }));
  pi.registerTool(defineTool({ name: "fixture_fail", label: "Fixture failure", description: "Pure synthetic failure", parameters,
    async execute(toolCallId, args, signal, _onUpdate, ctx) {
      checkSignal(signal); const id = ctx.sessionManager.getSessionId();
      if (control.binding(id).scenario !== "toolError" || toolCallId !== `fixture-${id}` || args.value !== "synthetic") throw new Error("fixture tool refused");
      throw new Error("fixture tool failure");
    } }));
  // No prior before_agent_start handler exists here: these two public hooks
  // explicitly increase provider contributions from6 to8 (closed guards updated).
  pi.on("before_agent_start", async (event, ctx) => {
    const id = ctx.sessionManager.getSessionId(); const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      const kind = nativeToolPlans[binding.scenario].kind;
      const presentation = scriptedProviderPresentation(kind);
      if (presentation.thinkingLevel === "medium") {
        // The existing native input guard has already admitted the actual New owner/CWD/input.
        if (ctx.cwd !== join(dirname(control.root), "workspace") || ctx.cwd !== ctx.sessionManager.getCwd()
          || pi.getSessionName() !== binding.name || !control.has(id, 1, "input")) throw new Error("Visual metadata actual input owner refused");
        if (!pi.setThinkingLevel || !pi.getThinkingLevel) throw new Error("Public visual thinking configuration unavailable");
        // App creation defaults have finished. Public before_agent_start explicitly supports model selection.
        registerModelProfile(kind);
        const registered = ctx.modelRegistry.find(PROVIDER, MODEL);
        if (registered?.name !== presentation.modelName || registered.reasoning !== presentation.reasoning) throw new Error("Public visual model registration refused");
        pi.setThinkingLevel(presentation.thinkingLevel);
        if (pi.getThinkingLevel() !== presentation.thinkingLevel) throw new Error("Actual SDK visual thinking level refused");
      }
      return;
    }
    if (binding.scenario !== "customMessageCard") return;
    assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools()); assertEmptyPublicCommands(pi.getCommands?.());
    if (pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace")) throw new Error("Custom public hook ownership refused");
    assertCustomMessageHook(event.prompt, event.images, control.has(id, 1, "input"), control.has(id, 1, "custom-hook-entered"));
    control.mark(id, 1, "custom-hook-entered");
    await customMessageWait("hook", () => control.remaining(65_000), ctx.signal);
    control.mark(id, 1, "custom-hook-returned");
    return { message: customMessagePayload() }; // SDK owns emission/persistence.
  });
  pi.on("agent_end", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId(); const binding = control.binding(id);
    if (binding.scenario === "incompleteTerminate") {
      const attempts = control.attempts().filter(item => item.sessionId === id); const request = attempts.length;
      if (binding.role !== "current" || (request !== 1 && request !== 2) || attempts.some(item => item.outcome !== "done")
        || !control.has(id, 1, "sdk-tool-end") || control.has(id, 2, "input") || ctx.signal?.aborted
        || pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace")) throw new Error("Terminate actual SDK end refused");
      assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools()); control.requireStartupCommands(id);
      const entries = ctx.sessionManager.getEntries();
      assertTerminateEntries(entries, id, request === 1 ? "tail" : "complete", { provider: PROVIDER, model: MODEL, api: API, name: binding.name });
      if (ctx.sessionManager.getLeafId() !== entries.at(-1)?.id) throw new Error("Terminate actual SDK leaf refused");
      control.mark(id, request, "native-sdk-ended"); return;
    }
    if (isNativeToolScenario(binding.scenario)) {
      assertFixtureModel(ctx.model); control.requireStartupCommands(id);
      const attempts = control.attempts().filter(row => row.sessionId === id); const request = attempts.at(-1)?.admitted;
      if (!request || ctx.cwd !== join(dirname(control.root), "workspace")) throw new Error("Native SDK end ownership refused");
      if (ctx.signal instanceof AbortSignal && ctx.signal.aborted) {
        if (nativeToolPlans[binding.scenario].kind !== "activity") throw new Error("Unexpected native cancellation");
        control.mark(id, 1, "native-sdk-aborted");
      } else {
        const last = event.messages.filter(row => row.role === "assistant").at(-1);
        if (!last || last.stopReason !== "stop") throw new Error("Native SDK successful end has no completed final assistant");
        control.mark(id, request, "native-sdk-ended");
      }
      return;
    }
    if (isCompactionScenario(binding.scenario)) {
      assertFixtureModel(ctx.model); assertEmptyPublicCommands(pi.getCommands?.()); control.requireStartupCommands(id);
      if (binding.role !== "current" || ctx.cwd !== join(dirname(control.root), "workspace") || pi.getSessionName() !== binding.name) throw new Error("Summary actual SDK end owner refused");
      const prepared = compactionPlans[binding.scenario].preparation;
      if (control.has(id, prepared, "done")) {
        if (binding.scenario !== "branchSummaryRetry") assertSummarySeedOwner(control, id, ctx.cwd);
        control.summaryProof(id, captureSummaryProof(ctx, binding.scenario, control.nonce));
      }
      return; // Read-only public SDK capture in the existing hook; not a synthetic compaction callback.
    }
    if (isControlledRevealScenario(binding.scenario)) {
      assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools()); assertEmptyPublicCommands(pi.getCommands?.()); control.requireStartupCommands(id);
      if (binding.role !== "current" || pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace")
        || !control.has(id, 1, "input") || !control.has(id, 1, "context") || !control.has(id, 1, "reveal-continuation") || !control.has(id, 1, "done")) throw new Error("Controlled reveal actual SDK end phase refused");
      assertControlledRevealMessages(event.messages, binding.scenario, { provider: PROVIDER, model: MODEL, api: API });
      control.mark(id, 1, "reveal-sdk-ended"); return; // Read-only actual SDK lifecycle receipt; no new hook.
    }
    if (binding.scenario === "visualRecovery") {
      const attempts = control.attempts();
      if (attempts.length < 6) return; // Passive natural SDK callbacks only; never wait for or force one.
      if (attempts.length !== 6 || attempts[5]?.outcome !== "error") throw new Error("Recovery final SDK receipt phase");
      let stage: "eligible" | "capture" | "publish" = "eligible";
      try {
        assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools()); assertEmptyPublicCommands(pi.getCommands?.()); control.requireStartupCommands(id);
        if (binding.role !== "current" || control.visualRegistry()?.created?.sessionId !== id
          || ctx.cwd !== join(dirname(control.root), "workspace") || pi.getSessionName() !== binding.name) throw new Error("Recovery final SDK source owner");
        stage = "capture";
        const snapshot = captureVisualRecovery(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId(), { provider: PROVIDER, model: MODEL, api: API });
        stage = "publish";
        control.recordRetrySnapshot({ version: 1, family: "visualRecovery", nonce: control.nonce, sessionId: id, request: 6, source: "agent_end:getEntries", ...snapshot });
      } catch (error) {
        try { console.error(visualRecoveryHookDiagnostic(error, stage)); } catch { /* Do not replace the original first failure with logging failure. */ }
        throw error; // Existing SDK/production error forwarding is unchanged.
      }
      return;
    }
    if (binding.scenario === "retryErrors") {
      assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools()); control.requireStartupCommands(id);
      if (pi.getSessionName() !== binding.name || ctx.cwd !== join(dirname(control.root), "workspace") || !control.has(id, 1, "input")) throw new Error("Retry SDK read receipt ownership refused");
      const attempts = control.attempts(); const request = attempts.length;
      if (request < 1 || request > 5 || attempts.some((item, index) => item.sessionId !== id || item.admitted !== index + 1 || item.outcome !== (index < 4 ? "error" : "done"))) throw new Error("Retry SDK completion/transport disagreement");
      const assistants = event.messages.filter(item => item.role === "assistant");
      if (assistants.length !== 1) throw new Error("Retry actual agent-end assistant count refused");
      assertRetryAssistant(assistants[0], request, { provider: PROVIDER, model: MODEL, api: API });
      if (request === 4 || request === 5) {
        const snapshot = captureRetrySnapshot(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId(), request, { provider: PROVIDER, model: MODEL, api: API });
        control.recordRetrySnapshot({ version: 1, nonce: control.nonce, sessionId: id, request, source: "agent_end:getEntries", ...snapshot });
      }
      return; // Read-only public SDK evidence, never lifecycle emission/history mutation.
    }
    if (binding.scenario !== "customMessageCard") return;
    assertFixtureModel(ctx.model); assertFixtureTools(pi.getActiveTools());
    const assistants = event.messages.filter(item => item.role === "assistant");
    if (!control.has(id, 1, "custom-hook-returned") || !control.has(id, 1, "input") || assistants.length !== 1
      || !(ctx.signal instanceof AbortSignal) || !ctx.signal.aborted) throw new Error("Actual SDK custom cancellation not observed");
    assertCustomAbortedAssistant(assistants[0], { provider: PROVIDER, model: MODEL, api: API }, control.attempts().some(attempt => attempt.sessionId === id));
    control.mark(id, 1, "custom-sdk-aborted");
  });
  pi.on("tool_call", async (event, ctx) => {
    const id = ctx.sessionManager.getSessionId(); const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      const kind = nativeToolPlans[binding.scenario].kind;
      if (!pi.getAllTools || ctx.cwd !== join(dirname(control.root), "workspace") || pi.getSessionName() !== binding.name) throw new Error("Native tool ownership/registry refused");
      assertFixtureModel(ctx.model); assertNativeToolLoadout(kind, pi.getActiveTools(), pi.getAllTools()); control.requireStartupCommands(id);
      const call = assertNativeToolCall(kind, id, event.toolName, event.toolCallId, event.input);
      if (!control.has(id, call.modelRequest, "done") || !control.has(id, call.ordinal, "sdk-tool-start") || control.has(id, call.ordinal, "read-admitted")) throw new Error("Native SDK tool phase refused");
      const before = inspectNativeToolFile(ctx.cwd, control.identity.uid, kind, "before");
      control.mark(id, call.ordinal, "read-admitted"); const delay = nativeToolDelay(kind, call); if (delay > 0) await markdownWait(delay, control);
      inspectNativeToolFile(ctx.cwd, control.identity.uid, kind, "before", before); control.mark(id, call.ordinal, "read-boundary"); return;
    }
    if (isCompactionScenario(binding.scenario)) {
      const index = assertSummaryReadCall(id, event.toolCallId, event.toolName, event.input);
      if (binding.scenario === "branchSummaryRetry" || binding.role !== "current" || ctx.cwd !== join(dirname(control.root), "workspace") || pi.getSessionName() !== binding.name
        || !control.has(id, 1, "input") || !control.has(id, 1, "done") || !control.has(id, 1, summaryReadMarker(index, "start"))) throw new Error("Summary actual read phase refused");
      assertSummarySeedOwner(control, id, ctx.cwd);
      assertFixtureModel(ctx.model); assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools?.() ?? []); inspectSummaryFiles(ctx.cwd, control.identity.uid);
      control.mark(id, 1, summaryReadMarker(index, "admitted")); return;
    }
    if (binding.scenario === "websiteStory") {
      assertFixtureModel(ctx.model); assertWebsiteTools(pi.getActiveTools(), pi.getAllTools?.() ?? []);
      const ordinal = assertWebsiteCall(id, event.toolName, event.toolCallId, event.input);
      if (binding.role !== "current" || websiteStoryStartups(control)[0]?.sessionId !== id || pi.getSessionName() !== websiteNames.current
        || ctx.cwd !== join(dirname(control.root), "workspace") || !control.has(id, 1, "input") || !control.has(id, 1, "done") || !control.has(id, 1, websiteToolMarker(ordinal, "start"))) throw new Error("Website native tool admission phase refused");
      inspectWebsiteFiles(ctx.cwd, control.identity.uid, false);
      control.mark(id, 1, websiteToolMarker(ordinal, "admitted")); return; // Untouched SDK implementation executes; no result replacement.
    }
    const minimal = binding.scenario === "minimalScrollAutomatic";
    const nextRead = minimal ? nextFourRead("interleavingRead") : isNextFourScenario(binding.scenario) ? nextFourRead(binding.scenario) : undefined;
    if (!isMarkdownScenario(binding.scenario) && !nextRead) return;
    assertFixtureModel(ctx.model); assertBuiltinReadTools(pi.getActiveTools(), pi.getAllTools?.() ?? []);
    const read = nextRead ?? markdownRead; const request = minimal ? 2 : nextRead ? 1 : 2;
    if (minimal) assertNextFourReadCall("interleavingRead", id, event.toolName, event.toolCallId, event.input);
    else if (isNextFourScenario(binding.scenario)) assertNextFourReadCall(binding.scenario, id, event.toolName, event.toolCallId, event.input);
    else assertMarkdownReadCall(binding.scenario, id, event.toolName, event.toolCallId, event.input);
    const workspace = join(dirname(control.root), "workspace");
    const compactIdentity = binding.scenario === "compactTool" ? inspectCompactToolFile(workspace, control.identity.uid) : undefined;
    const directory = lstatSync(join(workspace, "src")); const file = lstatSync(join(workspace, read.path));
    if (ctx.cwd !== workspace || realpathSync(workspace) !== workspace || realpathSync(join(workspace, "src")) !== join(workspace, "src")
      || !directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== control.identity.uid || (directory.mode & 0o777) !== 0o700
      || !file.isFile() || file.isSymbolicLink() || file.uid !== control.identity.uid || file.dev !== directory.dev || file.nlink !== 1
      || (file.mode & 0o777) !== 0o600 || file.size !== Buffer.byteLength(read.contents)) throw new Error("Owned native read file/cwd refused");
    if (pi.getSessionName() !== binding.name) throw new Error("Native read name refused");
    const phase = { input: control.has(id, request, "input"), done: control.has(id, request, "done"),
      claimed: control.has(id, request, "read-admitted"), error: control.has(id, request, "error"), aborted: control.has(id, request, "aborted") };
    if (isNextFourScenario(binding.scenario)) assertNextFourReadPhase(phase); else assertMarkdownReadPhase(phase);
    control.mark(id, request, "read-admitted"); // One immutable claim BEFORE await; NOT a tool result.
    // Public tool_call exposes no AbortSignal. This fixed boundary is bounded, NOT claimed preemptible.
    let delay: number;
    if (minimal) {
      if (!control.has(id, 2, "sdk-tool-start")) throw new Error("Minimal running-read boundary requires actual SDK start");
      delay = plans.minimalScrollAutomatic.readMilliseconds;
    } else if (isNextFourScenario(binding.scenario)) {
      if (binding.scenario === "runningTimerRead" && !control.has(id, 1, "sdk-tool-start")) throw new Error("Running timer boundary requires the actual SDK tool start");
      delay = nextFourReadDelay(binding.scenario);
    }
    else if (isMarkdownScenario(binding.scenario)) delay = markdownBoundaryDelay(binding.scenario, request);
    else throw new Error("Unknown finite builtin read boundary");
    await markdownWait(delay, control);
    if (binding.scenario === "compactTool") inspectCompactToolFile(workspace, control.identity.uid, compactIdentity);
    control.mark(id, request, "read-boundary"); // SDK proceeds to its untouched builtin implementation.
  });
  pi.on("tool_execution_start", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      assertFixtureModel(ctx.model); control.requireStartupCommands(id);
      if (!pi.getAllTools) throw new Error("Native public tool registry unavailable");
      const kind = nativeToolPlans[binding.scenario].kind; assertNativeToolLoadout(kind, pi.getActiveTools(), pi.getAllTools());
      const call = assertNativeToolCall(kind, id, event.toolName, event.toolCallId, event.args);
      control.mark(id, call.ordinal, "sdk-tool-start"); return;
    }
    if (isCompactionScenario(binding.scenario)) {
      const index = assertSummaryReadCall(id, event.toolCallId, event.toolName, event.args);
      if (binding.scenario === "branchSummaryRetry" || binding.role !== "current" || !control.has(id, 1, "done")) throw new Error("Summary actual read start refused");
      control.mark(id, 1, summaryReadMarker(index, "start"));
    } else if (binding.scenario === "websiteStory") {
      const ordinal = assertWebsiteCall(id, event.toolName, event.toolCallId, event.args);
      if (binding.role !== "current" || !control.has(id, 1, "input") || !control.has(id, 1, "done")) throw new Error("Website actual SDK tool start refused");
      control.mark(id, 1, websiteToolMarker(ordinal, "start"));
    } else if (binding.scenario === "minimalScrollAutomatic") {
      assertNextFourReadCall("interleavingRead", id, event.toolName, event.toolCallId, event.args); control.mark(id, 2, "sdk-tool-start");
    } else if (isNextFourScenario(binding.scenario) && nextFourRead(binding.scenario)) {
      assertNextFourReadCall(binding.scenario, id, event.toolName, event.toolCallId, event.args);
      control.mark(id, 1, "sdk-tool-start");
    } else if (isMarkdownScenario(binding.scenario)) {
      assertMarkdownReadCall(binding.scenario, id, event.toolName, event.toolCallId, event.args);
      control.mark(id, 2, "sdk-tool-start");
    } else if (event.toolCallId === `fixture-${id}` && TOOLS.some(name => name === event.toolName)) control.mark(id, 1, "sdk-tool-start");
  });
  pi.on("tool_execution_update", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    if (event.toolCallId === `fixture-${id}` && event.toolName === "fixture_echo" && text(event.partialResult.content) === "Echo pending") control.mark(id, 1, "sdk-tool-update");
  });
  pi.on("tool_execution_end", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId(); const binding = control.binding(id);
    if (isNativeToolScenario(binding.scenario)) {
      const kind = nativeToolPlans[binding.scenario].kind;
      const call = Array.from({ length: nativeToolPlans[binding.scenario].requests }, (_, index) => nativeToolCalls(kind, index + 1, id)).flat().find(call => call.id === event.toolCallId && call.name === event.toolName);
      if (!call || ctx.cwd !== join(dirname(control.root), "workspace") || !control.has(id, call.ordinal, "read-admitted") || !control.has(id, call.ordinal, "read-boundary")) throw new Error("Native actual tool-end phase refused");
      if (event.isError) {
        if (kind !== "activity" || !(ctx.signal instanceof AbortSignal) || !ctx.signal.aborted) throw new Error("Native tool failed without admitted native cancellation");
        control.recordNativeToolEnd(id, call, event.result); control.mark(id, call.ordinal, "aborted"); control.mark(id, call.ordinal, "sdk-tool-end"); return;
      }
      assertNativeToolResult(kind, call, event.result);
      // API read and edit remain concurrent. A read-end event does not establish a stable
      // intermediate file image. Preserve that actual result; edit-end and final drain
      // still require the exact edited postimage and all native FD/ownership guards.
      if (!(kind === "apiShowcase" && call.name === "read")) inspectNativeToolFile(ctx.cwd, control.identity.uid, kind, call.name === "edit" ? "after" : "before");
      control.recordNativeToolEnd(id, call, event.result); control.mark(id, call.ordinal, "sdk-tool-end"); return;
    }
    if (isCompactionScenario(binding.scenario)) {
      const index = summaryReadIndex(id, event.toolCallId);
      if (binding.scenario === "branchSummaryRetry" || binding.role !== "current" || event.toolName !== "read" || !control.has(id, 1, summaryReadMarker(index, "admitted"))) throw new Error("Summary actual read end refused");
      assertSummarySeedOwner(control, id, ctx.cwd);
      assertSummaryReadResult(index, event.result, event.isError); inspectSummaryFiles(ctx.cwd, control.identity.uid);
      control.mark(id, 1, summaryReadMarker(index, "end")); return;
    }
    if (binding.scenario === "websiteStory") {
      assertWebsiteResult(id, event.toolName, event.toolCallId, event.result.content, event.isError);
      const ordinal = event.toolName === "read" ? 1 : 2;
      if (binding.role !== "current" || ctx.cwd !== join(dirname(control.root), "workspace") || !control.has(id, 1, websiteToolMarker(ordinal, "admitted")) || !control.has(id, 1, websiteToolMarker(ordinal, "start"))) throw new Error("Website actual SDK tool end phase refused");
      if (ordinal === 2) control.recordWebsiteOutput(id, inspectWebsiteFiles(ctx.cwd, control.identity.uid, true));
      control.mark(id, 1, websiteToolMarker(ordinal, "end"));
    } else if (binding.scenario === "minimalScrollAutomatic") {
      const read = nextFourRead("interleavingRead")!;
      if (event.toolName !== "read" || event.toolCallId !== nextFourToolCallId(id) || event.isError || event.result.content.length !== 1
        || event.result.content[0]?.type !== "text" || event.result.content[0].text !== read.contents || !control.has(id, 2, "read-boundary")) throw new Error("Minimal actual builtin read result refused");
      control.mark(id, 2, "sdk-tool-end");
    } else if (isNextFourScenario(binding.scenario) && nextFourRead(binding.scenario)) {
      const read = nextFourRead(binding.scenario)!;
      if (event.toolName !== "read" || event.toolCallId !== nextFourToolCallId(id) || event.isError || event.result.content.length !== 1
        || event.result.content[0]?.type !== "text" || event.result.content[0].text !== read.contents || !control.has(id, 1, "read-boundary")) throw new Error("Actual next-four native read end refused");
      control.mark(id, 1, "sdk-tool-end");
    } else if (isMarkdownScenario(binding.scenario)) {
      if (event.toolName !== "read" || event.toolCallId !== markdownToolCallId(id) || event.isError || event.result.content.length !== 1
        || event.result.content[0]?.type !== "text" || event.result.content[0].text !== markdownRead.contents || !control.has(id, 2, "read-boundary")) throw new Error("Actual native read end refused");
      control.mark(id, 2, "sdk-tool-end");
    } else if (event.toolCallId === `fixture-${id}` && TOOLS.some(name => name === event.toolName) && event.isError === (binding.scenario === "toolError")) control.mark(id, 1, "sdk-tool-end");
  });
  pi.on("session_start", (event, ctx) => {
    const id = ctx.sessionManager.getSessionId(); control.mark(id, 1, "session-start-entered");
    control.recordStartupCommands(id, pi.getCommands?.());
    const model = ctx.model; control.mark(id, 1, `startup-model-${fixtureModelState(model)}`);
    pi.setActiveTools([...TOOLS]); assertFixtureTools(pi.getActiveTools()); control.mark(id, 1, "startup-tools-verified"); assertFixtureModel(ctx.model);
    if (websiteStoryBootstrap(control)) {
      if (ctx.cwd !== join(dirname(control.root), "workspace") || !ctx.sessionManager.getSessionFile() || websiteStoryStartups(control).length >= 2) throw new Error("Website startup ownership refused");
      assertWebsiteTools(["read", "write"], pi.getAllTools?.() ?? []); pi.setActiveTools(["read", "write"]); assertWebsiteTools(pi.getActiveTools(), pi.getAllTools?.() ?? []);
      registerWebsiteStoryUi(ctx.ui, id);
    }
    control.loaded(id, realpathSync(fileURLToPath(import.meta.url)));
    control.mark(id, 1, "loaded");
    if (ctx.cwd !== ctx.sessionManager.getCwd()) throw new Error("Actual SDK cwd disagreement");
    if (githubReferenceBootstrap(control)) {
      if (ctx.cwd !== join(dirname(control.root), "workspace") || !ctx.sessionManager.getSessionFile() || control.loadedSessions().length !== 1) throw new Error("GitHub startup root/cwd authority refused");
      registerGithubReference(ctx.ui);
    }
    if (control.recommendedAddonsBootstrap()) {
      if (ctx.cwd !== join(dirname(control.root), "workspace") || !ctx.sessionManager.getSessionFile() || (control.recommendedAddonsRegistry()?.startups.length ?? 0) >= 6) throw new Error("Recommended add-ons startup ownership refused");
      registerRecommendedAddonCore(ctx.ui, id);
    }
    control.recordSessionDefaultsStartup({ version: 1, nonce: control.nonce, sessionId: id, reason: event.reason, cwd: ctx.cwd,
      previousSessionFile: event.previousSessionFile ?? null, sessionFile: ctx.sessionManager.getSessionFile() ?? null,
      observedName: pi.getSessionName() ?? null, provider: ctx.model!.provider, model: ctx.model!.id, api: ctx.model!.api,
      extensionPath: realpathSync(fileURLToPath(import.meta.url)) });
  });
  pi.on("input", (event, ctx) => fixtureInputGuard(pi, control, event, ctx));
}

const CONTROL_SLOT = Symbol.for("pi-web.owned-scripted-control.v1");
const CONTROL_PROTOCOL = "owned-scripted-control-v1";
interface ControlSlot {
  readonly version: typeof CONTROL_PROTOCOL;
  readonly root: string;
  readonly nonce: string;
  readonly dev: number;
  readonly ino: number;
  readonly uid: number;
  readonly deadline: number;
  readonly owner: unknown;
}
function objectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function registrySlot(value: unknown): ControlSlot {
  if (!objectRecord(value) || !Object.isFrozen(value)
    || Object.values(Object.getOwnPropertyDescriptors(value)).some(descriptor => !("value" in descriptor))
    || Reflect.ownKeys(value).length !== 8 || !["version", "root", "nonce", "dev", "ino", "uid", "deadline", "owner"].every(key => Object.hasOwn(value, key))
    || value.version !== CONTROL_PROTOCOL || typeof value.root !== "string" || typeof value.nonce !== "string"
    || typeof value.dev !== "number" || typeof value.ino !== "number" || typeof value.uid !== "number" || typeof value.deadline !== "number") throw new Error("Unknown scripted control registry slot");
  return value as unknown as ControlSlot;
}
/** Injectable HOST only for pure-unit isolation; production always uses globalThis. */
export function createScriptedControlLookup(host: object): () => ScriptedControl {
  return () => lookupScriptedControl(host);
}
function lookupScriptedControl(host: object): ScriptedControl {
  if (process.env.PI_WEB_SCRIPTED_PROVIDER !== "owned-fixture-v1") throw new Error("Fixture opt-in missing");
  const root = process.env.PI_WEB_SCRIPTED_ROOT; const nonce = process.env.PI_WEB_SCRIPTED_NONCE;
  const dev = Number(process.env.PI_WEB_SCRIPTED_DEV); const ino = Number(process.env.PI_WEB_SCRIPTED_INO); const uid = Number(process.env.PI_WEB_SCRIPTED_UID);
  if (!root || root.length > 512 || /[\p{Cc}]/u.test(root) || !nonce || !/^[a-f0-9-]{36}$/.test(nonce)
    || ![dev, ino, uid].every(Number.isSafeInteger) || dev < 0 || ino <= 0 || uid < 0) throw new Error("Fixture control identity missing");
  const descriptor = Object.getOwnPropertyDescriptor(host, CONTROL_SLOT);
  if (descriptor) {
    if (!("value" in descriptor) || descriptor.writable !== false || descriptor.configurable !== false || descriptor.enumerable !== false) {
      throw new Error("Unknown scripted control registry descriptor");
    }
    const value: unknown = descriptor.value;
    const slot = registrySlot(value);
    if (slot.root !== root || slot.nonce !== nonce || slot.dev !== dev || slot.ino !== ino || slot.uid !== uid) throw new Error("Scripted control registry identity mismatch");
    const owner = verifyScriptedControlOwner(slot.owner); // own-data/constructor protocol FIRST; revalidates admission
    if (owner.root !== root || owner.nonce !== nonce || owner.identity.dev !== dev || owner.identity.ino !== ino
      || owner.identity.uid !== uid || owner.deadline !== slot.deadline) throw new Error("Scripted control registry owner identity mismatch");
    return owner; // EXACT original owner: next/active/sessions/attemptedCalls, never copied/reset/adopted
  }
  if (CONTROL_SLOT in host) throw new Error("Unknown inherited scripted control registry slot");
  const owner = new ScriptedControl(root, nonce, { dev, ino, uid });
  verifyScriptedControlOwner(owner);
  const slot: ControlSlot = Object.freeze({ version: CONTROL_PROTOCOL, root, nonce, dev, ino, uid, deadline: owner.deadline, owner });
  Object.defineProperty(host, CONTROL_SLOT, { value: slot, writable: false, configurable: false, enumerable: false });
  return owner;
}
export function scriptedControlFromEnvironment(): ScriptedControl {
  return lookupScriptedControl(globalThis);
}

export default function scriptedModelProvider(pi: ExtensionAPI): void {
  registerScriptedProvider(pi, scriptedControlFromEnvironment());
}
