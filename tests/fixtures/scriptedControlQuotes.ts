import { existsSync } from "node:fs";
import {
  QuoteSelection,
  QuoteSource,
  assertQuoteInput,
  isQuoteScenario,
  object,
  quoteAttachments,
  quotePlans,
} from "./scriptedProviderPlans.js";

import type { ScriptedControl } from "./scriptedProviderControl.js";
export class ScriptedControlQuotes {
  constructor(private readonly control: ScriptedControl) {}
  quoteSources(sessionId: string): readonly QuoteSource[] {
    const binding = this.control.binding(sessionId);
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    return Object.freeze(
      quotePlans[binding.scenario].questions.map((_, index) => {
        const value = this.control.read(`${sessionId}.quote-source-${index + 1}.json`);
        if (
          !object(value) ||
          value.version !== 1 ||
          value.nonce !== this.control.nonce ||
          value.sessionId !== sessionId ||
          value.request !== index + 1 ||
          typeof value.entryId !== "string" ||
          !/^[a-zA-Z0-9-]{1,128}$/.test(value.entryId)
        )
          throw new Error("Invalid quote source receipt");
        return Object.freeze({ request: index + 1, entryId: value.entryId });
      }),
    );
  }
  recordQuoteSource(sessionId: string, request: number, entryId: string): void {
    const binding = this.control.binding(sessionId);
    if (
      !isQuoteScenario(binding.scenario) ||
      (request !== 1 && !(binding.scenario === "quotePairs" && request === 2)) ||
      !/^[a-zA-Z0-9-]{1,128}$/.test(entryId) ||
      !this.control.has(sessionId, request, "done") ||
      this.control.has(sessionId, request, "error") ||
      this.control.has(sessionId, request, "aborted")
    )
      throw new Error("Uncompleted quote source authority");
    const key = `${sessionId}.quote-source-${request}.json`;
    if (existsSync(this.control.path(key))) {
      const value = this.control.read(key);
      if (
        !object(value) ||
        value.version !== 1 ||
        value.nonce !== this.control.nonce ||
        value.sessionId !== sessionId ||
        value.request !== request ||
        value.entryId !== entryId
      )
        throw new Error("Quote source changed");
      return;
    }
    this.control.write(key, { version: 1, nonce: this.control.nonce, sessionId, request, entryId });
  }
  recordQuoteSelections(sessionId: string, selections: readonly QuoteSelection[]): void {
    const binding = this.control.binding(sessionId);
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    quoteAttachments(binding.scenario, sessionId, this.quoteSources(sessionId), selections);
    for (const [index, selected] of selections.entries())
      this.control.write(`${sessionId}.quote-selection-${index + 1}.json`, {
        version: 1,
        nonce: this.control.nonce,
        sessionId,
        sequence: index + 1,
        sourceMessageId: selected.sourceMessageId,
        startOffset: selected.startOffset,
        endOffset: selected.endOffset,
        quote: selected.quote,
      });
  }
  quoteSelections(sessionId: string): readonly QuoteSelection[] {
    const binding = this.control.binding(sessionId);
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const selections = quotePlans[binding.scenario].questions.map((_, index) => {
      const value = this.control.read(`${sessionId}.quote-selection-${index + 1}.json`);
      if (
        !object(value) ||
        value.version !== 1 ||
        value.nonce !== this.control.nonce ||
        value.sessionId !== sessionId ||
        value.sequence !== index + 1 ||
        typeof value.sourceMessageId !== "string" ||
        typeof value.startOffset !== "number" ||
        typeof value.endOffset !== "number" ||
        typeof value.quote !== "string"
      )
        throw new Error("Invalid quote selection receipt");
      return Object.freeze({
        sessionId,
        sourceMessageId: value.sourceMessageId,
        startOffset: value.startOffset,
        endOffset: value.endOffset,
        quote: value.quote,
      });
    });
    quoteAttachments(binding.scenario, sessionId, this.quoteSources(sessionId), selections);
    return Object.freeze(selections);
  }
  admitQuotedInput(sessionId: string, text: string): void {
    const binding = this.control.binding(sessionId);
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const maximum = quotePlans[binding.scenario].requests;
    const request = !this.control.has(sessionId, 1, "input")
      ? 1
      : binding.scenario === "quotePairs" && !this.control.has(sessionId, 2, "input")
        ? 2
        : maximum;
    if (
      this.control.has(sessionId, request, "input") ||
      (request > 1 &&
        (!this.control.has(sessionId, request - 1, "done") ||
          this.control.has(sessionId, request - 1, "error") ||
          this.control.has(sessionId, request - 1, "aborted")))
    )
      throw new Error("Quote input is duplicate or history incomplete");
    const expected = this.control.expectedInput(sessionId, request);
    if (request === maximum) {
      assertQuoteInput(
        text,
        binding.scenario,
        sessionId,
        this.quoteSources(sessionId),
        this.quoteSelections(sessionId),
      );
      this.control.write(`${sessionId}.quote-input-${request}.json`, {
        version: 1,
        nonce: this.control.nonce,
        sessionId,
        request,
        text,
      });
    } else if (text !== expected) throw new Error("Unexpected finite quote prompt");
    this.control.mark(sessionId, request, "input");
  }
}
