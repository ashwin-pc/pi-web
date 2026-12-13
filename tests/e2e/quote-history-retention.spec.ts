import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import type { MessageDto } from "../../server/session/dto.js";

type IdentityResult = {
  paragraph: boolean; text: boolean; range: boolean; selection: string;
  mark: boolean; pin: boolean; editor: boolean; oldConnected: boolean;
  marks: number; pins: number; editors: number; question: string | undefined;
};
type Harness = {
  refresh(sessionId?: string): Promise<void>;
  remember(quote?: boolean, identityOnly?: boolean): void;
  inspect(): IdentityResult;
  submit(): MessageDto;
  stream(): void;
  quoteAcrossArtifacts(): void;
  diagnostics(): unknown;
  changeStoredQuote(kind: "text" | "offset"): void;
  optimisticPrepareAndRender(): void;
  commitPrepared(): void;
  hasDrafts(): boolean;
};

declare global {
  interface Window { __quoteHistory: Harness }
}

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== "failed" || testInfo.title !== "artifact-spanning quote fallback preserves the live frame without stacking structural wrappers") return;
  // Failure-only, read-only inspection of this synthetic component fixture.
  // No restoration, selection mutation, retries, or extra pre-oracle waits.
  let diagnostic: unknown;
  try {
    diagnostic = await page.evaluate(() => window.__quoteHistory.diagnostics());
  } catch (error) {
    diagnostic = { diagnosticError: String(error).slice(0, 2000) };
  }
  await testInfo.attach("artifact-spanning-failure-diagnostic", {
    body: Buffer.from(JSON.stringify(diagnostic, null, 2)), contentType: "application/json",
  });
});

const answer = "Historical answer remains selectable.";
const user: MessageDto = { role: "user", entryId: "u1", text: "Explain retention." };
function assistant(entryId = "a1", text = answer, parentEntryId = "u1"): MessageDto {
  return {
    role: "assistant", entryId, parentEntryId, text, isError: false,
    raw: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop",
      api: "openai-responses", provider: "openai", model: "fixture", timestamp: 1 },
  };
}
const initial = [user, assistant()];
const appended: MessageDto[] = [...initial, { role: "user", entryId: "u2", parentEntryId: "a1", text: "Next question." }, assistant("a2", "A second answer.", "u2")];

