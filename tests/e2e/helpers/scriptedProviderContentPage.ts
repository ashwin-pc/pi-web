import { type Page } from "@playwright/test";
import {
  isCommandInputScenario,
  type CommandInputScenario,
} from "../../fixtures/scriptedProviderCommandInput.js";
import {
  quoteAttachments,
  quotePlans,
  type Binding,
  type QuoteScenario,
} from "../../fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp, record } from "../../fixtures/scriptedProviderHostApp.js";
import {
  isMarkdownScenario,
  type MarkdownScenario,
} from "../../fixtures/scriptedProviderMarkdown.js";
import { ScriptedProviderPage } from "./scriptedProviderPage.js";
export async function openCommandInput(
  app: ScriptedProviderHostApp,
  page: Page,
  scenario: CommandInputScenario,
): Promise<{
  owner: ScriptedProviderPage;
  binding: Binding;
  drainAndVerify(): Promise<void>;
}> {
  if (!isCommandInputScenario(scenario)) throw new Error("Unknown finite command-input profile");
  const settings =
    scenario === "whitespaceReload" || scenario === "whitespaceShell" ? "markdown" : "reset-only";

  const owner = await ScriptedProviderPage.openWith(app, page, settings, async () => ({
    binding: await app.prepareCommandInput(scenario),
  }));
  return {
    owner,
    binding: owner.binding,
    drainAndVerify: () => app.commandInputDrain(owner.binding),
  };
}
export async function openMarkdown(
  app: ScriptedProviderHostApp,
  page: Page,
  scenario: MarkdownScenario,
): Promise<ScriptedProviderPage> {
  if (!isMarkdownScenario(scenario)) throw new Error("Unknown finite rich Markdown profile");
  return ScriptedProviderPage.openWith(app, page, "reset-only", async () => ({
    binding: await app.prepareMarkdown(scenario),
  }));
}
export async function openQuotes(
  app: ScriptedProviderHostApp,
  page: Page,
  profile: QuoteScenario,
): Promise<{
  owner: ScriptedProviderPage;
  binding: Binding;
  seedAssistantEntryId: string;
  drainAndVerify(): Promise<void>;
}> {
  let seedAssistantEntryId = "";
  let drain: (() => Promise<void>) | undefined;
  const owner = await ScriptedProviderPage.openWith(app, page, "quotes", async () => {
    const prepared = await app.prepareQuotes(profile);
    seedAssistantEntryId = prepared.seedAssistantEntryId;
    return {
      binding: prepared.binding,
      beforeNavigate: async (current: ScriptedProviderPage) => {
        drain = await observeQuotes(current, profile);
      },
    };
  });
  return Object.freeze({
    owner,
    binding: owner.binding,
    seedAssistantEntryId,
    drainAndVerify: async () => {
      if (!drain) throw new Error("Quote observation not installed");
      await drain();
    },
  });
}
export async function observeQuotes(
  owner: ScriptedProviderPage,
  profile: QuoteScenario,
): Promise<() => Promise<void>> {
  // Capture pointerup selection read-only, before the app's bubbling
  // handler wraps ranges. No event injection, focus/DOM mutation or body await.
  await owner.page.addInitScript(() => {
    const state: {
      selections: Array<{
        sessionId: string | null;
        sourceMessageId: string;
        startOffset: number;
        endOffset: number;
        quote: string;
        bodyText: string;
      }>;
      invalid: boolean;
    } = { selections: [], invalid: false };
    (globalThis as unknown as { __scriptedQuoteCapture: typeof state }).__scriptedQuoteCapture =
      state;
    document.addEventListener(
      "pointerup",
      (event) => {
        try {
          if (
            !(event.target instanceof Element) ||
            event.target.closest("[data-quote-reply-ui]") ||
            !event.target.closest(".message.assistant > .body")
          )
            return;
          const selection = getSelection();
          if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
          const range = selection.getRangeAt(0);
          if (
            range.startContainer.nodeType !== Node.TEXT_NODE ||
            range.endContainer.nodeType !== Node.TEXT_NODE
          )
            return;
          const body = range.startContainer.parentElement?.closest<HTMLElement>(
            ".message.assistant > .body",
          );
          if (
            !body ||
            body !== range.endContainer.parentElement?.closest(".message.assistant > .body")
          )
            return;
          const sourceMessageId = body.closest<HTMLElement>(".message.assistant")?.dataset.entryId;
          if (
            !sourceMessageId ||
            !Array.from(range.getClientRects()).some((rect) => rect.width && rect.height)
          ) {
            state.invalid = true;
            return;
          }
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          let bodyText = "";
          let startOffset = -1;
          let endOffset = -1;
          while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            if (node.parentElement?.closest("[data-quote-reply-ui]")) continue;
            if (node === range.startContainer) startOffset = bodyText.length + range.startOffset;
            if (node === range.endContainer) endOffset = bodyText.length + range.endOffset;
            bodyText += node.data;
          }
          const item = {
            sessionId: new URL(location.href).searchParams.get("sessionId"),
            sourceMessageId,
            startOffset,
            endOffset,
            quote: selection.toString().replace(/\s+/g, " ").trim(),
            bodyText,
          };
          if (
            !state.selections.some(
              (old) =>
                old.sourceMessageId === item.sourceMessageId &&
                old.startOffset === item.startOffset &&
                old.endOffset === item.endOffset,
            )
          ) {
            if (state.selections.length >= 2 || bodyText.length > 16384) state.invalid = true;
            else state.selections.push(item);
          }
        } catch {
          state.invalid = true;
        }
      },
      true,
    );
  });
  const wires: Array<{ message: string; attachments: unknown }> = [];
  const pending = new Set<Promise<void>>();
  await owner.page.route(`${owner.app.origin}/api/prompt`, async (route) => {
    let finish!: () => void;
    const observation = new Promise<void>((resolve) => {
      finish = resolve;
    });
    pending.add(observation); // Register synchronously, before any capture/metadata await.
    try {
      try {
        const request = route.request();
        const payload = record(request.postDataJSON());
        if (
          request.method() !== "POST" ||
          payload.sessionId !== owner.binding.sessionId ||
          typeof payload.message !== "string"
        )
          throw new Error("Foreign quote request");
        const attachments = payload.attachments;
        if (Array.isArray(attachments) && attachments.length) {
          const captured = await owner.page.evaluate(
            () =>
              (
                globalThis as unknown as {
                  __scriptedQuoteCapture: { selections: unknown[]; invalid: boolean };
                }
              ).__scriptedQuoteCapture,
          );
          if (!captured || captured.invalid)
            throw new Error("Original quote selection unavailable");
          await owner.app.prepareQuoteSubmission(owner.binding, captured.selections);
          const expected = quoteAttachments(
            profile,
            owner.binding.sessionId,
            owner.app.control.quoteSources(owner.binding.sessionId),
            owner.app.control.quoteSelections(owner.binding.sessionId),
          );
          if (
            payload.message !== quotePlans[profile].wireMessage ||
            JSON.stringify(attachments) !== JSON.stringify(expected)
          )
            throw new Error("Outgoing quote wire metadata mismatch");
        } else if (
          profile !== "quotePairs" ||
          wires.length !== 0 ||
          payload.message !== "Create another response"
        )
          throw new Error("Unexpected plain quote request");
        if (wires.length >= quotePlans[profile].requests - 1)
          throw new Error("Repeated quote submission");
        wires.push({ message: payload.message, attachments });
      } catch {
        owner.recordFailure(new Error("Owned quote request/selection observation failed"));
      }
      // Observation only: NEVER fulfill/replace/abort the actual normal request.
      try {
        await route.continue();
      } catch (error) {
        owner.recordFailure(new Error("Owned quote request continuation failed"));
        throw error;
      }
    } finally {
      // Capture/continuation failures are sticky before this work can be retired.
      pending.delete(observation);
      finish();
    }
  });
  return async () => {
    // Called after the original UI oracles. Join only work already started;
    // never poll for another request or manufacture an extra timing window.
    const started = [...pending];
    if (started.length) await Promise.all(started);
    if (owner.failures.length || wires.length !== quotePlans[profile].requests - 1) {
      throw new Error(
        `Quote wire observation incomplete: failures=${owner.failures.length}, wires=${wires.length}, pending=${pending.size}`,
      );
    }
    await owner.app.quoteDrain(owner.binding);
  };
}
