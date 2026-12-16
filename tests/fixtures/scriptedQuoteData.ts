import {
  attachmentFence,
  serializeAttachmentMarkup,
  type QuoteReplyMessageAttachment,
} from "../../server/shared/attachments.js";
import { object } from "./scriptedControlTypes.js";
export const quotePlans = Object.freeze({
  quoteEditor: Object.freeze({
    requests: 2 as const,
    instruction: "Please review the submitted comments.",
    wireMessage: "",
    questions: Object.freeze(["Short again"]),
  }),
  quoteCollapsed: Object.freeze({
    requests: 2 as const,
    instruction: "Please review the submitted comments.",
    wireMessage: "",
    questions: Object.freeze(["Explain this attachment support"]),
  }),
  quotePairs: Object.freeze({
    requests: 3 as const,
    instruction: "Keep the answer concise.",
    wireMessage: "Keep the answer concise.",
    questions: Object.freeze(["How should this behave on mobile?", "What should happen next?"]),
  }),
});
export type QuoteScenario = keyof typeof quotePlans;
export function isQuoteScenario(value: unknown): value is QuoteScenario {
  return typeof value === "string" && Object.hasOwn(quotePlans, value);
}
export interface QuoteSelection {
  readonly sessionId: string;
  readonly sourceMessageId: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quote: string;
}
export interface QuoteSource {
  readonly request: number;
  readonly entryId: string;
}
export interface QuoteSourceReceipt extends QuoteSource {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
}
export interface QuoteSelectionReceipt extends QuoteSelection {
  readonly version: 1;
  readonly nonce: string;
  readonly sequence: number;
}
export interface QuoteInputReceipt {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly request: number;
  readonly text: string;
}
export function quoteAttachments(
  scenario: QuoteScenario,
  sessionId: string,
  sources: readonly QuoteSource[],
  selections: readonly QuoteSelection[],
): readonly QuoteReplyMessageAttachment[] {
  const plan = quotePlans[scenario];
  if (sources.length !== plan.questions.length || selections.length !== plan.questions.length)
    throw new Error("Incomplete finite quote authorities");
  return Object.freeze(
    plan.questions.map((question, index) => {
      const source = sources[index]!;
      const selected = selections[index]!;
      const quote = index === 0 ? "Image attachment support" : "Mock response";
      if (
        source.request !== index + 1 ||
        !/^[a-zA-Z0-9-]{1,128}$/.test(source.entryId) ||
        (index > 0 && source.entryId === sources[0]!.entryId) ||
        selected.sessionId !== sessionId ||
        selected.sourceMessageId !== source.entryId ||
        selected.quote !== quote ||
        !Number.isSafeInteger(selected.startOffset) ||
        selected.startOffset < 0 ||
        !Number.isSafeInteger(selected.endOffset) ||
        selected.endOffset - selected.startOffset !== quote.length
      )
        throw new Error("Invalid finite quote source/range");
      return {
        type: "quote-reply" as const,
        id: `quote-reply-${index + 1}`,
        label: `Excerpt ${index + 1}`,
        quote,
        question,
        source: {
          messageId: source.entryId,
          startOffset: selected.startOffset,
          endOffset: selected.endOffset,
        },
      };
    }),
  );
}
export function quoteInputText(
  scenario: QuoteScenario,
  sessionId: string,
  sources: readonly QuoteSource[],
  selections: readonly QuoteSelection[],
): string {
  return serializeAttachmentMarkup(quotePlans[scenario].instruction, [
    ...quoteAttachments(scenario, sessionId, sources, selections),
  ]);
}
export function assertQuoteInput(
  text: string,
  scenario: QuoteScenario,
  sessionId: string,
  sources: readonly QuoteSource[],
  selections: readonly QuoteSelection[],
): void {
  const prefix = `${quotePlans[scenario].instruction}\n\n${attachmentFence}\n`;
  if (text.length > 4096 || !text.startsWith(prefix) || !text.endsWith("\n~~~"))
    throw new Error("Invalid finite quote input fence");
  const parsed: unknown = JSON.parse(text.slice(prefix.length, -4));
  if (
    !object(parsed) ||
    parsed.version !== 2 ||
    !Array.isArray(parsed.attachments) ||
    JSON.stringify(parsed) !==
      JSON.stringify({
        version: 2,
        attachments: quoteAttachments(scenario, sessionId, sources, selections),
      }) ||
    text !== quoteInputText(scenario, sessionId, sources, selections)
  )
    throw new Error("Invalid finite quote attachment metadata");
}
export function quoteSelectionFromSnapshot(
  scenario: QuoteScenario,
  index: number,
  sessionId: string,
  entryId: string,
  value: unknown,
): QuoteSelection {
  const quote = index === 0 ? "Image attachment support" : "Mock response";
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= quotePlans[scenario].questions.length ||
    !object(value) ||
    value.sessionId !== sessionId ||
    value.sourceMessageId !== entryId ||
    value.quote !== quote ||
    typeof value.bodyText !== "string" ||
    value.bodyText.length > 16384 ||
    typeof value.startOffset !== "number" ||
    typeof value.endOffset !== "number" ||
    !Number.isSafeInteger(value.startOffset) ||
    !Number.isSafeInteger(value.endOffset) ||
    value.startOffset < 0 ||
    value.endOffset - value.startOffset !== quote.length ||
    value.bodyText.slice(value.startOffset, value.endOffset) !== quote
  )
    throw new Error("Original UTF16 quote selection does not match actual source");
  return Object.freeze({
    sessionId,
    sourceMessageId: entryId,
    quote,
    startOffset: value.startOffset,
    endOffset: value.endOffset,
  });
}