// This bounded component fixture owns only domain DTO responses. It loads the real
// renderer, transcript reconciler, quote controller and draft store into a native
// browser document, without an app/SDK session or a substitute DOM/history runtime.
async function mount(page: Page, snapshots: MessageDto[][], draft = false) {
  let responseIndex = 0;
  await page.route("**/quote-history-component", route => route.fulfill({
    contentType: "text/html", body: "<!doctype html><html><body></body></html>",
  }));
  await page.route("**/api/messages?*", async route => {
    const messages = snapshots[responseIndex++];
    if (!messages) throw new Error("Unexpected extra transcript fetch");
    await route.fulfill({ json: { messages } });
  });
  await page.route(/\/api\/(?:artifacts|session-artifacts\/[^/]+)\/history\.html(?:\?.*)?$/, route => route.fulfill({
    contentType: "text/html", body: "<!doctype html><p>Real artifact preview</p>",
  }));
  await page.goto("/quote-history-component");
  const bundle = await build({
    // Validator may supply an isolated, read-only baseline source snapshot. This
    // changes component compile input only; routes and public APIs stay identical.
    stdin: { resolveDir: process.env.PI_WEB_COMPONENT_SOURCE_ROOT || process.cwd(), sourcefile: "quote-history-component.ts", loader: "ts", contents: `
      import { createMessageList } from './src/messages/messageList.ts';
      import { createMarkdownRenderer } from './src/markdown/render.ts';
      import { createQuoteReplies } from './src/quotes/quoteReplies.ts';
      import { createSessionDraftStore } from './src/drafts/sessionDraftStore.ts';
      const messagesEl = document.createElement('div');
      messagesEl.id = 'component-messages';
      const composerEl = document.createElement('form');
      composerEl.innerHTML = '<textarea aria-label="Composer"></textarea>';
      document.body.append(messagesEl, composerEl);
      let sessionId = 'history-one';
      const storage = new Map();
      const drafts = createSessionDraftStore({ getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) });
      if (${draft}) drafts.update(sessionId, { quoteReplies: [{ id: 1, quote: 'Historical answer',
        question: 'Original question', sourceMessageId: 'a1', startOffset: 0, endOffset: 17 }] }, true);
      const quotes = createQuoteReplies({ messagesEl, composerEl, getSessionId: () => sessionId, drafts, onChange() {} });
      const markdown = createMarkdownRenderer(messagesEl, body => quotes.restoreSubmittedReferences(body));
      const list = createMessageList({ messagesEl, markdown, quoteReplies: quotes, getSessionId: () => sessionId });
      let saved;
      let preparedSubmission;
      let quoteSelectionSnapshot;
      let postExtractionSnapshot;
      const normalized = value => value.replace(/\\s+/g, ' ').trim();
      const bounded = value => String(value ?? '').slice(0, 4000);
      const textOffset = (root, target, targetOffset) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let offset = 0;
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement?.closest('[data-quote-reply-ui]')) continue;
          if (node === target) return offset + targetOffset;
          offset += node.data.length;
        }
        return offset;
      };
      const nodePath = node => {
        const result = [];
        for (let current = node; current && current !== messagesEl && result.length < 16; current = current.parentNode)
          result.push({ tag: current.nodeType === Node.TEXT_NODE ? '#text' : current.nodeName,
            index: current.parentNode ? [...current.parentNode.childNodes].indexOf(current) : -1 });
        return result;
      };
      const textRange = (root, startOffset, endOffset) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let offset = 0, start, end;
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement?.closest('[data-quote-reply-ui]')) continue;
          const next = offset + node.data.length;
          if (!start && startOffset >= offset && startOffset < next) start = { node, offset: startOffset - offset };
          if (endOffset >= offset && endOffset <= next) { end = { node, offset: endOffset - offset }; break; }
          offset = next;
        }
        if (!start || !end) return undefined;
        const range = document.createRange(); range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
        return range;
      };
      const boundaryPaths = range => range ? {
        start: nodePath(range.startContainer), startOffset: range.startOffset,
        end: nodePath(range.endContainer), endOffset: range.endOffset
      } : null;
      window.__quoteHistory = {
        async refresh(nextSession = sessionId) {
          if (quoteSelectionSnapshot && !postExtractionSnapshot) {
            const body = messagesEl.querySelector('.message.assistant[data-entry-id="a1"] > .body');
            const nodes = [];
            if (body) {
              const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
              let offset = 0;
              while (walker.nextNode()) {
                const node = walker.currentNode;
                if (node.parentElement?.closest('[data-quote-reply-ui]')) continue;
                if (nodes.length < 16) nodes.push({ text: bounded(node.data), length: node.data.length,
                  start: offset, end: offset + node.data.length, path: nodePath(node) });
                offset += node.data.length;
              }
            }
            postExtractionSnapshot = { nodes, bodyText: body?.textContent?.slice(0,8000),
              drafts: drafts.get(sessionId).quoteReplies.slice(0,4).map(draft => ({ id: draft.id,
                sourceMessageId: draft.sourceMessageId, startOffset: draft.startOffset, endOffset: draft.endOffset,
                quote: bounded(draft.quote), boundaryPaths: body ? boundaryPaths(textRange(body, draft.startOffset, draft.endOffset)) : null })) };
          }
          sessionId = nextSession;
          await list.refreshMessages({ sessionId, headers: () => ({}), addToolHistoryCard() {},
            addPendingToolCard() {}, addRuntimeErrorCard: () => document.createElement('div'), clearActiveToolCards() {} });
        },
        remember(quote = false, identityOnly = false) {
          const paragraph = messagesEl.querySelector('.message.assistant .body p');
          const text = paragraph.firstChild;
          const range = identityOnly ? undefined : document.createRange();
          if (!quote && !identityOnly) {
            range.setStart(text, 0); range.setEnd(text, 17);
            const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
          }
          const editor = document.querySelector('.quoteFootnote textarea');
          if (quote && editor) {
            editor.value = 'Still editing this question'; editor.dispatchEvent(new Event('input', { bubbles: true }));
          }
          saved = { paragraph, text, range, mark: messagesEl.querySelector('.quoteReplyMark'),
            pin: document.querySelector('.quoteReplyPin'), editor };
        },
        inspect() {
          const paragraph = messagesEl.querySelector('.message.assistant .body p');
          return { paragraph: saved.paragraph === paragraph, text: saved.text === paragraph?.firstChild,
            range: getSelection().rangeCount === 1 && getSelection().getRangeAt(0) === saved.range && saved.range.startContainer === saved.text,
            selection: getSelection().toString(), oldConnected: saved.paragraph.isConnected,
            mark: saved.mark !== null && saved.mark === messagesEl.querySelector('.quoteReplyMark'),
            pin: saved.pin !== null && saved.pin === document.querySelector('.quoteReplyPin'),
            editor: saved.editor !== null && saved.editor === document.querySelector('.quoteFootnote textarea'),
            marks: messagesEl.querySelectorAll('.quoteReplyMark').length,
            pins: document.querySelectorAll('.quoteReplyPin').length,
            editors: document.querySelectorAll('.quoteFootnote textarea').length,
            question: document.querySelector('.quoteFootnote textarea')?.value };
        },
        submit() {
          const submission = quotes.prepareSubmission('Follow up');
          if (!submission) throw new Error('Missing draft submission');
          quotes.commitSubmission(submission);
          return { role: 'user', entryId: 'u2', parentEntryId: 'a1', text: submission.message, attachments: submission.attachments };
        },
        stream() { list.startStreamingText(); list.appendStreamingDelta('Unidentified live prose.'); list.endStreamingText(); },
        quoteAcrossArtifacts() {
          const titles = messagesEl.querySelectorAll('.artifactPreviewTitle');
          if (titles.length !== 2 || !(titles[0].firstChild instanceof Text) || !(titles[1].firstChild instanceof Text))
            throw new Error('Expected two real artifact title Text nodes');
          const range = document.createRange();
          range.setStart(titles[0].firstChild, 0);
          range.setEnd(titles[1].firstChild, titles[1].firstChild.length);
          const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
          if (!quotes.hasReplyableSelection()) throw new Error('Artifact-spanning native selection is not replyable');
          const body = titles[0].closest('.message.assistant > .body');
          quoteSelectionSnapshot = {
            selectionText: bounded(selection.toString()), rangeText: bounded(range.toString()),
            normalizedSelection: bounded(normalized(selection.toString())), normalizedRange: bounded(normalized(range.toString())),
            startOffset: textOffset(body, range.startContainer, range.startOffset),
            endOffset: textOffset(body, range.endContainer, range.endOffset),
            selectionEqualsRange: normalized(selection.toString()) === normalized(range.toString())
          };
          quotes.replyToSelection();
        },
        optimisticPrepareAndRender() {
          preparedSubmission = quotes.prepareSubmission('Optimistic follow up');
          if (!preparedSubmission) throw new Error('Missing prepared draft submission');
          list.addMessage('user', preparedSubmission.message, '', preparedSubmission.attachments);
        },
        commitPrepared() {
          if (!preparedSubmission) throw new Error('Missing prepared submission to commit');
          quotes.commitSubmission(preparedSubmission);
        },
        hasDrafts() { return quotes.hasDrafts(); },
        changeStoredQuote(kind) {
          const current = drafts.get(sessionId).quoteReplies;
          if (current.length !== 1) throw new Error('Expected exactly one saved quote anchor');
          drafts.update(sessionId, { quoteReplies: current.map(draft => kind === 'text'
            ? { ...draft, quote: 'Absent synthetic quote anchor never present in this document.' }
            : { ...draft, startOffset: draft.startOffset + 1, endOffset: draft.endOffset + 1 }) }, true);
        },
        diagnostics() {
          const body = messagesEl.querySelector('.message.assistant[data-entry-id="a1"] > .body');
          const wrappers = body ? [...body.querySelectorAll('.quoteReplyMark, .quoteReplyUnmarked')].slice(0, 16) : [];
          const frame = messagesEl.querySelector('.artifactPreview iframe');
          const records = drafts.get(sessionId).quoteReplies.slice(0, 4).map(draft => {
            let reconstructed;
            if (body) {
              const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
              let offset = 0, start, end;
              while (walker.nextNode()) {
                const node = walker.currentNode;
                if (node.parentElement?.closest('[data-quote-reply-ui]')) continue;
                const next = offset + node.data.length;
                if (!start && draft.startOffset >= offset && draft.startOffset < next)
                  start = { node, offset: draft.startOffset - offset };
                if (draft.endOffset >= offset && draft.endOffset <= next) {
                  end = { node, offset: draft.endOffset - offset }; break;
                }
                offset = next;
              }
              if (start && end) {
                reconstructed = document.createRange();
                reconstructed.setStart(start.node, start.offset); reconstructed.setEnd(end.node, end.offset);
              }
            }
            return { id: draft.id, sourceMessageId: draft.sourceMessageId, startOffset: draft.startOffset,
              endOffset: draft.endOffset, quote: bounded(draft.quote), quoteLength: draft.quote.length,
              sourceMatches: body?.closest('.message')?.dataset.entryId === draft.sourceMessageId,
              rangeText: reconstructed ? bounded(reconstructed.toString()) : null,
              normalizedRangeText: reconstructed ? bounded(normalized(reconstructed.toString())) : null,
              rangeEqualsQuote: reconstructed ? normalized(reconstructed.toString()) === normalized(draft.quote) : null,
              wrappers: wrappers.map(wrapper => {
                const range = document.createRange(); range.selectNodeContents(wrapper);
                const wrapperTextRange = textRange(wrapper, 0, wrapper.textContent.length);
                return { className: wrapper.className, role: wrapper.getAttribute('role'),
                  attachmentId: wrapper.getAttribute('data-quote-attachment-id'), reference: wrapper.getAttribute('data-quote-reference'),
                  text: bounded(wrapper.textContent), innerText: bounded(wrapper.innerText), textLength: wrapper.textContent.length,
                  rangeText: bounded(range.toString()), rangeEqualsQuote: normalized(range.toString()) === normalized(draft.quote),
                  innerTextEqualsQuote: normalized(wrapper.innerText) === normalized(draft.quote),
                  selectNodeContentsStartComparison: reconstructed ? reconstructed.compareBoundaryPoints(Range.START_TO_START, range) : null,
                  selectNodeContentsEndComparison: reconstructed ? reconstructed.compareBoundaryPoints(Range.END_TO_END, range) : null,
                  productionTextRangeStartComparison: reconstructed && wrapperTextRange ? reconstructed.compareBoundaryPoints(Range.START_TO_START, wrapperTextRange) : null,
                  productionTextRangeEndComparison: reconstructed && wrapperTextRange ? reconstructed.compareBoundaryPoints(Range.END_TO_END, wrapperTextRange) : null,
                  productionTextRangeText: wrapperTextRange ? bounded(wrapperTextRange.toString()) : null,
                  productionTextRangeBoundaryPaths: boundaryPaths(wrapperTextRange),
                  reconstructedBoundaryPaths: boundaryPaths(reconstructed),
                  containsFrame: !!frame && wrapper.contains(frame),
                  liveOwners: [...wrapper.querySelectorAll('.artifactPreview, iframe, canvas, video, audio')].slice(0,16)
                    .map(owner => ({ tag: owner.tagName, connected: owner.isConnected,
                      intersectsRange: reconstructed ? reconstructed.intersectsNode(owner) : null,
                      startRelation: reconstructed ? reconstructed.comparePoint(owner, 0) : null,
                      endRelation: reconstructed ? reconstructed.comparePoint(owner, owner.childNodes.length) : null }))
                };
              }) };
          });
          return { quoteSelectionSnapshot, postExtractionSnapshot, sessionId, bodyPresent: !!body,
            bodyText: body?.textContent?.slice(0, 8000), bodyInnerText: body?.innerText?.slice(0, 8000),
            bodyTextLength: body?.textContent?.length, marks: messagesEl.querySelectorAll('.quoteReplyMark').length,
            neutral: messagesEl.querySelectorAll('.quoteReplyUnmarked').length, pins: document.querySelectorAll('.quoteReplyPin').length,
            frameConnected: frame?.isConnected, sameFrameWindow: !!frame && frame.contentWindow === frame.__initialWindow,
            records };
        }
      };
    ` },
    bundle: true, write: false, format: "iife", platform: "browser",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return { consumed: () => responseIndex };
}

test("authoritative append refresh preserves paragraph, Text and native selection Range", async ({ page }, testInfo) => {
  const fixture = await mount(page, [initial, appended, appended]);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await page.evaluate(() => window.__quoteHistory.remember());
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    const result = await page.evaluate(() => window.__quoteHistory.inspect());
    expect(result).toMatchObject({ paragraph: true, text: true, range: true, selection: "Historical answer", oldConnected: true });
  }
  expect(fixture.consumed()).toBe(3);
  const screenshot = testInfo.outputPath("quote-history-retained-selection.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("Retained native selection after append refresh", { path: screenshot, contentType: "image/png" });
});

test("append refresh keeps live draft mark, pin and editor objects with unsent edits", async ({ page }, testInfo) => {
  await mount(page, [initial, appended, appended], true);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator("#component-messages .quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote textarea")).toHaveCount(1);
  await page.evaluate(() => window.__quoteHistory.remember(true));
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    expect(await page.evaluate(() => window.__quoteHistory.inspect())).toMatchObject({
      paragraph: true, text: true, mark: true, pin: true, editor: true,
      marks: 1, pins: 1, editors: 1, question: "Still editing this question",
    });
  }
  const screenshot = testInfo.outputPath("quote-history-retained-draft.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("Retained draft after append refresh", { path: screenshot, contentType: "image/png" });
});

test("submitted references stay singular and retain their source across repeated and append refreshes", async ({ page }) => {
  const snapshots = [initial];
  await mount(page, snapshots, true);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator("#component-messages .quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote textarea")).toHaveCount(1);
  await page.evaluate(() => window.__quoteHistory.remember(true));
  const submitted = await page.evaluate(() => window.__quoteHistory.submit());
  const submittedHistory = [...initial, submitted];
  snapshots.push(submittedHistory, submittedHistory, [...submittedHistory, assistant("a2", "Follow-up answer.", "u2")]);
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    expect(await page.evaluate(() => window.__quoteHistory.inspect())).toMatchObject({
      paragraph: true, text: true, mark: true, pin: true, marks: 1, pins: 1,
    });
  }
});

