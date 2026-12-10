import { terminatePlan } from "./scriptedProviderTerminate.js";
import { assertQuietElapsedPlan, quietElapsedPlan, type QuietElapsedInputPlan } from "./scriptedProviderQuietElapsed.js";
import { websiteStoryPlan } from "./scriptedProviderWebsiteStory.js";
import { websiteStoryBootstrap, websiteStoryStartups, assertWebsiteStartups, type WebsiteBootstrap, type WebsiteOutputReceipt, type WebsiteOwnership } from "./scriptedProviderWebsiteStoryRuntime.js";
import { recommendedAddonsPlan, recommendedAddonName, requiredRecommendedAddonTurn, assertRecommendedAddonsBootstrap, type RecommendedAddonsBootstrap } from "./recommendedAddonsRuntime.js";
import { assertRecommendedAddonRegistry, recommendedAddonMember, type RecommendedAddonRegistry } from "./scriptedProviderRecommendedAddons.js";
import { githubReferencePlan, githubReferenceBootstrap, type GithubBootstrap } from "./scriptedProviderGithubReference.js";
import { visualRecoveryInputs, visualRecoveryInput, visualRecoveryRequest, assertRecoveryAcquire, assertRecoverySnapshot, type VisualRecoverySnapshot } from "./scriptedProviderVisualRecovery.js";
import { retryErrorPlan, retryOrdinal, assertRetrySnapshotNodes, type RetrySnapshot } from "./scriptedProviderRetry.js";
import { customMessagePlan } from "./scriptedProviderCustomMessage.js";
import { createHash, randomUUID } from "node:crypto";
import { constants, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, realpathSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { attachmentFence, serializeAttachmentMarkup, type QuoteReplyMessageAttachment } from "../../server/shared/attachments.js";

import { galleryPlans, isGalleryScenario, galleryInput, assertGalleryAdmission, assertGalleryUpload, galleryUploadBytes, type GalleryScenario, type GalleryInputReceipt, type GalleryReplyReceipt, type GalleryReply } from "./scriptedProviderGallery.js";
import { visualInputs, visualName, visualQueuedInputs, isVisualScenario, isVisualAllocationScenario, type VisualAllocationScenario, assertVisualRegistry, type VisualScenario, type VisualPlan, type VisualRegistry } from "./scriptedProviderVisual.js";
import { artifactPlans, artifactPlan, isArtifactScenario, type ArtifactScenario } from "./scriptedProviderImageArtifact.js";
import { isMarkdownScenario, markdownPlans, streamingMarkdownFixtureBlocks } from "./scriptedProviderMarkdown.js";
import { nativeToolNewRegistry, nativeToolPlans, nativeToolInput, nativeToolRequest, nativeToolNewName, nativeToolCalls, isNativeToolScenario, assertNativeNew, type NativeNewPlan, type NativeToolScenario, type NativeToolKind, type NativeCall, type NativeToolEndReceipt } from "./scriptedProviderNativeTools.js";
import { isNextFourScenario, nextFourPlans, nextFourRequest, assertNextFourStartupCommands } from "./scriptedProviderNextFour.js";
import { sessionDefaultsPlans, isSessionDefaultsScenario, defaultsBindingName, sessionDefaultsInput, assertSessionDefaultsStartup, assertSessionDefaultsRegistry, assertSessionDefaultsJoins, sessionDefaultsMember, defaultsObject, type SessionDefaultsScenario, type SessionDefaultsPlan, type SessionDefaultsStartup, type SessionDefaultsAllocation, type SessionDefaultsRegistry, type SessionDefaultsJoin } from "./scriptedProviderSessionDefaults.js";

import { compactionPlans, isCompactionScenario, summaryInput, summaryOrdinal, summaryReadMarkers, assertSummaryProof, type CompactionScenario, type SummaryProof } from "./scriptedProviderCompaction.js";
import { revealPlans, revealFinal, isRevealScenario, isControlledRevealScenario, assertControlledRevealPhase, type ControlledRevealScenario } from "./scriptedProviderReveal.js";

import { attachmentPlans, isAttachmentScenario, parseAttachmentInput, assertAttachmentDescriptor, attachmentBytes, attachmentReportInput, assertAttachmentAdmission, type AttachmentScenario, type AttachmentFileIdentity, type AttachmentInputReceipt } from "./scriptedProviderAttachments.js";
import type { FileMessageAttachment } from "../../server/shared/attachments.js";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

export function inspectOwnedAttachment(workspace: string, uid: number, scenario: AttachmentScenario, file: FileMessageAttachment, expected?: AttachmentFileIdentity): AttachmentFileIdentity {
  assertAttachmentDescriptor(scenario, workspace, file);
  return inspectOwnedUpload(workspace, uid, file, attachmentBytes(scenario), expected);
}
export function inspectGalleryUpload(workspace: string, uid: number, file: unknown, expected?: AttachmentFileIdentity): AttachmentFileIdentity {
  assertGalleryUpload(workspace, file);
  return inspectOwnedUpload(workspace, uid, file, galleryUploadBytes(), expected);
}
function inspectOwnedUpload(workspace: string, uid: number, file: FileMessageAttachment, expectedBytes: Buffer, expected?: AttachmentFileIdentity): AttachmentFileIdentity {
  const parent = lstatSync(workspace);
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== uid || (parent.mode & 0o777) !== 0o700 || realpathSync(workspace) !== workspace) throw new Error("Owned upload workspace refused");
  for (const path of [join(workspace, ".pi"), join(workspace, ".pi/web"), join(workspace, ".pi/web/attachments"), dirname(file.path)]) {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid || info.dev !== parent.dev || realpathSync(path) !== path) throw new Error("Owned upload ancestor refused");
  }
  const directory = lstatSync(dirname(file.path)); const before = lstatSync(file.path);
  const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || before.isSymbolicLink() || opened.uid !== uid || opened.dev !== parent.dev || opened.nlink !== 1
      || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== expectedBytes.length) throw new Error("Owned upload file refused");
    const bytes = Buffer.alloc(opened.size); let offset = 0;
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Truncated upload"); offset += count; }
    const after = fstatSync(fd);
    if (!bytes.equals(expectedBytes) || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) throw new Error("Owned upload bytes changed");
    const result = Object.freeze({ dev: opened.dev, ino: opened.ino, uid, size: opened.size, sha256: createHash("sha256").update(bytes).digest("hex"), directoryDev: directory.dev, directoryIno: directory.ino });
    if (expected && JSON.stringify(result) !== JSON.stringify(expected)) throw new Error("Original upload identity changed");
    return result;
  } finally { closeSync(fd); }
}