test("optimistic user quote rendering preserves drafts until explicit submission commit", async ({ page }) => {
  await mount(page, [initial], true);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator("#component-messages .quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote textarea")).toHaveCount(1);
  await page.locator(".quoteFootnote textarea").fill("Question awaiting submission acknowledgement");
  await expect(page.locator(".quoteReplyComposerSummary")).toBeVisible();
  expect(await page.evaluate(() => window.__quoteHistory.hasDrafts())).toBe(true);
  await page.evaluate(() => window.__quoteHistory.optimisticPrepareAndRender());
  const optimistic = page.locator("#component-messages .message.user").last();
  await expect(page.locator("#component-messages .message.user")).toHaveCount(2);
  expect(await optimistic.getAttribute("data-entry-id")).toBeNull();
  await expect(optimistic).toContainText("Optimistic follow up");
  await expect(optimistic).toContainText("Historical answer");
  await expect(optimistic).toContainText("Question awaiting submission acknowledgement");
  await expect(page.locator(".quoteReplyComposerSummary")).toBeVisible();
  expect(await page.evaluate(() => window.__quoteHistory.hasDrafts())).toBe(true);
  await expect(page.locator(".quoteReplyPin")).toHaveCount(1);
  await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(0);
  await expect(page.locator(".quoteFootnote textarea")).toHaveValue("Question awaiting submission acknowledgement");
  await page.evaluate(() => window.__quoteHistory.commitPrepared());
  expect(await page.evaluate(() => window.__quoteHistory.hasDrafts())).toBe(false);
  await expect(page.locator(".quoteReplyComposerSummary")).toBeHidden();
  await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote.submitted")).toHaveCount(1);
});