export const PROVIDER = "pi-web-scripted-baseline";
export const MODEL = "finite-v1";
export const API = "pi-web-scripted-baseline-v1";
export const syntheticProviderMetadata = Object.freeze({
  provider: PROVIDER, name: "Synthetic fixture only", api: API, baseUrl: "https://scripted.invalid", apiKey: "synthetic-not-a-credential",
  model: Object.freeze({ id: MODEL, name: "Finite synthetic fixture", reasoning: false,
    input: Object.freeze<Array<"text" | "image">>(["text"]), contextWindow: 200_000, maxTokens: 1024,
    cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }) }),
});
/** Visual metadata/capabilities only: finite provider/model/API identity remains unchanged. */
export function scriptedProviderPresentation(kind?: NativeToolKind) {
  const visual = kind === "hero" || kind === "diffReview";
  // Original Mock exposes off/low/medium/high: the public SDK map declares minimal unsupported.
  const thinkingLevelMap: ProviderModelConfig["thinkingLevelMap"] = visual ? { minimal: null } : undefined;
  return Object.freeze({
    modelName: visual ? "Mock Model" : syntheticProviderMetadata.model.name,
    reasoning: visual ? true : syntheticProviderMetadata.model.reasoning,
    thinkingLevel: visual ? "medium" as const : "off" as const,
    ...(thinkingLevelMap ? { thinkingLevelMap: Object.freeze(thinkingLevelMap) } : {}),
  });
}
/** Fresh mutable SDK/config values, both derived from the same immutable finite metadata. */
export function scriptedProviderMetadataConfig(kind?: NativeToolKind) {
  const value = syntheticProviderMetadata;
  const presentation = scriptedProviderPresentation(kind);
  const cost: { input: number; output: number; cacheRead: number; cacheWrite: number } = { ...value.model.cost };
  return { name: value.name, api: value.api, baseUrl: value.baseUrl, apiKey: value.apiKey,
    models: [{ ...value.model, name: presentation.modelName, reasoning: presentation.reasoning,
      ...(presentation.thinkingLevelMap ? { thinkingLevelMap: { ...presentation.thinkingLevelMap } } : {}),
      input: [...value.model.input], cost }] };
}
export function scriptedModelsConfig() { return { providers: { [syntheticProviderMetadata.provider]: scriptedProviderMetadataConfig() } }; }
export const providerTreeError = 'Codex error: {"type":"error","error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_in_seconds":120},"status_code":429}';
export const TOOLS = ["fixture_echo", "fixture_fail"] as const;
const markdownPlan = Object.freeze({ input: "please return markdown", final: "Here is **bold** markdown.\n\n- one\n- two\n\n```ts\nconst answer = 42;\n```" });
const mermaidPlan = Object.freeze({ input: "please return mermaid", final: "Here is a Mermaid diagram:\n\n```mermaid\ngraph TD\n  A[Default dark node] --> B[Pastel node]\n  style B fill:#dbeafe\n```" });
const thinkingCardPlan = Object.freeze({ input: "please show a thinking card", heading: "**Inspecting request**\n\n", body: "First I will inspect the request and decide what to answer.", final: "Final answer after thinking." });
export const plans = Object.freeze({
  incompleteTerminate: terminatePlan,
  ...nativeToolPlans,
  websiteStory: websiteStoryPlan,
  recommendedAddons: recommendedAddonsPlan,
  githubReference: githubReferencePlan,
  retryErrors: retryErrorPlan,
  visualRecovery: Object.freeze({ input: visualRecoveryInputs[0], final: "" }),
  minimalScrollAutomatic: Object.freeze({ input: "slow pending tool refresh", prefix: "Let me check that for you. ", final: "Done reading.", prefixMilliseconds: 750, boundaryMilliseconds: 80, readMilliseconds: 3000 }),
  thinkingCardAutomatic: Object.freeze({ ...thinkingCardPlan, automaticMilliseconds: 800 }),
  apiEventApproved: Object.freeze({ ...thinkingCardPlan, input: "thinking card", automaticMilliseconds: 800 }),
  customMessageCard: customMessagePlan,
  ...galleryPlans,
  visualMermaid: Object.freeze({ input: visualInputs.visualMermaid, final: mermaidPlan.final }),
  visualQuote: Object.freeze({ input: visualInputs.visualQuote, final: markdownPlan.final }),
  visualQueue: Object.freeze({ input: visualInputs.visualQueue, final: "Mock response." }),
  ...artifactPlans,
  ...nextFourPlans,
  ...sessionDefaultsPlans,
  plain: Object.freeze({ input: "fixture:plain", final: "Plain fixture complete." }),
  legacyAbort: Object.freeze({ input: "slow background task", final: "Prefix — **雪🙂**\nTail complete." }),
  routingRoot: Object.freeze({ input: "Can you add image attachments?", final: "Current routing setup complete.", secondInput: "slow background task", secondFinal: "Prefix — **雪🙂**\nTail complete." }),
  routingOlder: Object.freeze({ input: "Review the mobile composer layout", final: "Older routing setup complete." }),
  quietRuntime: Object.freeze({ input: "quiet runtime", final: "Mock response." }),
  slowBackground: Object.freeze({ input: "slow background task", final: "Mock response." }),
  quietBackground: Object.freeze({ input: "slow quiet runtime background task", final: "Mock response." }),
  quietForeground: Object.freeze({ input: "slow quiet runtime foreground task", final: "Mock response." }),
  budgetRegression: Object.freeze({ input: "budget regression", final: "Mock response." }),
  slowTask: Object.freeze({ input: "slow running task", final: "Prefix — **雪🙂**\nTail complete." }),
  thinkingCard: thinkingCardPlan,
  markdown: markdownPlan,
  htmlInteractive: Object.freeze({ input: "please return html preview", final: "Interactive result:\n\n```html-preview\n<style>body{margin:8px}.widget{display:inline-block;width:240px;background:#eef;padding:8px}#more{height:180px}</style><div class=\"widget\"><button onclick=\"more.hidden=!more.hidden\">Toggle</button><span id=\"ran\">waiting</span><div id=\"more\" hidden></div></div><script>ran.textContent='script ran'</script>\n```" }),
  htmlStable: Object.freeze({ input: "please return stable html preview", final: "Stable previews:\n\n```html-preview\n<style>html,body{margin:0}.full{box-sizing:border-box;width:100%;padding:12px;background:#eef}</style><div class=\"full\">Full-width preview</div>\n```\n\n```html-preview\nBare preview text\n```" }),
  mermaidValid: mermaidPlan,
  mermaidInvalid: Object.freeze({ input: "please return invalid mermaid", final: "Here is an invalid Mermaid diagram:\n\n```mermaid\ngraph TD\n  A --> B\n  A -->\n```" }),
  stream: Object.freeze({ input: "fixture:stream", final: "Prefix — **雪🙂**\nTail complete." }),
  tool: Object.freeze({ input: "fixture:tool", final: "Echo verified." }),
  toolError: Object.freeze({ input: "fixture:tool-error", final: "Tool failure verified." }),
  providerErrorTree: Object.freeze({ input: "provider error", final: "" }),
  messageRerun: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  messageContinue: Object.freeze({ input: "branch followup", final: "Mock response." }),
  providerError: Object.freeze({ input: "fixture:provider-error", final: "fixture provider failure" }),
  abort: Object.freeze({ input: "fixture:abort", final: "Prefix — **雪🙂**\nTail complete." }),
  twoTurn: Object.freeze({ input: "fixture:first", final: "First retained." }),
  queueSteer: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  queueRefresh: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  queueFollowUp: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  queueThree: Object.freeze({ input: "slow queue demo", final: "Mock response." }),
  streamFollow: Object.freeze({ input: "slow pending tool refresh", final: "Let me check that for you." }),
  quoteEditor: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  quoteCollapsed: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  quotePairs: Object.freeze({ input: "Can you add image attachments?", final: "Mock response." }),
  attachmentApiInvalidPng: Object.freeze({ input: attachmentPlans.attachmentApiInvalidPng.input, final: "Mock response." }),
  attachmentPreviewHi: Object.freeze({ input: attachmentPlans.attachmentPreviewHi.input, final: "Mock response." }),
  attachmentPreviewPhoto: Object.freeze({ input: attachmentPlans.attachmentPreviewPhoto.input, final: "Mock response." }),
  attachmentDrop: Object.freeze({ input: attachmentPlans.attachmentDrop.input, final: "Mock response." }),
  attachmentCorrelation: Object.freeze({ input: attachmentPlans.attachmentCorrelation.input, final: "Mock response." }),
  attachmentOnly: Object.freeze({ input: attachmentPlans.attachmentOnly.input, final: "Mock response." }),
  attachmentNavigation: Object.freeze({ input: attachmentPlans.attachmentNavigation.input, final: "Mock response." }),
  compactionSummary: Object.freeze({ input: compactionPlans.compactionSummary.input, final: "Mock compacted context summary." }),
  compactionAnimation: Object.freeze({ input: compactionPlans.compactionAnimation.input, final: "Mock compacted context summary." }),
  compactionVisual: Object.freeze({ input: compactionPlans.compactionVisual.input, final: "Mock compacted context summary." }),
  branchSummaryRetry: Object.freeze({ input: compactionPlans.branchSummaryRetry.input, final: "Mock compacted context summary." }),
  revealFade: Object.freeze({ input: revealPlans.revealFade.input, final: revealFinal("revealFade") }),
  revealRapid: Object.freeze({ input: revealPlans.revealRapid.input, final: revealFinal("revealRapid") }),
  revealDuplicate: Object.freeze({ input: revealPlans.revealDuplicate.input, final: revealFinal("revealDuplicate") }),
  revealReference: Object.freeze({ input: revealPlans.revealReference.input, final: revealFinal("revealReference") }),
  revealSplitAcute: Object.freeze({ input: revealPlans.revealSplitAcute.input, final: revealFinal("revealSplitAcute") }),
  revealSplitFamily: Object.freeze({ input: revealPlans.revealSplitFamily.input, final: revealFinal("revealSplitFamily") }),
  revealSplitSurrogate: Object.freeze({ input: revealPlans.revealSplitSurrogate.input, final: revealFinal("revealSplitSurrogate") }),
  revealSettledSelection: Object.freeze({ input: revealPlans.revealSettledSelection.input, final: revealFinal("revealSettledSelection") }),
  markdownCorePaced: Object.freeze({ input: markdownPlans.markdownCorePaced.input, final: streamingMarkdownFixtureBlocks[1] }),
  markdownCoreBursty: Object.freeze({ input: markdownPlans.markdownCoreBursty.input, final: streamingMarkdownFixtureBlocks[1] }),
  markdownSelectionPaced: Object.freeze({ input: markdownPlans.markdownSelectionPaced.input, final: streamingMarkdownFixtureBlocks[1] }),
  markdownAdjacent: Object.freeze({ input: "streaming markdown adjacent indexes", final: "## Adjacent block zero\n\nFirst independent buffer.\n\n## Adjacent block one\n\nSecond independent buffer." }),
});
export type Scenario = keyof typeof plans;
export type ClosedCommandScenario = "incompleteTerminate" | CompactionScenario | NativeToolScenario | ControlledRevealScenario | "websiteStory" | "recommendedAddons" | "githubReference" | "retryErrors" | "visualRecovery" | "minimalScrollAutomatic" | "thinkingCardAutomatic" | "apiEventApproved" | "customMessageCard" | GalleryScenario | VisualScenario | ArtifactScenario | keyof typeof nextFourPlans | SessionDefaultsScenario;
/** Eligibility only; every eligible profile still requires the actual startup receipt and public closure. */
export function isClosedCommandScenario(value: unknown): value is ClosedCommandScenario {
  return value === "incompleteTerminate" || isCompactionScenario(value) || isNativeToolScenario(value) || isControlledRevealScenario(value) || value === "websiteStory" || value === "recommendedAddons" || value === "githubReference" || value === "retryErrors" || value === "visualRecovery" || value === "minimalScrollAutomatic" || value === "thinkingCardAutomatic" || value === "apiEventApproved" || value === "customMessageCard" || isGalleryScenario(value) || isVisualScenario(value) || isArtifactScenario(value) || isNextFourScenario(value) || isSessionDefaultsScenario(value);
}
export type MessageActionsScenario = "messageRerun" | "messageContinue";
export function isMessageActionsScenario(value: unknown): value is MessageActionsScenario { return value === "messageRerun" || value === "messageContinue"; }
export const queuePlans = Object.freeze({
  queueSteer: Object.freeze({ mode: "steer" as const, inputs: Object.freeze(["steer it this way"]) }),
  queueRefresh: Object.freeze({ mode: "steer" as const, inputs: Object.freeze(["keep this queued through refresh"]) }),
  queueFollowUp: Object.freeze({ mode: "followUp" as const, inputs: Object.freeze(["summarize after that"]) }),
  queueThree: Object.freeze({ mode: "steer" as const, inputs: Object.freeze(["first queued steer", "second queued steer", "third queued steer"]) }),
});
export const adjacentTextParts = Object.freeze(["## Adjacent block zero\n\nFirst independent buffer.", "## Adjacent block one\n\nSecond independent buffer."] as const);
export const quotePlans = Object.freeze({
  quoteEditor: Object.freeze({ requests: 2 as const, instruction: "Please review the submitted comments.", wireMessage: "", questions: Object.freeze(["Short again"]) }),
  quoteCollapsed: Object.freeze({ requests: 2 as const, instruction: "Please review the submitted comments.", wireMessage: "", questions: Object.freeze(["Explain this attachment support"]) }),
  quotePairs: Object.freeze({ requests: 3 as const, instruction: "Keep the answer concise.", wireMessage: "Keep the answer concise.", questions: Object.freeze(["How should this behave on mobile?", "What should happen next?"]) }),
});
export type QuoteScenario = keyof typeof quotePlans;
export function isQuoteScenario(value: unknown): value is QuoteScenario { return typeof value === "string" && Object.hasOwn(quotePlans, value); }
export interface QuoteSelection { readonly sessionId: string; readonly sourceMessageId: string; readonly startOffset: number; readonly endOffset: number; readonly quote: string }
export interface QuoteSource { readonly request: number; readonly entryId: string }
interface QuoteSourceReceipt extends QuoteSource { readonly version: 1; readonly nonce: string; readonly sessionId: string }
interface QuoteSelectionReceipt extends QuoteSelection { readonly version: 1; readonly nonce: string; readonly sequence: number }
interface QuoteInputReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly request: number; readonly text: string }
/** Exact production v2 codec over a finite fixture schema, not a generic prompt service. */
export function quoteAttachments(scenario: QuoteScenario, sessionId: string, sources: readonly QuoteSource[], selections: readonly QuoteSelection[]): readonly QuoteReplyMessageAttachment[] {
  const plan = quotePlans[scenario];
  if (sources.length !== plan.questions.length || selections.length !== plan.questions.length) throw new Error("Incomplete finite quote authorities");
  return Object.freeze(plan.questions.map((question, index) => {
    const source = sources[index]!; const selected = selections[index]!; const quote = index === 0 ? "Image attachment support" : "Mock response";
    if (source.request !== index + 1 || !/^[a-zA-Z0-9-]{1,128}$/.test(source.entryId) || (index > 0 && source.entryId === sources[0]!.entryId)
      || selected.sessionId !== sessionId || selected.sourceMessageId !== source.entryId || selected.quote !== quote
      || !Number.isSafeInteger(selected.startOffset) || selected.startOffset < 0 || !Number.isSafeInteger(selected.endOffset)
      || selected.endOffset - selected.startOffset !== quote.length) throw new Error("Invalid finite quote source/range");
    return { type: "quote-reply" as const, id: `quote-reply-${index + 1}`, label: `Excerpt ${index + 1}`, quote, question,
      source: { messageId: source.entryId, startOffset: selected.startOffset, endOffset: selected.endOffset } };
  }));
}
export function quoteInputText(scenario: QuoteScenario, sessionId: string, sources: readonly QuoteSource[], selections: readonly QuoteSelection[]): string {
  return serializeAttachmentMarkup(quotePlans[scenario].instruction, [...quoteAttachments(scenario, sessionId, sources, selections)]);
}
export function assertQuoteInput(text: string, scenario: QuoteScenario, sessionId: string, sources: readonly QuoteSource[], selections: readonly QuoteSelection[]): void {
  const prefix = `${quotePlans[scenario].instruction}\n\n${attachmentFence}\n`;
  if (text.length > 4096 || !text.startsWith(prefix) || !text.endsWith("\n~~~")) throw new Error("Invalid finite quote input fence");
  const parsed: unknown = JSON.parse(text.slice(prefix.length, -4));
  if (!object(parsed) || parsed.version !== 2 || !Array.isArray(parsed.attachments)
    || JSON.stringify(parsed) !== JSON.stringify({ version: 2, attachments: quoteAttachments(scenario, sessionId, sources, selections) })
    || text !== quoteInputText(scenario, sessionId, sources, selections)) throw new Error("Invalid finite quote attachment metadata");
}
export function quoteSelectionFromSnapshot(scenario: QuoteScenario, index: number, sessionId: string, entryId: string, value: unknown): QuoteSelection {
  const quote = index === 0 ? "Image attachment support" : "Mock response";
  if (!Number.isSafeInteger(index) || index < 0 || index >= quotePlans[scenario].questions.length || !object(value)
    || value.sessionId !== sessionId || value.sourceMessageId !== entryId || value.quote !== quote || typeof value.bodyText !== "string" || value.bodyText.length > 16384
    || typeof value.startOffset !== "number" || typeof value.endOffset !== "number" || !Number.isSafeInteger(value.startOffset) || !Number.isSafeInteger(value.endOffset)
    || value.startOffset < 0 || value.endOffset - value.startOffset !== quote.length || value.bodyText.slice(value.startOffset, value.endOffset) !== quote) throw new Error("Original UTF16 quote selection does not match actual source");
  return Object.freeze({ sessionId, sourceMessageId: entryId, quote, startOffset: value.startOffset, endOffset: value.endOffset });
}
export type QueueScenario = keyof typeof queuePlans;
export function isQueueScenario(value: unknown): value is QueueScenario { return typeof value === "string" && Object.hasOwn(queuePlans, value); }
export interface QueueInputReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly sequence: number; readonly mode: "steer" | "followUp"; readonly text: string }
export const runtimeScenarios = ["slowBackground", "quietBackground", "quietForeground"] as const;
export type RuntimeScenario = typeof runtimeScenarios[number];
export function isRuntimeScenario(value: unknown): value is RuntimeScenario { return typeof value === "string" && (runtimeScenarios as readonly string[]).includes(value); }
export const roleNames = Object.freeze({ current: "Current mock session", older: "Older mock session" });
export type RoleName = keyof typeof roleNames;
function isRoleName(value: unknown): value is RoleName { return value === "current" || value === "older"; }
export const streamFollowSeed = Object.freeze({ input: "Can you add image attachments?",
  final: ("## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n").repeat(18) });
export interface SeededPlan { readonly seedInput: string; readonly seedFinal: string; readonly bodyInput: string; readonly bodyFinal: string; readonly gate: "prefix" | "before-final" }
/** Finite canonical history protocol shared by old routing and new role cases. */
export function seededPlan(scenario: Scenario): SeededPlan | undefined {
  if (scenario === "routingRoot") return { seedInput: plans.routingRoot.input, seedFinal: plans.routingRoot.final, bodyInput: plans.routingRoot.secondInput, bodyFinal: plans.routingRoot.secondFinal, gate: "prefix" };
  if (scenario === "streamFollow") return { seedInput: streamFollowSeed.input, seedFinal: streamFollowSeed.final, bodyInput: plans.streamFollow.input, bodyFinal: plans.streamFollow.final, gate: "before-final" };
  if (isRuntimeScenario(scenario)) return { seedInput: plans.routingRoot.input, seedFinal: plans.routingRoot.final, bodyInput: plans[scenario].input, bodyFinal: plans[scenario].final, gate: "before-final" };
  return undefined;
}
export function inputForRequest(scenario: Scenario, request: number): string {
  if (isNativeToolScenario(scenario)) { nativeToolRequest(scenario, request); return nativeToolInput(nativeToolPlans[scenario].kind, nativeToolPlans[scenario].kind === "visualTool" && request >= 3 ? 2 : 1); }
  if (isCompactionScenario(scenario)) return summaryInput(scenario, request);
  if (scenario === "apiEventApproved") { if (request !== 1) throw new Error("One approved API event input only"); return plans.apiEventApproved.input; }
  if (scenario === "recommendedAddons") throw new Error("Recommended add-ons input requires actual startup role");
  if (scenario === "githubReference") { if (request !== 1) throw new Error("One GitHub reference callback only"); return githubReferencePlan.input; }
  if (scenario === "retryErrors") { retryOrdinal(request); return retryErrorPlan.input; }
  if (scenario === "visualRecovery") return visualRecoveryInput(request);
  if (scenario === "minimalScrollAutomatic") {
    if (request !== 1 && request !== 2 && request !== 3) throw new Error("Minimal seeded read ordinal refused");
    return request === 1 ? streamFollowSeed.input : plans.minimalScrollAutomatic.input;
  }
  if (scenario === "customMessageCard") { if (request !== 1) throw new Error("One custom message request only"); return customMessagePlan.input; }
  if (isGalleryScenario(scenario)) throw new Error("Gallery inputs and callbacks have independent finite ordinals");
  if (isVisualScenario(scenario)) { if (request !== 1) throw new Error("Visual continuation derives from actual context, not fixed alternating requests"); return visualInputs[scenario]; }
  if (isArtifactScenario(scenario)) { if (request !== 1) throw new Error("One finite artifact request only"); return artifactPlan(scenario).input; }
  if (isSessionDefaultsScenario(scenario)) throw new Error("Defaults input requires actual owned role authority");
  if (isNextFourScenario(scenario)) { nextFourRequest(scenario, request); return nextFourPlans[scenario].wireInput; }
  if (isAttachmentScenario(scenario)) {
    if (request === 2 && attachmentPlans[scenario].requests === 2) return attachmentReportInput;
    throw new Error("Attachment first input requires actual owned pointer authority");
  }
  if (isRevealScenario(scenario)) {
    if (request !== 1) throw new Error("Invalid finite reveal request ordinal");
    return revealPlans[scenario].input;
  }
  if (isMessageActionsScenario(scenario)) {
    if (request !== 1 && request !== 2) throw new Error("Invalid message action request ordinal");
    return request === 1 ? streamFollowSeed.input : plans[scenario].input;
  }
  if (isMarkdownScenario(scenario)) {
    if (request !== 1 && request !== 2 && request !== 3) throw new Error("Invalid Markdown request ordinal");
    return request === 1 ? streamFollowSeed.input : markdownPlans[scenario].wireInput; // Callback3 continues the SAME user input2.
  }
  if (isQuoteScenario(scenario)) {
    if (request === 1) return streamFollowSeed.input;
    if (scenario === "quotePairs" && request === 2) return "Create another response";
    throw new Error("Quoted submission requires bound source/range authority");
  }
  if (isQueueScenario(scenario)) {
    if (!Number.isSafeInteger(request) || request < 1 || request > queuePlans[scenario].inputs.length + 1) throw new Error("Invalid queue request ordinal");
    return request === 1 ? plans[scenario].input : queuePlans[scenario].inputs[request - 2]!;
  }
  if (request !== 1 && request !== 2) throw new Error("Invalid input request ordinal");
  const seeded = seededPlan(scenario);
  return seeded ? request === 1 ? seeded.seedInput : seeded.bodyInput : scenario === "twoTurn" && request === 2 ? "fixture:second" : plans[scenario].input;
}
export const nativeInputRefusalMarkers = Object.freeze([
  "native-input-refused-model", "native-input-refused-images", "native-input-refused-registry",
  "native-input-refused-cwd", "native-input-refused-source", "native-input-refused-streaming",
  "native-input-refused-busy", "native-input-refused-idle", "native-input-refused-owner",
  "native-input-refused-text", "native-input-refused-sequence", "native-input-refused-tools",
  "native-input-refused-name", "native-input-refused-startup", "native-input-refused-commands",
  "native-input-refused-loadout", "native-input-refused-file", "native-input-refused-exception",
] as const);
export type NativeInputRefusalMarker = typeof nativeInputRefusalMarkers[number];
const markers = [...nativeInputRefusalMarkers, ...summaryReadMarkers, "summary-controller-input", "summary-controller-complete", "summary-controller-error", "native-sdk-ended", "native-sdk-aborted", "reveal-continuation", "reveal-sdk-ended", "website-read-start", "website-read-admitted", "website-read-end", "website-write-start", "website-write-admitted", "website-write-end", "custom-hook-entered", "custom-hook-returned", "custom-sdk-aborted", "custom-model-aborted", "loaded", "input", "request", "prefix", "held", "thinking-prefix", "tool-partial", "tool-final", "tool-result", "context", "done", "error", "aborted", "refused", "sdk-tool-start", "sdk-tool-update", "sdk-tool-end", "read-admitted", "read-boundary", "session-start-entered", "startup-model-absent", "startup-model-expected", "startup-model-unexpected", "startup-tools-verified"] as const;
export type Marker = typeof markers[number];
export type Gate = "model" | "tool" | "finish";
export interface RootIdentity { readonly dev: number; readonly ino: number; readonly uid: number }
export interface Binding { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly scenario: Scenario; readonly name: string; readonly role?: RoleName }
export interface LoadedReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly provider: string; readonly model: string; readonly api: string; readonly extensionPath: string }
interface StartupCommandReceipt { readonly version: 1; readonly nonce: string; readonly sessionId: string; readonly source: "session_start:getCommands"; readonly available: boolean; readonly empty: boolean }
export type AttemptOutcome = "started" | "done" | "error" | "aborted" | "refused";
/** sessionId is the ORIGINAL options.sessionId (native request routing ID). ownerSessionId, only for SDK summaries, is the separately proven physical SDK session. */
export interface AttemptReceipt { readonly version: 1; readonly nonce: string; readonly attempt: number; readonly sessionId: string | null; readonly ownerSessionId?: string; readonly outcome: AttemptOutcome; readonly admitted: number | null }
function attemptNumber(value: number): number { if (!Number.isSafeInteger(value) || value < 1 || value > 64) throw new Error("Attempt receipt bound"); return value; }
function gateKey(value: unknown): Gate { if (value !== "model" && value !== "tool" && value !== "finish") throw new Error("Unknown fixture gate"); return value; }
const MAX_BYTES = 4096;
const markerNames: readonly string[] = markers;
export function sessionKey(value: string): string {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) throw new Error("Invalid actual session ID");
  return value;
}
export function isScenario(value: unknown): value is Scenario { return typeof value === "string" && Object.hasOwn(plans, value); }
function object(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
/** One canonical finite name rule for publication AND validation of a binding. */
function expectedBindingName(control: Readonly<Pick<ScriptedControl, "recommendedAddonIndex" | "sessionDefaultsRegistry">>, sessionId: string, scenario: Scenario, role?: RoleName): string {
  return isNativeToolScenario(scenario) && role === undefined ? nativeToolNewName(nativeToolPlans[scenario].kind)
    : scenario === "recommendedAddons" ? recommendedAddonName(control.recommendedAddonIndex(sessionId))
    : isVisualAllocationScenario(scenario) ? visualName
    : isSessionDefaultsScenario(scenario) ? defaultsBindingName(control.sessionDefaultsRegistry(), sessionId, scenario)
    : isAttachmentScenario(scenario) && attachmentPlans[scenario].title ? "Current mock session"
    : role === undefined ? `Fixture ${scenario}` : roleNames[role];
}
export function maximumRequests(scenario: Scenario): number {
  if (isNativeToolScenario(scenario)) return nativeToolPlans[scenario].requests;
  if (isCompactionScenario(scenario)) return compactionPlans[scenario].callbacks;
  if (scenario === "websiteStory") return 2;
  if (scenario === "retryErrors") return retryErrorPlan.callbacks;
  if (scenario === "visualRecovery") return 6;
  return scenario === "minimalScrollAutomatic" ? 3 : isGalleryScenario(scenario) ? 2 : scenario === "visualQueue" ? 3 : isNextFourScenario(scenario) ? nextFourPlans[scenario].requests : isAttachmentScenario(scenario) ? attachmentPlans[scenario].requests : isMarkdownScenario(scenario) ? 3 : isQueueScenario(scenario) ? queuePlans[scenario].inputs.length + 1 : isQuoteScenario(scenario) ? quotePlans[scenario].requests
    : isMessageActionsScenario(scenario) || ["tool", "toolError", "twoTurn", "incompleteTerminate"].includes(scenario) || seededPlan(scenario) ? 2 : 1;
}
export function requestOrdinalForScenario(scenario: Scenario, request: number): number {
  if (isNativeToolScenario(scenario)) return nativeToolRequest(scenario, request);
  if (isCompactionScenario(scenario)) return summaryOrdinal(scenario, request);
  if (isControlledRevealScenario(scenario)) { if (request !== 1) throw new Error("Controlled reveal has one callback ordinal"); return request; }
  if (scenario === "recommendedAddons") { if (request !== 1) throw new Error("One recommended add-ons role ordinal only"); return request; }
  if (scenario === "githubReference") { if (request !== 1) throw new Error("One GitHub reference ordinal only"); return request; }
  if (scenario === "retryErrors") return retryOrdinal(request);
  if (scenario === "visualRecovery") return visualRecoveryRequest(request);
  if (request === 1 || request === 2 || ((request === 3 || request === 4) && scenario === "queueThree") || (request === 3 && (scenario === "minimalScrollAutomatic" || scenario === "visualQueue" || scenario === "quotePairs" || isMarkdownScenario(scenario)))) return request;
  throw new Error("Invalid scenario request ordinal");
}
function ordinal(value: number): number { if (value !== 1 && value !== 2) throw new Error("Invalid request ordinal"); return value; }
export function checkSignal(signal?: AbortSignal): void { if (signal?.aborted) throw new Error("fixture aborted"); }

const OWNER_SLOT = Symbol.for("pi-web.owned-scripted-control-owner.v1");
const OWNER_VERSION = "owned-scripted-control-owner-v1";
function ownData(value: object, key: PropertyKey): PropertyDescriptor {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !("value" in descriptor)) throw new Error("Unknown scripted owner data descriptor");
  return descriptor;
}
function immutableData(value: object, key: PropertyKey): unknown {
  const descriptor = ownData(value, key);
  if (descriptor.writable !== false || descriptor.configurable !== false) throw new Error("Mutable scripted owner identity/protocol");
  const result: unknown = descriptor.value; return result;
}
/** Cross-jiti protocol: no instanceof, inherited fields, getter reads or fake-owner adoption. */
export function verifyScriptedControlOwner(candidate: unknown): ScriptedControl {
  if (!object(candidate)) throw new Error("Unknown scripted control owner");
  // Inspect ALL own descriptors before reading data or calling the constructor's verifier.
  if (Object.values(Object.getOwnPropertyDescriptors(candidate)).some(descriptor => !("value" in descriptor))) throw new Error("Accessor scripted control owner");
  const root = immutableData(candidate, "root"); const nonce = immutableData(candidate, "nonce");
  const deadline = immutableData(candidate, "deadline"); const identity = immutableData(candidate, "identity");
  if (typeof root !== "string" || typeof nonce !== "string" || typeof deadline !== "number" || !object(identity)
    || !Object.isFrozen(identity) || Object.getPrototypeOf(identity) !== Object.prototype || Reflect.ownKeys(identity).length !== 3) throw new Error("Unknown scripted owner identity");
  for (const key of ["dev", "ino", "uid"] as const) {
    const value = immutableData(identity, key);
    if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("Unknown scripted owner identity field");
  }
  const prototype: unknown = Object.getPrototypeOf(candidate);
  if (!object(prototype) || Object.getPrototypeOf(prototype) !== Object.prototype
    || Object.values(Object.getOwnPropertyDescriptors(prototype)).some(descriptor => !("value" in descriptor))) throw new Error("Unknown scripted owner prototype");
  const protocol = immutableData(candidate, OWNER_SLOT);
  if (!object(protocol) || !Object.isFrozen(protocol) || Reflect.ownKeys(protocol).length !== 2) throw new Error("Unknown scripted owner protocol");
  const version = immutableData(protocol, "version"); const verify = immutableData(protocol, "verify");
  if (version !== OWNER_VERSION || typeof verify !== "function") throw new Error("Unknown scripted owner protocol version/verifier");
  verify(candidate); // constructor-created closure rejects a copied protocol on any other object
  return candidate as unknown as ScriptedControl;
}

export type ScriptedWaitFailureContext = Readonly<{
  sessionId: string; request: 4; marker: "done"; allocationMode: "standard-min15000-global";
  capturedR: number; initialGlobalRemaining: number; controlDeadline: number;
  initialWall: number; initialMonotonic: number; failureWall: number; failureMonotonic: number;
}>;
/** Pure failure-only diagnostic. Original failures remain intact; no timer/admission authority. */
export function scriptedWaitFailureContext(original: unknown, context: ScriptedWaitFailureContext): unknown {
  try {
    const { sessionId, request, marker, allocationMode, capturedR, initialGlobalRemaining, controlDeadline, initialWall, initialMonotonic, failureWall, failureMonotonic } = context;
    if (typeof sessionId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId) || request !== 4 || marker !== "done" || allocationMode !== "standard-min15000-global") return original;
    const values = [capturedR, initialGlobalRemaining, controlDeadline, initialWall, initialMonotonic, failureWall, failureMonotonic];
    if (values.some(value => typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) || capturedR < 0 || capturedR > 15_000 || initialGlobalRemaining < capturedR) return original;
    const message = `[scripted-wait-failure-context] ${JSON.stringify({ sessionId, request: 4, marker: "done", allocationMode,
      capturedR, initialGlobalRemaining, controlDeadline, initialWall, initialMonotonic, failureWall, failureMonotonic })}`;
    if (message.length >= 4096 || /[^\x20-\x7e]/.test(message)) return original;
    // Preserve the ORIGINAL object/ordered errors, while exposing its recursive first cause to reporters that omit AggregateError.errors.
    let first = original; const seen = new Set<unknown>();
    for (let depth = 0; ; depth++) {
      if (depth >= 16 || seen.has(first)) return original;
      if (first === null || typeof first !== "object") break;
      seen.add(first); const cause = Object.getOwnPropertyDescriptor(first, "cause");
      if (cause) { if (!("value" in cause)) return original; if (cause.value !== undefined) { first = cause.value; continue; } }
      if (first instanceof AggregateError) {
        const errors = Object.getOwnPropertyDescriptor(first, "errors");
        if (!errors || !("value" in errors) || !Array.isArray(errors.value)) return original;
        if (errors.value.length) { first = errors.value[0]; continue; }
      }
      break;
    }
    return new AggregateError([original], message, { cause: first });
  } catch { return original; }
}
type WaitOrigin = "initial" | "poll" | "abort" | "deadline" | "setup";
type WaitMetadata = Readonly<{ root: string; nonce: string; dev: number; ino: number; uid: number }>;
type WaitDescriptor = { kind: "marker" | "model" | "tool" | "finish"; label: string; sessionId: string; request: number; listener: boolean };
type WaitRow = { id: number; owner: number; session: number; request: number; kind: string; label: string; setup: string; setupFailed: boolean; initial: string; poll: string;
  polls: number; checks: number; duplicates: number; sequence: number; claim: [WaitOrigin, boolean, number] | null; cleanupKinds: string[]; cleanup: string[]; settlement: string; saturated: boolean };