const invalidations: Array<[string, MessageDto[], string?]> = [
  ["changed content", [user, assistant("a1", "Replacement answer.")]],
  ["removal", [user]],
  ["reorder", [assistant(), user]],
  ["branch parent", [user, assistant("a1", answer, "different-parent")]],
  ["session switch", initial, "history-two"],
];
for (const [reason, snapshot, sessionId] of invalidations) {
  test(`${reason} invalidates old transcript and quote reference identities`, async ({ page }) => {
    await mount(page, [initial, snapshot], true);
    await page.evaluate(() => window.__quoteHistory.refresh());
    await expect(page.locator("#component-messages .quoteReplyMark")).toHaveCount(1);
    await expect(page.locator(".quoteFootnote textarea")).toHaveCount(1);
    await page.evaluate(() => window.__quoteHistory.remember(true));
    await page.evaluate(id => window.__quoteHistory.refresh(id), sessionId);
    expect(await page.evaluate(() => window.__quoteHistory.inspect())).toMatchObject({
      paragraph: false, text: false, oldConnected: false, mark: false, pin: false, editor: false,
    });
  });
}

test("unidentified streaming prose is never promoted to a retained authoritative owner", async ({ page }) => {
  await mount(page, [[], [user, assistant("a1", "Unidentified live prose.")]]);
  await page.evaluate(async () => { await window.__quoteHistory.refresh(); window.__quoteHistory.stream(); window.__quoteHistory.remember(false, true); });
  await page.evaluate(() => window.__quoteHistory.refresh());
  expect(await page.evaluate(() => window.__quoteHistory.inspect())).toMatchObject({ paragraph: false, text: false, oldConnected: false });
});

test("closed assistant thinking renders once while append preserves prose Text and native Range", async ({ page }) => {
  const thinkingAssistant: MessageDto = {
    ...assistant(),
    raw: { role: "assistant", stopReason: "stop", api: "openai-responses", provider: "openai", model: "fixture", timestamp: 1,
      content: [{ type: "thinking", thinking: "Historical reasoning." }, { type: "text", text: answer }] },
  };
  const history = [user, thinkingAssistant];
  const next = [...history, ...appended.slice(2)];
  await mount(page, [history, next, next]);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator("#component-messages .toolCard--thinking")).toHaveCount(1);
  await expect(page.locator("#component-messages .toolCard--thinking")).toContainText("Historical reasoning.");
  await expect(page.locator('#component-messages .message.assistant[data-entry-id="a1"] .body p')).toHaveCount(1);
  await page.evaluate(() => window.__quoteHistory.remember());
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    expect(await page.evaluate(() => window.__quoteHistory.inspect())).toMatchObject({
      paragraph: true, text: true, range: true, selection: "Historical answer", oldConnected: true,
    });
    await expect(page.locator("#component-messages .toolCard--thinking")).toHaveCount(1);
    await expect(page.locator("#component-messages .toolCard--thinking")).toContainText("Historical reasoning.");
    await expect(page.locator('#component-messages .message.assistant[data-entry-id="a1"] .body p')).toHaveCount(1);
  }
});