type WaitRoot = { allocationId: string; metadata: WaitMetadata; sequence: number; active: boolean; unavailable: boolean; overflow: boolean; owners: object[]; sessions: string[]; rows: WaitRow[] };
export type ScriptedWaitProgressSnapshot = { allocationId: string; owners: number; sessions: number; unavailable: boolean; overflow: boolean; waits: WaitRow[] };
type WaitPoint = { point: "setup"; stage: string } | { point: "inspect"; origin: "initial" | "poll" } | { point: "check" }
  | { point: "predicate"; origin: "initial" | "poll"; outcome: string } | { point: "claim"; origin?: WaitOrigin; ok: boolean }
  | { point: "duplicate" } | { point: "cleanup"; slot: number; state: string } | { point: "settlement"; state: string };
const waitStages = new WeakMap<object, { registered: number; unavailable: boolean; ids: Set<string> }>();
const waitRoots = new WeakMap<object, WaitRoot>();
const waitOwners = new WeakMap<object, { root: WaitRoot; owner: number }>();
const waitRows = new WeakMap<object, { root: WaitRoot; row: WaitRow }>();
function createWaitStage(): object { const key = Object.freeze({}); waitStages.set(key, { registered: 0, unavailable: false, ids: new Set() }); return key; }
function registerWaitRoot(stage: object, allocationId: string, metadata: WaitMetadata): object | undefined {
  const state = waitStages.get(stage);
  try {
    if (!state || state.registered >= 96 || typeof allocationId !== "string" || state.ids.has(allocationId) || !/^[a-f0-9]{64}-[12]$/.test(allocationId) || typeof metadata.root !== "string" || metadata.root.length > 512
      || typeof metadata.nonce !== "string" || !/^[a-f0-9-]{36}$/.test(metadata.nonce) || ![metadata.dev, metadata.ino, metadata.uid].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("Observation association unavailable");
    state.registered++; state.ids.add(allocationId);
    const key = Object.freeze({}); waitRoots.set(key, { allocationId, metadata: Object.freeze({ ...metadata }), sequence: 0, active: true, unavailable: false, overflow: false, owners: [], sessions: [], rows: [] }); return key;
  } catch { if (state) state.unavailable = true; return undefined; }
}
function bindWaitOwner(key: object | undefined, owner: object): boolean {
  const root = key && waitRoots.get(key);
  try {
    if (!root || !root.active) return false;
    const prior = waitOwners.get(owner);
    if (prior) { if (prior.root === root) return true; throw new Error("Observation owner already associated"); }
    // Only ORIGINAL immutable data, no method/admission call, constructor adoption, getter or filesystem read.
    const data = (target: object, name: string): unknown => { const d = Object.getOwnPropertyDescriptor(target, name); if (!d || !("value" in d) || d.writable !== false || d.configurable !== false) throw new Error("Observation data unavailable"); return d.value; };
    const identity = data(owner, "identity");
    if (!object(identity) || data(owner, "root") !== root.metadata.root || data(owner, "nonce") !== root.metadata.nonce
      || data(identity, "dev") !== root.metadata.dev || data(identity, "ino") !== root.metadata.ino || data(identity, "uid") !== root.metadata.uid) throw new Error("Observation owner mismatch");
    if (root.owners.length >= 2) { root.overflow = true; return false; }
    root.owners.push(owner); waitOwners.set(owner, { root, owner: root.owners.length }); return true;
  } catch { if (root) root.unavailable = true; return false; }
}
function beginWaitObservation(owner: object, descriptor: WaitDescriptor): object | undefined {
  const binding = waitOwners.get(owner); if (!binding?.root.active) return undefined;
  const root = binding.root;
  try {
    if (typeof descriptor.listener !== "boolean" || !["marker", "model", "tool", "finish"].includes(descriptor.kind) || (descriptor.kind === "marker" ? !markerNames.includes(descriptor.label as Marker) : descriptor.label !== descriptor.kind)
      || typeof descriptor.sessionId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(descriptor.sessionId) || (descriptor.request !== 1 && descriptor.request !== 2)) throw new Error("Observation label unavailable");
    if (root.rows.length >= 8) { root.overflow = true; return undefined; }
    let session = root.sessions.indexOf(descriptor.sessionId);
    if (session < 0) { if (root.sessions.length >= 8) { root.overflow = true; return undefined; } root.sessions.push(descriptor.sessionId); session = root.sessions.length - 1; }
    const row: WaitRow = { id: root.rows.length + 1, owner: binding.owner, session: session + 1, request: descriptor.request, kind: descriptor.kind, label: descriptor.label,
      setup: "entered", setupFailed: false, initial: "none", poll: "none", polls: 0, checks: 0, duplicates: 0, sequence: 0, claim: null,
      cleanupKinds: ["deadline-timer", "progress-timer", "abort-listener"], cleanup: ["none", "none", descriptor.listener ? "none" : "na"], settlement: "none", saturated: false };
    root.rows.push(row); const key = Object.freeze({}); waitRows.set(key, { root, row }); return key;
  } catch { root.unavailable = true; return undefined; }
}
function recordWaitObservation(key: object | undefined, event: WaitPoint): void {
  const binding = key && waitRows.get(key); if (!binding || !binding.root.active) return;
  const { root, row } = binding;
  try {
    const increment = (name: "polls" | "checks" | "duplicates", maximum: number) => {
      if (row[name] >= maximum) { row.saturated = true; root.overflow = true; } else row[name]++;
    };
    if (root.sequence >= 65_535) { row.saturated = true; root.overflow = true; } else root.sequence++;
    row.sequence = root.sequence; // Root-local order is shared by both actual owners and all bounded waits.
    if (event.point === "setup") {
      if (!["signal-checked", "root-checked", "prechecked", "progress", "timed", "listening", "failed"].includes(event.stage)) throw new Error("Unknown observation stage");
      if (event.stage === "failed") { if (!["listening", "initial"].includes(row.setup)) row.setupFailed = true; }
      else row.setup = event.stage;
    } else if (event.point === "inspect") {
      if (!["initial", "poll"].includes(event.origin)) throw new Error("Unknown observation inspect origin");
      if (event.origin === "poll") increment("polls", 255); else row.setup = "initial";
    } else if (event.point === "check") increment("checks", 255);
    else if (event.point === "predicate") {
      if (!["initial", "poll"].includes(event.origin) || !["false", "true", "expired", "signal-threw", "predicate-threw"].includes(event.outcome)) throw new Error("Unknown observation outcome");
      if (event.origin === "initial") row.initial = event.outcome; else row.poll = event.outcome;
    } else if (event.point === "claim") {
      if (typeof event.ok !== "boolean" || !event.origin || !["initial", "poll", "abort", "deadline", "setup"].includes(event.origin) || row.claim) throw new Error("Unknown observation claim");
      row.claim = [event.origin, event.ok, row.sequence];
    } else if (event.point === "duplicate") increment("duplicates", 255);
    else if (event.point === "cleanup") {
      if (![0, 1, 2].includes(event.slot) || !["entered", "returned", "threw", "na"].includes(event.state)) throw new Error("Unknown observation cleanup");
      row.cleanup[event.slot] = event.state;
    } else if (event.point === "settlement") {
      if (!["resolve-invoked", "reject-invoked"].includes(event.state)) throw new Error("Unknown observation settlement"); row.settlement = event.state;
    } else throw new Error("Unknown observation point");
  } catch { root.unavailable = true; }
}
function freezeWaitRoot(key: object | undefined): void { try { const root = key && waitRoots.get(key); if (root) root.active = false; } catch { /* diagnostics never acquire runtime authority */ } }
function snapshotWaitRoot(key: object | undefined): ScriptedWaitProgressSnapshot | undefined {
  const root = key && waitRoots.get(key); if (!root) return undefined;
  try { return { allocationId: root.allocationId, owners: root.owners.length, sessions: root.sessions.length, unavailable: root.unavailable, overflow: root.overflow,
    waits: root.rows.map(row => ({ ...row, claim: row.claim ? [...row.claim] as [WaitOrigin, boolean, number] : null, cleanupKinds: [...row.cleanupKinds], cleanup: [...row.cleanup] })) }; }
  catch { root.unavailable = true; return undefined; }
}
function releaseWaitRoot(key: object | undefined): void { try { const root = key && waitRoots.get(key); if (root) { root.active = false; root.owners.length = 0; root.sessions.length = 0; root.rows.length = 0; } } catch { /* no runtime effect */ } }
function encodeWaitProgress(failed: boolean, payload: { taskHash: string; cutoff: string; roots: Array<ScriptedWaitProgressSnapshot | undefined>; quiet?: unknown }, remaining: number): string | undefined {
  try {
    if (!failed || !/^[a-f0-9]{64}$/.test(payload.taskHash) || remaining <= 0 || payload.roots.length > 2 || payload.roots.some(root => root && root.waits.length > 8)) return undefined;
    const roots = payload.roots.map(root => root && ({ ...root, waits: [...root.waits] })); let omitted = 0;
    while (true) {
      const quiet = object(payload.quiet) ? payload.quiet : undefined;
      const unavailable = roots.some(root => !root || root.unavailable) || quiet?.unavailable === true || quiet?.complete === false;
      const overflow = roots.some(root => root?.overflow) || quiet?.overflow === true;
      const text = `[scripted-control-wait-progress] ${JSON.stringify({ version: 1, taskHash: payload.taskHash, cutoff: payload.cutoff,
        observation: "AFTER_FAILURE_NOT_DEADLINE_OR_RETIREMENT", roots, ...(payload.quiet === undefined ? {} : { quiet: payload.quiet }),
        omitted, partial: omitted > 0, unavailable, overflow, complete: !unavailable && !overflow && omitted === 0 })}`;
      if (Buffer.byteLength(text) + 1 <= Math.min(4096, remaining)) return text;
      const last = [...roots].reverse().find(root => root && root.waits.length > 0); if (!last) return undefined;
      last.waits.pop(); omitted++;
    }
  } catch { return undefined; }
}
/** Explicit finite pure-unit binding only; none of these seams admits a model/owner or reads a root. */
export const scriptedWaitObservation = Object.freeze({ createStage: createWaitStage, register: registerWaitRoot, bind: bindWaitOwner, begin: beginWaitObservation,
  record: recordWaitObservation, freeze: freezeWaitRoot, snapshot: snapshotWaitRoot, release: releaseWaitRoot, encode: encodeWaitProgress });

export type ScriptedWaitCompletion = { readonly ok: true } | { readonly ok: false; readonly error: unknown };
/** The ONE finish path for scripted marker/gate waits; cleanup failure is not resource retirement. */
type WaitCleanupSlots = [(() => void) | undefined, (() => void) | undefined, (() => void) | undefined];
type WaitFinisher = ((outcome: ScriptedWaitCompletion, origin?: WaitOrigin) => void) & { readonly isClaimed: () => boolean };
export function createScriptedWaitCompletion(callbacks: {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  readonly observation?: object;
} & ({ readonly cleanupSlots: WaitCleanupSlots } | {
  readonly clearTimer: () => void;
  readonly closeWatcher: () => void; // Historical generic cleanup seam; production slot1 cancels progress timer, NOT a watcher.
  readonly removeAbortListener?: () => void;
})): WaitFinisher {
  let claimed = false;
  const finish = (outcome: ScriptedWaitCompletion, origin?: WaitOrigin): void => {
    if (claimed) { recordWaitObservation(callbacks.observation, { point: "duplicate" }); return; }
    claimed = true; // Claim BEFORE cleanup: reentrant/late callbacks cannot retry uncertain cleanup.
    recordWaitObservation(callbacks.observation, { point: "claim", origin, ok: outcome.ok });
    const errors: unknown[] = [];
    const cleanups = "cleanupSlots" in callbacks ? callbacks.cleanupSlots : [callbacks.clearTimer, callbacks.closeWatcher, callbacks.removeAbortListener];
    for (let slot = 0; slot < cleanups.length; slot++) {
      const cleanup = cleanups[slot];
      if (cleanup) {
        recordWaitObservation(callbacks.observation, { point: "cleanup", slot, state: "entered" });
        try { cleanup(); recordWaitObservation(callbacks.observation, { point: "cleanup", slot, state: "returned" }); }
        catch (error) { errors.push(error); recordWaitObservation(callbacks.observation, { point: "cleanup", slot, state: "threw" }); }
      } else recordWaitObservation(callbacks.observation, { point: "cleanup", slot, state: "na" });
    }
    if (!outcome.ok) errors.unshift(outcome.error); // Explicit discriminant preserves falsy primary failures.
    if (errors.length === 0) { recordWaitObservation(callbacks.observation, { point: "settlement", state: "resolve-invoked" }); callbacks.resolve(); }
    else { recordWaitObservation(callbacks.observation, { point: "settlement", state: "reject-invoked" }); callbacks.reject(errors.length === 1 ? errors[0] : new AggregateError(errors, "Fixture wait completion failed")); }
  };
  return Object.freeze(Object.assign(finish, { isClaimed: () => claimed }));
}

/** SAME production inspect/expiry/finish path, with explicit clock inputs for deterministic rootless tests. */
export function createScriptedPredicateWait(options: {
  readonly remaining: number; readonly controlDeadline: number; readonly initialMonotonic: number;
  readonly predicate: () => boolean; readonly signal?: AbortSignal; readonly observation?: object;
  readonly resolve: () => void; readonly reject: (error: unknown) => void;
}) {
  const expiry = options.initialMonotonic + options.remaining; // Original R captured ONCE, never refreshed by a tick.
  const controlDeadline = options.controlDeadline; const signal = options.signal;
  const cleanupSlots: WaitCleanupSlots = [undefined, undefined, undefined];
  const finish = createScriptedWaitCompletion({ cleanupSlots, resolve: options.resolve, reject: options.reject, observation: options.observation });
  const expire = () => { if (!finish.isClaimed()) finish({ ok: false, error: new Error("Fixture control deadline exceeded") }, "deadline"); };
  return Object.freeze({
    isClaimed: finish.isClaimed,
    allocated(slot: 0 | 1 | 2, cleanup: () => void): void { cleanupSlots[slot] = cleanup; },
    inspect(origin: "initial" | "poll", tick: { monotonic: number; wall: number }): void {
      if (finish.isClaimed()) return; // Late queued ticks do NO signal/predicate/filesystem work.
      recordWaitObservation(options.observation, { point: "inspect", origin });
      if (tick.monotonic >= expiry || tick.wall >= controlDeadline) {
        recordWaitObservation(options.observation, { point: "predicate", origin, outcome: "expired" }); expire(); return;
      }
      let checkingSignal = true;
      try {
        checkSignal(signal); checkingSignal = false;
        recordWaitObservation(options.observation, { point: "check" }); const ready = options.predicate();
        recordWaitObservation(options.observation, { point: "predicate", origin, outcome: ready ? "true" : "false" });
        if (ready) finish({ ok: true }, origin);
      } catch (error) {
        recordWaitObservation(options.observation, { point: "predicate", origin, outcome: checkingSignal ? "signal-threw" : "predicate-threw" });
        finish({ ok: false, error }, origin);
      }
    },
    abort(): void { if (!finish.isClaimed()) finish({ ok: false, error: new Error("fixture aborted") }, "abort"); },
    expire,
    setupFailed(error: unknown): void { recordWaitObservation(options.observation, { point: "setup", stage: "failed" }); finish({ ok: false, error }, "setup"); },
  });
}

/** Files are immutable, exclusive and bounded. No arbitrary plan contents or path adoption. */
/** Read-only family queries cannot publish, mark, acquire, configure or use loaded's writer overload. */
export type ScriptedControlQueryView = Readonly<Pick<ScriptedControl, "root" | "nonce" | "read" | "assertRoot" | "binding" | "has" | "recommendedAddonsBootstrap">> & {
  readonly loaded: (sessionId: string) => LoadedReceipt;
};
export class ScriptedControl {
  private readonly active = new Map<string, symbol>();
  private readonly next = new Map<string, number>();
  private readonly sessions = new Set<string>();
  readonly deadline: number;
  /** Includes calls refused before trusted I/O; saturates rather than allocating unbounded state. */
  attemptedCalls = 0;
  private admitSession(id: string): string {
    sessionKey(id);
    if (!this.sessions.has(id) && this.sessions.size >= 16) throw new Error("Fixture session bound exceeded");
    this.sessions.add(id); return id;
  }
  constructor(readonly root: string, readonly nonce: string, readonly identity: RootIdentity) {
    if (!/^[a-f0-9-]{36}$/.test(nonce)) throw new Error("Invalid control nonce");
    this.assertRoot();
    const manifest = this.read("manifest.json");
    if (!object(manifest) || manifest.version !== 1 || manifest.nonce !== nonce || manifest.dev !== identity.dev
      || manifest.ino !== identity.ino || manifest.uid !== identity.uid || typeof manifest.deadline !== "number" || !Number.isSafeInteger(manifest.deadline)) throw new Error("Control manifest mismatch");
    this.deadline = manifest.deadline;
    this.identity = Object.freeze({ dev: identity.dev, ino: identity.ino, uid: identity.uid });
    for (const key of ["root", "nonce", "identity", "deadline"] as const) {
      Object.defineProperty(this, key, { value: this[key], writable: false, configurable: false, enumerable: true });
    }
    const original = this; const prototype: object = Object.getPrototypeOf(this);
    const originalMethods = Object.getOwnPropertyDescriptors(prototype);
    const originalMethodKeys = Reflect.ownKeys(prototype);
    if (originalMethodKeys.length > 64 || originalMethodKeys.some(key => typeof ownData(prototype, key).value !== "function")) {
      throw new Error("Unsupported original scripted owner method protocol");
    }
    const assertAdmitted = this.assertAdmission.bind(this);
    const protocol = Object.freeze({ version: OWNER_VERSION, verify(candidate: unknown): void {
      if (candidate !== original || Object.getPrototypeOf(original) !== prototype) throw new Error("Copied/replaced scripted owner protocol");
      // Complete ORIGINAL method-key set, including read/private helpers,
      // constructor and symbols: reject OWN data-method shadows BEFORE admission.
      if (originalMethodKeys.some(key => Object.hasOwn(original, key))) throw new Error("Shadowed scripted owner method protocol");
      const currentMethods = Object.getOwnPropertyDescriptors(prototype);
      if (Reflect.ownKeys(currentMethods).length !== Reflect.ownKeys(originalMethods).length
        || originalMethodKeys.some(key => {
          const before = Object.getOwnPropertyDescriptor(originalMethods, key)?.value as PropertyDescriptor | undefined;
          const after = Object.getOwnPropertyDescriptor(currentMethods, key)?.value as PropertyDescriptor | undefined;
          return !before || !after || !("value" in after) || after.value !== before.value
            || after.writable !== before.writable || after.configurable !== before.configurable || after.enumerable !== before.enumerable;
        })) throw new Error("Changed scripted owner method protocol");
      assertAdmitted(); // captured original method after descriptor checks, never caller no-op/getter
    } });
    Object.defineProperty(this, OWNER_SLOT, { value: protocol, writable: false, configurable: false, enumerable: false });
  }
  /** Revalidate the admitted owner on EVERY environment-registry lookup. */
  assertAdmission(): void {
    this.assertRoot();
    const manifest = this.read("manifest.json");
    if (!object(manifest) || manifest.version !== 1 || manifest.nonce !== this.nonce
      || manifest.dev !== this.identity.dev || manifest.ino !== this.identity.ino || manifest.uid !== this.identity.uid
      || manifest.deadline !== this.deadline || !Number.isSafeInteger(this.deadline) || this.deadline <= Date.now()) {
      throw new Error("Control admission expired/changed");
    }
  }
  static create(parent: string, deadline = Date.now() + 55_000): ScriptedControl {
    const root = join(parent, "control"); mkdirSync(root, { mode: 0o700 });
    const stat = lstatSync(root); const nonce = randomUUID();
    const identity = { dev: stat.dev, ino: stat.ino, uid: stat.uid };
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ version: 1, nonce, ...identity, deadline }), { flag: "wx", mode: 0o600 });
    return new ScriptedControl(root, nonce, identity);
  }
  assertRoot(): void {
    const stat = lstatSync(this.root);
    if (realpathSync(this.root) !== this.root || !stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700
      || stat.uid !== process.getuid?.() || stat.uid !== this.identity.uid || stat.dev !== this.identity.dev || stat.ino !== this.identity.ino) throw new Error("Control root identity/mode mismatch");
  }
  private path(key: string): string {
    if (!/^[a-zA-Z0-9.-]{1,160}$/.test(key)) throw new Error("Invalid control key");
    this.assertRoot(); return join(this.root, key);
  }
  read(key: string): unknown {
    const path = this.path(key); const before = lstatSync(path);
    if (!before.isFile() || before.isSymbolicLink() || before.uid !== this.identity.uid || (before.mode & 0o777) !== 0o600 || before.size > MAX_BYTES) throw new Error("Invalid control file");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error("Control identity changed");
      const bytes = Buffer.alloc(opened.size); let offset = 0;
      while (offset < bytes.length) { const n = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!n) throw new Error("Truncated control file"); offset += n; }
      const after = fstatSync(fd);
      if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) throw new Error("Control changed during read");
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } finally { closeSync(fd); }
  }
  private write(key: string, value: SummaryProof | QuietElapsedInputPlan | NativeNewPlan | NativeToolEndReceipt | WebsiteBootstrap | WebsiteOutputReceipt | RecommendedAddonsBootstrap | GithubBootstrap | RetrySnapshot | VisualRecoverySnapshot | GalleryInputReceipt | GalleryReplyReceipt | VisualPlan | Binding | LoadedReceipt | StartupCommandReceipt | SessionDefaultsPlan | SessionDefaultsStartup | SessionDefaultsAllocation | SessionDefaultsJoin | AttemptReceipt | QueueInputReceipt | QuoteSourceReceipt | QuoteSelectionReceipt | QuoteInputReceipt | AttachmentInputReceipt | { readonly version: 1; readonly nonce: string; readonly marker: Marker | Gate; readonly ordinal: number }): void {
    // Every variable-length field is bounded BEFORE JSON serialization.
    if (value.nonce !== this.nonce || ("name" in value && (value.name.length > 100 || value.sessionId.length > 36 || !isScenario(value.scenario)))
      || ("extensionPath" in value && (value.extensionPath.length > 512 || /[\p{Cc}]/u.test(value.extensionPath) || value.provider !== PROVIDER || value.model !== MODEL || value.api !== API))) throw new Error("Invalid control value");
    if ("attempt" in value) {
      attemptNumber(value.attempt);
      if (value.sessionId !== null) sessionKey(value.sessionId);
      if (value.ownerSessionId !== undefined && (!isCompactionScenario(this.binding(value.ownerSessionId).scenario) || value.ownerSessionId === value.sessionId || value.sessionId === null || !this.summaryProof(value.ownerSessionId))) throw new Error("Summary routing/owner attempt join refused");
      if (value.admitted !== null) this.requestOrdinal(value.ownerSessionId ?? value.sessionId ?? "", value.admitted);
      if (!["started", "done", "error", "aborted", "refused"].includes(value.outcome)) throw new Error("Invalid attempt outcome");
    }
    const encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > MAX_BYTES) throw new Error("Control value too large");
    const destination = this.path(key);
    const temporary = this.path(`${randomUUID()}.pending`);
    writeFileSync(temporary, encoded, { flag: "wx", mode: 0o600 });
    let primary: unknown;
    try { linkSync(temporary, destination); } catch (error) { primary = error; }
    try { unlinkSync(temporary); } catch (cleanup) { throw new AggregateError(primary ? [primary, cleanup] : [cleanup], "Control publication cleanup failed"); }
    if (primary) throw primary;
  }
  configureWebsiteStory(): void {
    if (this.loadedSessions().length || this.attempts().length || githubReferenceBootstrap(this) || this.recommendedAddonsBootstrap()) throw new Error("Website preset must precede SDK startup");
    this.write("website-bootstrap.json", { version: 1, nonce: this.nonce, preset: "websiteStory" });
  }
  recordWebsiteOutput(sessionId: string, ownership: WebsiteOwnership): void {
    if (websiteStoryStartups(this)[0]?.sessionId !== sessionId || !this.has(sessionId, 1, "website-write-admitted") || !ownership.write) throw new Error("Website actual output authority refused");
    this.write("website-output.json", { version: 1, nonce: this.nonce, sessionId, ownership });
  }
  configureRecommendedAddons(): void {
    if (this.loadedSessions().length || this.attempts().length || githubReferenceBootstrap(this)) throw new Error("Recommended add-ons must be selected before SDK startup");
    this.write("recommended-addons-bootstrap.json", { version: 1, nonce: this.nonce, preset: "recommendedAddons" });
  }
  recommendedAddonsBootstrap(): boolean {
    if (!existsSync(this.path("recommended-addons-bootstrap.json"))) return false;
    assertRecommendedAddonsBootstrap(this.read("recommended-addons-bootstrap.json"), this.nonce);
    if (githubReferenceBootstrap(this)) throw new Error("Conflicting finite startup presets"); return true;
  }
  recommendedAddonsRegistry(): RecommendedAddonRegistry | undefined {
    if (!this.recommendedAddonsBootstrap()) return undefined;
    const startups: SessionDefaultsStartup[] = []; let missing = false;
    for (let index = 0; index < 6; index++) {
      const key = `recommended-addons-${index}.json`;
      if (!existsSync(this.path(key))) { missing = true; continue; }
      const row = this.read(key); assertSessionDefaultsStartup(row, this.nonce);
      if (missing || JSON.stringify(row) !== JSON.stringify(this.read(`${sessionKey(row.sessionId)}.sdk-start.json`))) throw new Error("Recommended add-ons startup gap/source disagreement");
      startups.push(row);
    }
    if (!startups.length) return undefined;
    const registry: RecommendedAddonRegistry = { nonce: this.nonce, cwd: join(dirname(this.root), "workspace"), sessionRoot: join(dirname(this.root), "agent/sessions"), startups: Object.freeze(startups) };
    assertRecommendedAddonRegistry(registry, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(startups[0]!.sessionId).extensionPath });
    return Object.freeze(registry);
  }
  recommendedAddonIndex(sessionId: string): number {
    const registry = this.recommendedAddonsRegistry(); if (!registry) throw new Error("Recommended add-ons startup registry missing");
    return recommendedAddonMember(registry, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(registry.startups[0]!.sessionId).extensionPath }, sessionId);
  }
  configureGithubReference(): void {
    this.write("github-reference-bootstrap.json", { version: 1, nonce: this.nonce, preset: "githubReference" });
  }
  beginAttempt(candidate: unknown): AttemptReceipt {
    this.attemptedCalls = Math.min(65, this.attemptedCalls + 1); // before guards, including root/writer failures
    this.assertRoot();
    const sessionId = typeof candidate === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(candidate) ? candidate : null;
    for (let attempt = 1; attempt <= 64; attempt++) {
      const receipt: AttemptReceipt = { version: 1, nonce: this.nonce, attempt, sessionId, outcome: "started", admitted: null };
      try { this.write(`attempt-${attempt}.json`, receipt); return receipt; }
      catch (error) { if (!object(error) || error.code !== "EEXIST") throw error; }
    }
    throw new Error("Fixture attempt budget exhausted");
  }
  finishAttempt(started: AttemptReceipt, outcome: Exclude<AttemptOutcome, "started">, admitted?: number, ownerSessionId?: string): void {
    const receipt: AttemptReceipt = { version: 1, nonce: this.nonce, attempt: started.attempt, sessionId: started.sessionId, ...(ownerSessionId === undefined ? {} : { ownerSessionId }), outcome, admitted: admitted === undefined ? null : this.requestOrdinal(ownerSessionId ?? started.sessionId ?? "", admitted) };
    this.write(`attempt-${attemptNumber(started.attempt)}.finished.json`, receipt);
  }
  attempts(): readonly AttemptReceipt[] {
    const result: AttemptReceipt[] = [];
    for (let attempt = 1; attempt <= 64; attempt++) {
      const key = `attempt-${attempt}.json`; if (!existsSync(this.path(key))) break;
      const finish = `attempt-${attempt}.finished.json`;
      const value = this.read(existsSync(this.path(finish)) ? finish : key);
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.attempt !== attempt
        || (value.sessionId !== null && (typeof value.sessionId !== "string" || sessionKey(value.sessionId) !== value.sessionId))
        || (value.admitted !== null && (typeof value.admitted !== "number" || this.requestOrdinal((value.ownerSessionId ?? value.sessionId) as string, value.admitted) !== value.admitted))
        || (value.outcome !== "started" && value.outcome !== "done" && value.outcome !== "error" && value.outcome !== "aborted" && value.outcome !== "refused")) throw new Error("Invalid attempt receipt");
      if (value.ownerSessionId !== undefined && (typeof value.ownerSessionId !== "string" || value.ownerSessionId === value.sessionId || !isCompactionScenario(this.binding(value.ownerSessionId).scenario) || !this.summaryProof(value.ownerSessionId))) throw new Error("Invalid native summary owner join");
      result.push({ version: 1, nonce: this.nonce, attempt, sessionId: value.sessionId, ...(value.ownerSessionId === undefined ? {} : { ownerSessionId: value.ownerSessionId as string }), outcome: value.outcome, admitted: value.admitted });
    }
    return Object.freeze(result);
  }
  /** One finite proof record, captured from public SDK readers in the existing agent_end hook. No routing-ID bindings. */
  summaryProof(ownerSessionId: string, value?: SummaryProof): SummaryProof | undefined {
    const binding = this.binding(ownerSessionId);
    if (!isCompactionScenario(binding.scenario) || binding.role !== "current") throw new Error("Summary proof owner/profile refused");
    const key = `${sessionKey(ownerSessionId)}.summary-proof.json`;
    if (value !== undefined) {
      assertSummaryProof(value, this.nonce, ownerSessionId, binding.scenario);
      if (!this.has(ownerSessionId, compactionPlans[binding.scenario].preparation, "done")) throw new Error("Summary proof precedes real setup completion");
      this.write(key, value);
    }
    if (!existsSync(this.path(key))) return undefined;
    const stored = this.read(key); assertSummaryProof(stored, this.nonce, ownerSessionId, binding.scenario); return stored;
  }
  remaining(cap = 15_000, at = Date.now()): number {
    const remaining = Math.min(cap, this.deadline - at);
    if (remaining <= 0) throw new Error("Fixture shared deadline exhausted"); return remaining;
  }
  bind(sessionId: string, scenario: Scenario, role?: RoleName): Binding {
    this.admitSession(sessionId); if (!isScenario(scenario)) throw new Error("Unknown scenario");
    if (role !== undefined && (!isRoleName(role) || isSessionDefaultsScenario(scenario) || scenario === "recommendedAddons")) throw new Error("Unknown finite role");
    const value: Binding = Object.freeze({ version: 1, nonce: this.nonce, sessionId, scenario, name: expectedBindingName(this, sessionId, scenario, role), ...(role === undefined ? {} : { role }) });
    this.write(`${sessionId}.binding.json`, value); return value;
  }
  loaded(sessionId: string, extensionPath?: string): LoadedReceipt {
    this.admitSession(sessionId);
    if (extensionPath !== undefined) this.write(`${sessionId}.loaded.json`, { version: 1, nonce: this.nonce, sessionId, provider: PROVIDER, model: MODEL, api: API, extensionPath });
    const value = this.read(`${sessionId}.loaded.json`);
    if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.provider !== PROVIDER || value.model !== MODEL || value.api !== API || typeof value.extensionPath !== "string" || value.extensionPath.length > 512) throw new Error("Invalid loaded-provider receipt");
    return Object.freeze({ version: 1, nonce: this.nonce, sessionId, provider: PROVIDER, model: MODEL, api: API, extensionPath: value.extensionPath });
  }
  recordStartupCommands(sessionId: string, commands: unknown): void {
    this.admitSession(sessionId);
    this.write(`${sessionId}.startup-commands.json`, { version: 1, nonce: this.nonce, sessionId,
      source: "session_start:getCommands", available: Array.isArray(commands), empty: Array.isArray(commands) && commands.length === 0 });
  }
  prepareQuietElapsedPlan(sessionId: string): void {
    const binding = this.binding(sessionId);
    if (binding.scenario !== "quietRuntime" || binding.role !== "current" || this.attempts().length || this.has(sessionId, 1, "input")) throw new Error("Quiet elapsed input plan authority refused");
    this.loaded(sessionId);
    const plan: QuietElapsedInputPlan = { version: 1, nonce: this.nonce, sessionId, profile: "quietElapsed" };
    assertQuietElapsedPlan(plan, this.nonce, sessionId);
    this.write("quiet-elapsed.json", plan);
  }
  requireStartupCommands(sessionId: string): void {
    if (!isClosedCommandScenario(this.binding(sessionId).scenario)) {
      if (this.binding(sessionId).scenario !== "quietRuntime" || this.binding(sessionId).role !== "current") throw new Error("Not a closed-command profile");
      assertQuietElapsedPlan(this.read("quiet-elapsed.json"), this.nonce, sessionId);
    }
    assertNextFourStartupCommands(this.read(`${sessionId}.startup-commands.json`), this.nonce, sessionId);
  }
  configureNativeToolNew(scenario: NativeToolScenario, rootId: string, cwd: string): void {
    if (nativeToolNewRegistry(this) || this.attempts().length) throw new Error("Native New already configured");
    const plan: NativeNewPlan = { version: 1, nonce: this.nonce, scenario, rootId, cwd, sessionRoot: join(dirname(this.root), "agent/sessions") };
    const root = this.read(`${sessionKey(rootId)}.sdk-start.json`); assertSessionDefaultsStartup(root, this.nonce); assertNativeNew(plan, root);
    this.write("native-new-plan.json", plan);
  }
  recordNativeToolEnd(sessionId: string, call: NativeCall, result: unknown): void {
    const binding = this.binding(sessionId); if (!isNativeToolScenario(binding.scenario)) throw new Error("Not native tool session");
    this.write(`${sessionId}.native-tool-${call.ordinal}.json`, { version: 1, nonce: this.nonce, sessionId, ordinal: call.ordinal, call, result });
  }
  configureVisual(scenario: VisualAllocationScenario, rootId: string, cwd: string): void {
    if (!isVisualAllocationScenario(scenario) || this.visualRegistry() || this.sessionDefaultsRegistry() || this.loadedSessions().length !== 1 || this.attempts().length) throw new Error("Visual allocation configuration refused");
    const plan: VisualPlan = { version: 1, nonce: this.nonce, scenario, rootId: sessionKey(rootId), cwd, sessionRoot: join(dirname(this.root), "agent/sessions") };
    const root = this.read(`${rootId}.sdk-start.json`); assertSessionDefaultsStartup(root, this.nonce);
    assertVisualRegistry({ plan, root }, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(rootId).extensionPath });
    this.write("visual-plan.json", plan);
  }
  visualRegistry(): VisualRegistry | undefined {
    if (!existsSync(this.path("visual-plan.json"))) return undefined;
    const value = this.read("visual-plan.json");
    if (!object(value) || Object.keys(value).sort().join(",") !== "cwd,nonce,rootId,scenario,sessionRoot,version" || value.version !== 1 || value.nonce !== this.nonce
      || !isVisualAllocationScenario(value.scenario) || typeof value.rootId !== "string" || typeof value.cwd !== "string" || typeof value.sessionRoot !== "string" || value.sessionRoot !== join(dirname(this.root), "agent/sessions")) throw new Error("Visual plan receipt refused");
    const plan: VisualPlan = { version: 1, nonce: this.nonce, scenario: value.scenario, rootId: sessionKey(value.rootId), cwd: value.cwd, sessionRoot: value.sessionRoot };
    const root = this.read(`${plan.rootId}.sdk-start.json`); assertSessionDefaultsStartup(root, this.nonce);
    const created = existsSync(this.path("visual-created.json")) ? this.read("visual-created.json") : undefined;
    if (created !== undefined) assertSessionDefaultsStartup(created, this.nonce);
    const registry = { plan, root, ...(created === undefined ? {} : { created: created as SessionDefaultsStartup }) };
    assertVisualRegistry(registry, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(plan.rootId).extensionPath });
    return registry;
  }
  visualQueuedInputs(sessionId: string): readonly QueueInputReceipt[] {
    if (this.binding(sessionId).scenario !== "visualQueue" || this.visualRegistry()?.created?.sessionId !== sessionId) throw new Error("Not the actual visual queue session");
    const result: QueueInputReceipt[] = [];
    for (let sequence = 1; sequence <= 2; sequence++) {
      const path = `${sessionId}.queue-input-${sequence}.json`;
      if (!existsSync(this.path(path))) break;
      const value = this.read(path); const mode = sequence === 1 ? "steer" : "followUp";
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.sequence !== sequence || value.mode !== mode || value.text !== visualQueuedInputs[sequence - 1]) throw new Error("Visual queue admission receipt refused");
      result.push({ version: 1, nonce: this.nonce, sessionId, sequence, mode, text: visualQueuedInputs[sequence - 1]! });
    }
    return Object.freeze(result);
  }
  admitVisualQueueInput(sessionId: string, text: string, mode: unknown): void {
    const sequence = this.visualQueuedInputs(sessionId).length + 1;
    if (sequence > 2 || text !== visualQueuedInputs[sequence - 1] || mode !== (sequence === 1 ? "steer" : "followUp")
      || !this.has(sessionId, 1, "input") || this.has(sessionId, 1, "error") || this.has(sessionId, 1, "aborted")) throw new Error("Visual finite steering/follow-up refused");
    this.write(`${sessionId}.queue-input-${sequence}.json`, { version: 1, nonce: this.nonce, sessionId, sequence, mode: sequence === 1 ? "steer" : "followUp", text });
  }
  configureSessionDefaults(scenario: SessionDefaultsScenario, rootId: string, cwd: string): void {
    if (!isSessionDefaultsScenario(scenario) || this.sessionDefaultsRegistry() || this.loadedSessions().length !== 1 || this.attempts().length) throw new Error("Defaults initial allocation refused");
    const root = this.read(`${sessionKey(rootId)}.sdk-start.json`); assertSessionDefaultsStartup(root, this.nonce);
    const plan: SessionDefaultsPlan = { version: 1, nonce: this.nonce, scenario, rootId, cwd, sessionRoot: join(dirname(this.root), "agent/sessions") };
    assertSessionDefaultsRegistry({ plan, root, allocations: [] }, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(rootId).extensionPath });
    this.write("session-defaults-plan.json", plan);
  }
  sessionDefaultsRegistry(): SessionDefaultsRegistry | undefined {
    if (!existsSync(this.path("session-defaults-plan.json"))) return undefined;
    const candidate = this.read("session-defaults-plan.json");
    if (!defaultsObject(candidate) || candidate.version !== 1 || candidate.nonce !== this.nonce || !isSessionDefaultsScenario(candidate.scenario)
      || typeof candidate.rootId !== "string" || typeof candidate.cwd !== "string" || typeof candidate.sessionRoot !== "string") throw new Error("Invalid defaults plan receipt");
    const plan = candidate as unknown as SessionDefaultsPlan;
    const root = this.read(`${sessionKey(plan.rootId)}.sdk-start.json`); assertSessionDefaultsStartup(root, this.nonce);
    const allocations: SessionDefaultsAllocation[] = []; let missing = false;
    for (let index = 1; index <= sessionDefaultsPlans[plan.scenario].allocations; index++) {
      const key = `session-defaults-${index}.json`;
      if (!existsSync(this.path(key))) { missing = true; continue; }
      const allocation = this.read(key);
      if (missing || !defaultsObject(allocation) || !defaultsObject(allocation.startup)) throw new Error("Defaults allocation gap");
      assertSessionDefaultsStartup(allocation.startup, this.nonce);
      if (JSON.stringify(allocation.startup) !== JSON.stringify(this.read(`${sessionKey(allocation.startup.sessionId)}.sdk-start.json`))) throw new Error("Defaults allocation differs from actual SDK startup receipt");
      allocations.push(allocation as unknown as SessionDefaultsAllocation);
    }
    const registry = { plan, root, allocations: Object.freeze(allocations) };
    assertSessionDefaultsRegistry(registry, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(plan.rootId).extensionPath });
    return Object.freeze(registry);
  }
  recordSessionDefaultsStartup(receipt: SessionDefaultsStartup): void {
    this.admitSession(receipt.sessionId); assertSessionDefaultsStartup(receipt, this.nonce);
    this.write(`${receipt.sessionId}.sdk-start.json`, receipt);
    if (websiteStoryBootstrap(this)) {
      const rows = [...websiteStoryStartups(this), receipt];
      assertWebsiteStartups(rows, this.nonce, join(dirname(this.root), "workspace"), join(dirname(this.root), "agent/sessions"), { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(rows[0]!.sessionId).extensionPath });
      this.write(`website-startup-${rows.length - 1}.json`, receipt); return;
    }
    if (this.recommendedAddonsBootstrap()) {
      const registry = this.recommendedAddonsRegistry(); const startups = [...(registry?.startups ?? []), receipt];
      const candidate: RecommendedAddonRegistry = { nonce: this.nonce, cwd: join(dirname(this.root), "workspace"), sessionRoot: join(dirname(this.root), "agent/sessions"), startups };
      assertRecommendedAddonRegistry(candidate, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(startups[0]!.sessionId).extensionPath });
      this.write(`recommended-addons-${startups.length - 1}.json`, receipt);
      if (startups.length > 1) this.bind(receipt.sessionId, "recommendedAddons"); // Genuine New membership before response/hello; no SDK rename here.
      return;
    }
    const native = nativeToolNewRegistry(this);
    if (native) {
      if (native.created) throw new Error("Only one actual native-tool New permitted");
      assertNativeNew(native.plan, native.root, receipt);
      this.write("native-new-created.json", receipt); this.bind(receipt.sessionId, native.plan.scenario); return;
    }
    const visual = this.visualRegistry();
    if (visual) {
      if (visual.created) throw new Error("Only one actual visual New session permitted");
      assertVisualRegistry({ ...visual, created: receipt }, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(visual.plan.rootId).extensionPath });
      this.write("visual-created.json", receipt); this.bind(receipt.sessionId, visual.plan.scenario, "current"); return;
    }
    const registry = this.sessionDefaultsRegistry(); if (!registry) return;
    const allocation: SessionDefaultsAllocation = { version: 1, nonce: this.nonce, index: registry.allocations.length + 1, startup: receipt };
    assertSessionDefaultsRegistry({ ...registry, allocations: [...registry.allocations, allocation] }, { provider: PROVIDER, model: MODEL, api: API, extensionPath: this.loaded(registry.plan.rootId).extensionPath });
    this.write(`session-defaults-${allocation.index}.json`, allocation);
    this.bind(receipt.sessionId, registry.plan.scenario); // immediate finite membership before response/hello
  }
  joinSessionDefaultsResponse(joined: SessionDefaultsJoin): void {
    const registry = this.sessionDefaultsRegistry(); if (!registry) throw new Error("Missing defaults registry");
    const member = sessionDefaultsMember(registry, joined.sessionId);
    if (joined.version !== 1 || joined.nonce !== this.nonce || joined.index !== member.index || member.index === 0) throw new Error("Invalid defaults response join");
    this.write(`session-defaults-response-${member.index}.json`, joined);
  }
  requireSessionDefaultsJoins(): void {
    const registry = this.sessionDefaultsRegistry(); if (!registry || registry.allocations.length !== sessionDefaultsPlans[registry.plan.scenario].allocations) throw new Error("Missing defaults allocations");
    assertSessionDefaultsJoins(registry, registry.allocations.map(allocation => this.read(`session-defaults-response-${allocation.index}.json`)));
  }
  loadedSessions(): readonly LoadedReceipt[] {
    this.assertRoot(); const directory = opendirSync(this.root); const result: LoadedReceipt[] = []; let count = 0;
    try {
      for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
        if (++count > 1024) throw new Error("Control journal count bound exceeded");
        if (entry.name.length === 36 + ".loaded.json".length && entry.name.endsWith(".loaded.json")) {
          if (result.length >= 16) throw new Error("Loaded session bound exceeded");
          const id = sessionKey(entry.name.slice(0, -".loaded.json".length));
          if (this.has(id, 1, "loaded")) result.push(this.loaded(id));
        }
      }
    } finally { directory.closeSync(); }
    return Object.freeze(result);
  }
  binding(sessionId: string): Binding {
    const value = this.read(`${this.admitSession(sessionId)}.binding.json`);
    if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || !isScenario(value.scenario)
      || (value.role !== undefined && (!isRoleName(value.role) || isSessionDefaultsScenario(value.scenario) || value.scenario === "recommendedAddons")) || typeof value.name !== "string"
      || value.name !== expectedBindingName(this, sessionId, value.scenario, isRoleName(value.role) ? value.role : undefined)) throw new Error("Invalid session binding");
    return Object.freeze({ version: 1, nonce: this.nonce, sessionId, scenario: value.scenario, name: value.name, ...(isRoleName(value.role) ? { role: value.role } : {}) });
  }
  quoteSources(sessionId: string): readonly QuoteSource[] {
    const binding = this.binding(sessionId); if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    return Object.freeze(quotePlans[binding.scenario].questions.map((_, index) => {
      const value = this.read(`${sessionId}.quote-source-${index + 1}.json`);
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.request !== index + 1
        || typeof value.entryId !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(value.entryId)) throw new Error("Invalid quote source receipt");
      return Object.freeze({ request: index + 1, entryId: value.entryId });
    }));
  }
  recordQuoteSource(sessionId: string, request: number, entryId: string): void {
    const binding = this.binding(sessionId);
    if (!isQuoteScenario(binding.scenario) || (request !== 1 && !(binding.scenario === "quotePairs" && request === 2))
      || !/^[a-zA-Z0-9-]{1,128}$/.test(entryId) || !this.has(sessionId, request, "done")
      || this.has(sessionId, request, "error") || this.has(sessionId, request, "aborted")) throw new Error("Uncompleted quote source authority");
    const key = `${sessionId}.quote-source-${request}.json`;
    if (existsSync(this.path(key))) {
      const value = this.read(key);
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.request !== request || value.entryId !== entryId) throw new Error("Quote source changed");
      return;
    }
    this.write(key, { version: 1, nonce: this.nonce, sessionId, request, entryId });
  }
  recordQuoteSelections(sessionId: string, selections: readonly QuoteSelection[]): void {
    const binding = this.binding(sessionId); if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    quoteAttachments(binding.scenario, sessionId, this.quoteSources(sessionId), selections);
    for (const [index, selected] of selections.entries()) this.write(`${sessionId}.quote-selection-${index + 1}.json`,
      { version: 1, nonce: this.nonce, sessionId, sequence: index + 1, sourceMessageId: selected.sourceMessageId,
        startOffset: selected.startOffset, endOffset: selected.endOffset, quote: selected.quote });
  }
  quoteSelections(sessionId: string): readonly QuoteSelection[] {
    const binding = this.binding(sessionId); if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const selections = quotePlans[binding.scenario].questions.map((_, index) => {
      const value = this.read(`${sessionId}.quote-selection-${index + 1}.json`);
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.sequence !== index + 1
        || typeof value.sourceMessageId !== "string" || typeof value.startOffset !== "number" || typeof value.endOffset !== "number" || typeof value.quote !== "string") throw new Error("Invalid quote selection receipt");
      return Object.freeze({ sessionId, sourceMessageId: value.sourceMessageId, startOffset: value.startOffset, endOffset: value.endOffset, quote: value.quote });
    });
    quoteAttachments(binding.scenario, sessionId, this.quoteSources(sessionId), selections);
    return Object.freeze(selections);
  }
  attachmentInputReceipt(sessionId: string, request: number): AttachmentInputReceipt {
    const binding = this.binding(sessionId);
    if (!isAttachmentScenario(binding.scenario) || (request !== 1 && !(request === 2 && attachmentPlans[binding.scenario].requests === 2))) throw new Error("Invalid attachment receipt ordinal");
    const value = this.read(`${sessionId}.attachment-input-${request}.json`);
    if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.request !== request
      || typeof value.text !== "string" || (value.mode !== "idle" && value.mode !== "steer")) throw new Error("Invalid attachment input receipt");
    if (request === 1) {
      const file = parseAttachmentInput(binding.scenario, join(dirname(this.root), "workspace"), value.text);
      if (value.mode !== "idle" || JSON.stringify(value.file) !== JSON.stringify(file) || !object(value.physical)
        || ![value.physical.dev, value.physical.ino, value.physical.uid, value.physical.size, value.physical.directoryDev, value.physical.directoryIno].every(item => Number.isSafeInteger(item) && Number(item) >= 0)
        || typeof value.physical.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.physical.sha256)) throw new Error("Invalid owned pointer receipt");
    } else if (value.text !== attachmentReportInput || value.file !== undefined || value.physical !== undefined) throw new Error("Invalid report admission receipt");
    return value as unknown as AttachmentInputReceipt;
  }
  admitAttachmentInput(sessionId: string, text: string, mode: unknown, idle: boolean): void {
    const binding = this.binding(sessionId);
    if (!isAttachmentScenario(binding.scenario)) throw new Error("Not a finite pointer profile");
    const request = this.has(sessionId, 1, "input") ? 2 : 1;
    if (request > attachmentPlans[binding.scenario].requests || this.has(sessionId, request, "input")) throw new Error("Duplicate attachment admission");
    assertAttachmentAdmission(binding.scenario, request, mode, idle, this.busy(sessionId), request === 2 && this.has(sessionId, 1, "done"));
    let file: FileMessageAttachment | undefined; let physical: AttachmentFileIdentity | undefined;
    if (request === 1) {
      file = parseAttachmentInput(binding.scenario, join(dirname(this.root), "workspace"), text);
      physical = inspectOwnedAttachment(join(dirname(this.root), "workspace"), this.identity.uid, binding.scenario, file);
    } else {
      this.attachmentInputReceipt(sessionId, 1);
      if (text !== attachmentReportInput) throw new Error("Finite report text refused");
    }
    this.write(`${sessionId}.attachment-input-${request}.json`, { version: 1, nonce: this.nonce, sessionId, request, text, mode: mode === "steer" ? "steer" : "idle", ...(file && physical ? { file, physical } : {}) });
    this.mark(sessionId, request, "input");
  }
  expectedInput(sessionId: string, request: number): string {
    const binding = this.binding(sessionId);
    if (binding.scenario === "recommendedAddons") {
      if (request !== 1) throw new Error("One recommended add-ons callback per prompted role");
      return requiredRecommendedAddonTurn(this.recommendedAddonIndex(sessionId)).input;
    }
    if (isSessionDefaultsScenario(binding.scenario)) {
      if (request !== 1) throw new Error("One defaults callback per prompted role");
      const registry = this.sessionDefaultsRegistry(); if (!registry) throw new Error("Missing defaults registry");
      return sessionDefaultsInput(binding.scenario, sessionDefaultsMember(registry, sessionId).index);
    }
    if (isAttachmentScenario(binding.scenario)) return this.attachmentInputReceipt(sessionId, request).text;
    if (isQuoteScenario(binding.scenario) && request === quotePlans[binding.scenario].requests)
      return quoteInputText(binding.scenario, sessionId, this.quoteSources(sessionId), this.quoteSelections(sessionId));
    return inputForRequest(binding.scenario, request);
  }
  admitQuotedInput(sessionId: string, text: string): void {
    const binding = this.binding(sessionId); if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const maximum = quotePlans[binding.scenario].requests;
    const request = !this.has(sessionId, 1, "input") ? 1 : binding.scenario === "quotePairs" && !this.has(sessionId, 2, "input") ? 2 : maximum;
    if (this.has(sessionId, request, "input") || (request > 1 && (!this.has(sessionId, request - 1, "done")
      || this.has(sessionId, request - 1, "error") || this.has(sessionId, request - 1, "aborted")))) throw new Error("Quote input is duplicate or history incomplete");
    const expected = this.expectedInput(sessionId, request);
    if (request === maximum) {
      assertQuoteInput(text, binding.scenario, sessionId, this.quoteSources(sessionId), this.quoteSelections(sessionId));
      this.write(`${sessionId}.quote-input-${request}.json`, { version: 1, nonce: this.nonce, sessionId, request, text });
    } else if (text !== expected) throw new Error("Unexpected finite quote prompt");
    this.mark(sessionId, request, "input");
  }
  private requestOrdinal(sessionId: string, request: number): number {
    if (request === 1 || request === 2) return ordinal(request);
    return requestOrdinalForScenario(this.binding(sessionId).scenario, request);
  }
  recordRetrySnapshot(value: RetrySnapshot | VisualRecoverySnapshot): void {
    if ("family" in value) {
      const binding = this.binding(value.sessionId);
      if (binding.scenario !== "visualRecovery" || this.visualRegistry()?.created?.sessionId !== value.sessionId) throw new Error("Recovery snapshot actual New owner");
      assertRecoverySnapshot(value, this.nonce, binding.sessionId, { provider: PROVIDER, model: MODEL, api: API });
      const attempts = this.attempts();
      if (attempts.length !== 6 || attempts.some((row, index) => row.sessionId !== value.sessionId || row.admitted !== index + 1 || row.outcome !== (index < 2 ? "done" : "error"))) throw new Error("Recovery snapshot transport provenance");
      for (let request = 1; request <= 6; request++) {
        if (!this.has(value.sessionId, request, "context") || this.has(value.sessionId, request, "aborted") || (request <= 3 ? !this.has(value.sessionId, request, "input") : this.has(value.sessionId, request, "input"))) throw new Error("Recovery snapshot admission provenance");
      }
      this.write(`${value.sessionId}.visual-recovery-sdk-6.json`, value); return;
    }
    if (value.version !== 1 || value.nonce !== this.nonce || value.source !== "agent_end:getEntries" || this.binding(value.sessionId).scenario !== "retryErrors") throw new Error("Retry actual SDK snapshot authority refused");
    assertRetrySnapshotNodes(value.nodes, value.leafId, value.request, { provider: PROVIDER, model: MODEL, api: API });
    this.write(`${value.sessionId}.retry-sdk-${value.request}.json`, value);
  }
  galleryInputs(sessionId: string): readonly GalleryInputReceipt[] {
    const binding = this.binding(sessionId); if (!isGalleryScenario(binding.scenario)) throw new Error("Not a gallery binding");
    const result: GalleryInputReceipt[] = [];
    for (let sequence = 1; sequence <= 2; sequence++) {
      const key = `${sessionId}.gallery-input-${sequence}.json`; if (!existsSync(this.path(key))) break;
      const value = this.read(key);
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.sequence !== sequence || value.source !== "interactive"
        || value.text !== galleryInput(binding.scenario, sequence) || (sequence === 1 ? value.mode !== "idle" : value.mode !== "idle" && value.mode !== "steer")) throw new Error("Gallery input receipt refused");
      result.push({ version: 1, nonce: this.nonce, sessionId, sequence, source: "interactive", mode: value.mode as "idle" | "steer", text: galleryInput(binding.scenario, sequence) });
    }
    return Object.freeze(result);
  }
  admitGalleryInput(sessionId: string, text: string, source: string, mode: unknown, idle: boolean): void {
    const binding = this.binding(sessionId); if (!isGalleryScenario(binding.scenario)) throw new Error("Not a gallery binding");
    const sequence = this.galleryInputs(sessionId).length + 1;
    assertGalleryAdmission(binding.scenario, sequence, text, source, mode, idle, this.busy(sessionId), this.has(sessionId, 1, "done"));
    if (this.has(sessionId, 1, "error") || this.has(sessionId, 1, "aborted")) throw new Error("Gallery prior attempt failed");
    this.write(`${sessionId}.gallery-input-${sequence}.json`, { version: 1, nonce: this.nonce, sessionId, sequence, text, source: "interactive", mode: mode === undefined ? "idle" : "steer" });
    this.mark(sessionId, sequence, "input");
  }
  galleryReply(sessionId: string, request: number, kind?: GalleryReply): GalleryReply {
    if (!isGalleryScenario(this.binding(sessionId).scenario) || request !== 1 && request !== 2) throw new Error("Gallery reply ordinal refused");
    const key = `${sessionId}.gallery-reply-${request}.json`;
    if (kind !== undefined) {
      if (request === 1 ? kind !== "first" && kind !== "combined" : kind !== "second" || this.galleryReply(sessionId, 1) !== "first") throw new Error("Gallery reply lineage refused");
      this.write(key, { version: 1, nonce: this.nonce, sessionId, request, kind });
    }
    const value = this.read(key);
    if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.request !== request
      || (request === 1 ? value.kind !== "first" && value.kind !== "combined" : value.kind !== "second")) throw new Error("Gallery reply receipt refused");
    return value.kind as GalleryReply;
  }
  /** Durable input-hook admissions, separate from model request ordinals. */
  queueInputs(sessionId: string): readonly QueueInputReceipt[] {
    const binding = this.binding(sessionId); if (!isQueueScenario(binding.scenario)) throw new Error("Not a finite queue plan");
    const plan = queuePlans[binding.scenario]; const result: QueueInputReceipt[] = [];
    for (let sequence = 1; sequence <= plan.inputs.length; sequence++) {
      const key = `${sessionId}.queue-input-${sequence}.json`;
      if (!existsSync(this.path(key))) break;
      const value = this.read(key);
      if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.sessionId !== sessionId || value.sequence !== sequence
        || value.mode !== plan.mode || value.text !== plan.inputs[sequence - 1]) throw new Error("Invalid queued input admission");
      result.push(Object.freeze({ version: 1, nonce: this.nonce, sessionId, sequence, mode: plan.mode, text: plan.inputs[sequence - 1]! }));
    }
    return Object.freeze(result);
  }
  admitQueueInput(sessionId: string, text: string, mode: unknown): void {
    const binding = this.binding(sessionId); if (!isQueueScenario(binding.scenario)) throw new Error("Not a finite queue plan");
    const plan = queuePlans[binding.scenario]; const sequence = this.queueInputs(sessionId).length + 1;
    if (mode !== plan.mode || sequence > plan.inputs.length || text !== plan.inputs[sequence - 1]
      || !this.busy(sessionId) || this.next.get(sessionId) !== 2 || !this.has(sessionId, 1, "input") || !this.has(sessionId, 1, "held")
      || this.has(sessionId, 1, "done") || this.has(sessionId, 1, "error") || this.has(sessionId, 1, "aborted")
      || existsSync(this.path(`${sessionId}.1.model.release.json`))) throw new Error("Queue input outside finite held admission");
    this.write(`${sessionId}.queue-input-${sequence}.json`, { version: 1, nonce: this.nonce, sessionId, sequence, mode: plan.mode, text });
  }
  mark(sessionId: string, request: number, marker: Marker): void {
    this.admitSession(sessionId);
    if (!markerNames.includes(marker)) throw new Error("Invalid marker");
    this.write(`${sessionKey(sessionId)}.${this.requestOrdinal(sessionId, request)}.${marker}.json`, { version: 1, nonce: this.nonce, ordinal: request, marker });
  }
  has(sessionId: string, request: number, marker: Marker): boolean {
    if (!markerNames.includes(marker)) throw new Error("Invalid marker");
    const key = `${sessionKey(sessionId)}.${this.requestOrdinal(sessionId, request)}.${marker}.json`;
    if (!existsSync(this.path(key))) return false;
    const value = this.read(key);
    if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.ordinal !== request || value.marker !== marker) throw new Error("Invalid marker receipt");
    return true;
  }
  busy(sessionId: string): boolean { return this.active.has(sessionKey(sessionId)); }
  /** Synchronous acquisition before any provider await; refusal never spends an ordinal. */
  acquire(sessionId: string): { readonly request: number; release(): void } {
    sessionKey(sessionId); if (this.active.has(sessionId)) throw new Error("Overlapping fixture request");
    const binding = this.binding(sessionId); const request = this.next.get(sessionId) ?? 1;
    const maximum = maximumRequests(binding.scenario);
    if (binding.scenario === "visualRecovery") assertRecoveryAcquire(this, sessionId, request);
    if (binding.scenario === "websiteStory" && (binding.role !== "current" || websiteStoryStartups(this)[0]?.sessionId !== sessionId)) throw new Error("Website older role cannot admit a model");
    if (binding.scenario === "recommendedAddons") requiredRecommendedAddonTurn(this.recommendedAddonIndex(sessionId));
    if (binding.scenario === "retryErrors" && request > 1 && (!this.has(sessionId, request - 1, "error") || this.has(sessionId, request - 1, "done") || this.has(sessionId, request - 1, "aborted"))) throw new Error("Retry continuation lacks actual prior model error");
    if (request > maximum) throw new Error("Fixture ordinal exhausted");
    if (seededPlan(binding.scenario) && request === 2
      && (!this.has(sessionId, 1, "done") || !this.has(sessionId, 2, "input")
        || this.has(sessionId, 1, "error") || this.has(sessionId, 1, "aborted"))) throw new Error("Routing seed incomplete/unadmitted followup");
    if (isQuoteScenario(binding.scenario) && (!this.has(sessionId, request, "input") || (request > 1
      && (!this.has(sessionId, request - 1, "done") || this.has(sessionId, request - 1, "error") || this.has(sessionId, request - 1, "aborted"))))) throw new Error("Quote request not admitted after completed history");
    if (isGalleryScenario(binding.scenario) && request === 2 && (this.galleryInputs(sessionId).length !== 2 || this.galleryReply(sessionId, 1) !== "first"
      || !this.has(sessionId, 1, "done") || this.has(sessionId, 1, "error") || this.has(sessionId, 1, "aborted"))) throw new Error("Gallery continuation not naturally admitted");
    if (binding.scenario === "visualQueue" && request > 1
      && (this.visualQueuedInputs(sessionId).length < request - 1 || !this.has(sessionId, request - 1, "done")
        || this.has(sessionId, request - 1, "error") || this.has(sessionId, request - 1, "aborted"))) throw new Error("Visual continuation not naturally admitted");
    if (isQueueScenario(binding.scenario) && request > 1
      && (this.queueInputs(sessionId).length < request - 1 || !this.has(sessionId, request - 1, "done")
        || this.has(sessionId, request - 1, "error") || this.has(sessionId, request - 1, "aborted"))) throw new Error("Queue continuation not naturally admitted");
    if (isNativeToolScenario(binding.scenario) && request > 1) {
      const kind = nativeToolPlans[binding.scenario].kind;
      if (!this.has(sessionId, request - 1, "done") || this.has(sessionId, request - 1, "error") || this.has(sessionId, request - 1, "aborted") || kind === "visualTool" && request === 3 && !this.has(sessionId, 2, "input")
        || nativeToolCalls(kind, request - 1, sessionId).some(call => !this.has(sessionId, call.ordinal, "sdk-tool-end"))) throw new Error("Native continuation lacks real completed model/tool/input");
    }
    const owner = Symbol(); this.active.set(sessionId, owner);
    try { this.mark(sessionId, request, "request"); this.next.set(sessionId, request + 1); }
    catch (error) { this.active.delete(sessionId); throw error; } // Existing key refuses cold replay.
    return { request, release: () => { if (this.active.get(sessionId) === owner) this.active.delete(sessionId); } };
  }
  private assertGatePhase(sessionId: string, request: number, gate: Gate, operation: "wait" | "release"): void {
    const scenario = this.binding(sessionId).scenario;
    if (isControlledRevealScenario(scenario)) {
      assertControlledRevealPhase(scenario, request, gate, {
        input: this.has(sessionId, 1, "input"), request: this.has(sessionId, 1, "request"), context: this.has(sessionId, 1, "context"), prefix: this.has(sessionId, 1, "prefix"),
        continuation: this.has(sessionId, 1, "reveal-continuation"), modelReleased: existsSync(this.path(`${sessionKey(sessionId)}.1.model.release.json`)),
        done: this.has(sessionId, 1, "done"), error: this.has(sessionId, 1, "error"), aborted: this.has(sessionId, 1, "aborted"),
      }, operation); return;
    }
    if (gate !== "finish") return;
    if (scenario !== "streamFollow" || request !== 2) throw new Error("Gate not in immutable plan");
    if (!this.has(sessionId, 2, "held") || !this.has(sessionId, 2, "request") || !this.has(sessionId, 2, "context")
      || !this.has(sessionId, 2, "prefix") || !existsSync(this.path(`${sessionId}.2.model.release.json`))
      || this.has(sessionId, 2, "done") || this.has(sessionId, 2, "error") || this.has(sessionId, 2, "aborted")) throw new Error("Gate is early or retired");
  }
  release(sessionId: string, request: number, candidate: unknown): void {
    const gate = gateKey(candidate);
    const binding = this.binding(sessionId);
    const seeded = seededPlan(binding.scenario);
    const controlled = isControlledRevealScenario(binding.scenario);
    this.assertGatePhase(sessionId, request, gate, "release");
    const permitted = controlled ? request === 1 && (gate === "model" || gate === "finish") : gate === "finish" ? binding.scenario === "streamFollow" && request === 2
      : gate === "tool" ? request === 1 && binding.scenario === "tool"
      : seeded ? request === 2
      : request === 1 && (["stream", "abort", "legacyAbort", "slowTask", "thinkingCard", "quietRuntime"].includes(binding.scenario) || isQueueScenario(binding.scenario));
    if (!permitted) throw new Error("Gate not in immutable plan");
    if (isQueueScenario(binding.scenario) && this.queueInputs(sessionId).length !== queuePlans[binding.scenario].inputs.length) throw new Error("Queued inputs not fully admitted before release");
    const ready = gate === "finish" ? "prefix" : gate === "tool" ? "tool-partial" : binding.scenario === "thinkingCard" ? "thinking-prefix"
      : binding.scenario === "quietRuntime" || isQueueScenario(binding.scenario) || seeded?.gate === "before-final" ? "held" : "prefix";
    if (!this.has(sessionId, request, ready)
      || this.has(sessionId, request, "aborted") || this.has(sessionId, request, "error")
      || this.has(sessionId, request, gate === "tool" ? "sdk-tool-end" : "done")) throw new Error("Gate is early or retired");
    this.write(`${sessionId}.${request}.${gate}.release.json`, { version: 1, nonce: this.nonce, ordinal: request, marker: gate });
  }
  async waitGate(sessionId: string, request: number, gate: Gate, signal?: AbortSignal): Promise<void> {
    const observation = beginWaitObservation(this, { kind: gate, label: gate, sessionId, request, listener: signal !== undefined });
    try {
      gateKey(gate);
      this.assertGatePhase(sessionId, request, gate, "wait");
      const key = `${sessionKey(sessionId)}.${this.requestOrdinal(sessionId, request)}.${gate}.release.json`;
      await this.wait(() => {
        if (!existsSync(this.path(key))) return false;
        const value = this.read(key);
        if (!object(value) || value.version !== 1 || value.nonce !== this.nonce || value.ordinal !== request || value.marker !== gate) throw new Error("Invalid gate release");
        return true;
      }, signal, observation, gate === "model" && request === 1 && this.binding(sessionId).scenario === "quietRuntime"
        && existsSync(this.path("quiet-elapsed.json")) ? (() => {
          assertQuietElapsedPlan(this.read("quiet-elapsed.json"), this.nonce, sessionId);
          if (this.binding(sessionId).role !== "current") throw new Error("Quiet elapsed hold requires current role");
          return "quietElapsed" as const;
        })() : "standard");
    } catch (error) { recordWaitObservation(observation, { point: "setup", stage: "failed" }); throw error; }
  }
  async waitMarker(sessionId: string, request: number, marker: Marker, signal?: AbortSignal): Promise<void> {
    const observation = beginWaitObservation(this, { kind: "marker", label: marker, sessionId, request, listener: signal !== undefined });
    try { await this.wait(() => this.has(sessionId, request, marker), signal, observation, "standard", request === 4 && marker === "done" ? { sessionId, request: 4, marker: "done" } : undefined); }
    catch (error) { recordWaitObservation(observation, { point: "setup", stage: "failed" }); throw error; }
  }
  private wait(check: () => boolean, signal?: AbortSignal, observation?: object, profile: "standard" | "quietElapsed" = "standard", failureTuple?: Readonly<{ sessionId: string; request: 4; marker: "done" }>): Promise<void> {
    checkSignal(signal); recordWaitObservation(observation, { point: "setup", stage: "signal-checked" });
    this.assertRoot(); recordWaitObservation(observation, { point: "setup", stage: "root-checked" });
    const initialMonotonic = performance.now(); const initialWall = Date.now(); const remaining = this.remaining(profile === "quietElapsed" ? quietElapsedPlan.hold : 15_000, initialWall);
    recordWaitObservation(observation, { point: "setup", stage: "prechecked" });
    const controlDeadline = this.deadline;
    const pending = new Promise<void>((resolve, reject) => {
      const progress = createScriptedPredicateWait({ remaining, controlDeadline, initialMonotonic, predicate: check, signal, resolve, reject, observation });
      try {
        const timer = setInterval(() => {
          if (!progress.isClaimed()) progress.inspect("poll", { monotonic: performance.now(), wall: Date.now() });
        }, 20); // Fixed progress sampling, not a model/test retry or configurable latency guarantee.
        progress.allocated(1, () => clearInterval(timer)); recordWaitObservation(observation, { point: "setup", stage: "progress" });
        const deadline = setTimeout(progress.expire, remaining); progress.allocated(0, () => clearTimeout(deadline));
        recordWaitObservation(observation, { point: "setup", stage: "timed" });
        if (signal) {
          progress.allocated(2, () => signal.removeEventListener("abort", progress.abort)); // Includes uncertain partial listener attachment.
          signal.addEventListener("abort", progress.abort, { once: true });
        }
        recordWaitObservation(observation, { point: "setup", stage: "listening" });
        progress.inspect("initial", { monotonic: performance.now(), wall: Date.now() });
      } catch (error) { progress.setupFailed(error); } // Cancel every allocated slot; preserve original setup cause.
    });
    if (!failureTuple || profile !== "standard") return pending;
    return pending.catch(original => {
      let failureWall: number; let failureMonotonic: number;
      try { failureWall = Date.now(); failureMonotonic = performance.now(); } catch { throw original; }
      throw scriptedWaitFailureContext(original, { ...failureTuple, allocationMode: "standard-min15000-global", capturedR: remaining,
        initialGlobalRemaining: controlDeadline - initialWall, controlDeadline, initialWall, initialMonotonic, failureWall, failureMonotonic });
    });
  }
}