const artifactAnswer = `${answer}\n\n[history](/api/artifacts/history.html)`;
const artifactHistory = [user, assistant("a1", artifactAnswer)];

async function expectInitialArtifactQuote(page: Page) {
  await expect(page.locator("#component-messages .artifactPreview iframe")).toHaveCount(1);
  await expect(page.locator("#component-messages .quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteReplyPin")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote textarea")).toHaveCount(1);
}

test("nonappend draft cleanup rebinds one quote while retaining the real artifact iframe", async ({ page }) => {
  const changedHistory: MessageDto[] = [{ ...user, text: "Changed earlier question." }, artifactHistory[1]];
  await mount(page, [artifactHistory, changedHistory, changedHistory], true);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expectInitialArtifactQuote(page);
  const iframe = await page.locator(".artifactPreview iframe").elementHandle();
  const oldPin = await page.locator(".quoteReplyPin").elementHandle();
  const oldMark = await page.locator(".quoteReplyMark").elementHandle();
  await page.evaluate(() => window.__quoteHistory.remember(true));
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expectInitialArtifactQuote(page);
  expect(await iframe!.evaluate(el => el.isConnected && el === document.querySelector(".artifactPreview iframe"))).toBe(true);
  expect(await oldPin!.evaluate(el => el.isConnected)).toBe(false);
  expect(await oldMark!.evaluate(el => el.isConnected)).toBe(false);
  // The rebound editor must remain functional, not just leave a decorative mark.
  await page.locator(".quoteFootnote textarea").fill("Question after branch refresh");
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator(".quoteFootnote textarea")).toHaveValue("Question after branch refresh");
  await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
  await expect(page.locator(".quoteReplyPin")).toHaveCount(1);
  expect(await iframe!.evaluate(el => el.isConnected && el === document.querySelector(".artifactPreview iframe"))).toBe(true);
});

test("removing the submitted quote carrier clears orphan UI without replacing the artifact iframe", async ({ page }) => {
  const snapshots = [artifactHistory];
  await mount(page, snapshots, true);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expectInitialArtifactQuote(page);
  await page.evaluate(() => window.__quoteHistory.remember(true));
  const submitted = await page.evaluate(() => window.__quoteHistory.submit());
  snapshots.push([...artifactHistory, submitted], artifactHistory, artifactHistory);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expectInitialArtifactQuote(page);
  const iframe = await page.locator(".artifactPreview iframe").elementHandle();
  const oldPin = await page.locator(".quoteReplyPin").elementHandle();
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    await expect(page.locator(".quoteReplyMark")).toHaveCount(0);
    await expect(page.locator(".quoteReplyPin")).toHaveCount(0);
    await expect(page.locator(".quoteFootnote")).toHaveCount(0);
    expect(await iframe!.evaluate(el => el.isConnected && el === document.querySelector(".artifactPreview iframe"))).toBe(true);
  }
  expect(await oldPin!.evaluate(el => el.isConnected)).toBe(false);
});

for (const kind of ["text", "offset"] as const) {
  test(`artifact-spanning carrier rejects changed stored ${kind} without moving the live frame`, async ({ page }) => {
    const text = "[history first](/api/artifacts/history.html)\n\n[history second](/api/artifacts/history.html)";
    const history = [user, assistant("a1", text)];
    const branch: MessageDto[] = [{ ...user, text: "Changed ancestor outside artifact block." }, history[1]];
    const nextBranch: MessageDto[] = [{ ...user, text: "Changed ancestor again." }, history[1]];
    await mount(page, [history, branch, nextBranch]);
    await page.evaluate(() => window.__quoteHistory.refresh());
    await expect(page.locator(".artifactPreview iframe")).toHaveCount(2);
    await page.evaluate(() => window.__quoteHistory.quoteAcrossArtifacts());
    await expect(page.locator(".quoteReplyMark iframe")).toHaveCount(1);
    await expect(page.locator(".quoteReplyPin")).toHaveCount(1);
    await page.locator(".quoteFootnote textarea").fill("Question spanning the live preview");
    const iframe = await page.locator(".artifactPreview iframe").first().elementHandle();
    await iframe!.evaluate(el => {
      const frame = el as HTMLIFrameElement & { __initialWindow?: Window | null };
      frame.__initialWindow = frame.contentWindow;
    });
    // Invalidate only the real saved anchor; the carrier DOM still originates
    // from the public controller's native selection/extraction path.
    await page.evaluate(value => window.__quoteHistory.changeStoredQuote(value), kind);
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => window.__quoteHistory.refresh());
      await expect(page.locator(".quoteReplyMark, .quoteReplyPin, .quoteFootnote")).toHaveCount(0);
      await expect(page.locator("#component-messages [data-quote-attachment-id], #component-messages [data-quote-reference]")).toHaveCount(0);
      expect(await iframe!.evaluate(el => {
        const frame = el as HTMLIFrameElement & { __initialWindow?: Window | null };
        return frame.isConnected && frame === document.querySelector(".artifactPreview iframe")
          && frame.contentWindow !== null && frame.contentWindow === frame.__initialWindow;
      })).toBe(true);
      const neutral = page.locator(".quoteReplyUnmarked");
      expect(await neutral.count()).toBeLessThanOrEqual(1);
      expect(await neutral.evaluateAll(nodes => nodes.every(node =>
        node.getAttribute("role") === "presentation"
        && getComputedStyle(node).backgroundColor === "rgba(0, 0, 0, 0)"
      ))).toBe(true);
      await expect(page.locator(".quoteReplyUnmarked .quoteReplyUnmarked")).toHaveCount(0);
    }
  });
}

test("artifact-spanning quote fallback preserves the live frame without stacking structural wrappers", async ({ page }) => {
  const text = "[history first](/api/artifacts/history.html)\n\n[history second](/api/artifacts/history.html)";
  const history = [user, assistant("a1", text)];
  const branch: MessageDto[] = [{ ...user, text: "Changed ancestor outside artifact block." }, history[1]];
  const nextBranch: MessageDto[] = [{ ...user, text: "Changed ancestor again." }, history[1]];
  const snapshots = [history, branch, nextBranch, nextBranch];
  await mount(page, snapshots);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator(".artifactPreview iframe")).toHaveCount(2);
  await page.evaluate(() => window.__quoteHistory.quoteAcrossArtifacts());
  await expect(page.locator(".quoteReplyMark iframe")).toHaveCount(1);
  await expect(page.locator(".quoteReplyPin")).toHaveCount(1);
  await expect(page.locator(".quoteFootnote textarea")).toHaveCount(1);
  await page.locator(".quoteFootnote textarea").fill("Question spanning the live preview");
  // Initial native extraction may move the frame. Continuity is required from
  // after that user action through every subsequent fallback/restore cycle.
  const iframe = await page.locator(".artifactPreview iframe").first().elementHandle();
  await iframe!.evaluate(el => {
    const frame = el as HTMLIFrameElement & { __initialWindow?: Window | null };
    frame.__initialWindow = frame.contentWindow;
  });
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
    await expect(page.locator(".quoteReplyPin")).toHaveCount(1);
    await expect(page.locator(".quoteFootnote textarea")).toHaveValue("Question spanning the live preview");
    expect(await iframe!.evaluate(el => {
      const frame = el as HTMLIFrameElement & { __initialWindow?: Window | null };
      return frame.isConnected && frame === document.querySelector(".artifactPreview iframe")
        && frame.contentWindow !== null && frame.contentWindow === frame.__initialWindow;
    })).toBe(true);
    // Neutralization may leave at most one reusable structural carrier, never
    // one extra wrapper per branch refresh or a nested stack around the frame.
    expect(await page.locator(".quoteReplyUnmarked").count()).toBeLessThanOrEqual(1);
    await expect(page.locator(".quoteReplyMark .quoteReplyMark, .quoteReplyUnmarked .quoteReplyUnmarked")).toHaveCount(0);
  }
  const submitted = await page.evaluate(() => window.__quoteHistory.submit());
  snapshots.push([...nextBranch, submitted], nextBranch, nextBranch);
  await page.evaluate(() => window.__quoteHistory.refresh());
  await expect(page.locator(".quoteReplyMark")).toHaveCount(1);
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__quoteHistory.refresh());
    await expect(page.locator(".quoteReplyMark, .quoteReplyPin, .quoteFootnote")).toHaveCount(0);
    expect(await iframe!.evaluate(el => {
      const frame = el as HTMLIFrameElement & { __initialWindow?: Window | null };
      return frame.isConnected && frame === document.querySelector(".artifactPreview iframe")
        && frame.contentWindow !== null && frame.contentWindow === frame.__initialWindow;
    })).toBe(true);
    const neutral = page.locator(".quoteReplyUnmarked");
    expect(await neutral.count()).toBeLessThanOrEqual(1);
    expect(await neutral.evaluateAll(nodes => nodes.every(node =>
      !node.hasAttribute("data-quote-attachment-id") && !node.hasAttribute("data-quote-reference")
      && node.getAttribute("role") === "presentation"
      && getComputedStyle(node).backgroundColor === "rgba(0, 0, 0, 0)"
    ))).toBe(true);
    await expect(page.locator(".quoteReplyUnmarked .quoteReplyUnmarked")).toHaveCount(0);
  }
});
