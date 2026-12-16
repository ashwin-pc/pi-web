import type { Page } from "@playwright/test";
import { openScriptedPage, pageSettings } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import { seedInput } from "../fixtures/scriptedData.js";
import { parseAttachmentMarkup } from "../../server/shared/attachments.js";
import { rows } from "../fixtures/scriptedHost.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

async function selectAssistantExcerpt(page: Page, text: string) {
  const paragraph = page
    .locator(".message.assistant .body p")
    .filter({ hasText: text })
    .first();
  await paragraph.scrollIntoViewIfNeeded();
  return paragraph.evaluate((paragraph: HTMLElement, selectedText: string) => {
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    let start = -1;
    while (walker.nextNode()) {
      const candidate = walker.currentNode as Text;
      start = candidate.data.indexOf(selectedText);
      if (start >= 0) {
        node = candidate;
        break;
      }
    }
    if (!node) throw new Error(`Could not find ${selectedText}`);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + selectedText.length);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const body = paragraph.closest<HTMLElement>(".body")!;
    const prefix = document.createRange();
    prefix.selectNodeContents(body);
    prefix.setEnd(node, start);
    const snapshot = {
      messageId:
        body.closest<HTMLElement>(".message.assistant")!.dataset.entryId!,
      startOffset: prefix.toString().length,
      endOffset: prefix.toString().length + selectedText.length,
    };
    paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return snapshot;
  }, text);
}

test("links questions to multiple assistant responses and sends structured quote pairs", async ({
  sdkApp: app,
  page,
}) => {
  const id = await app.create(examples.quotePairs);
  await app.prompt(id, seedInput);
  await app.idle(id);
  await openScriptedPage(app, page, examples.quotePairs, pageSettings.rich, id);
  await page.locator("#prompt").fill("Create another response");
  await page.locator("#primaryButton").click();
  await expect(
    page.locator(".message.assistant", { hasText: "Mock response" }),
  ).toBeVisible();

  const firstSource = await selectAssistantExcerpt(
    page,
    "Image attachment support",
  );
  await expect(
    page.getByRole("button", { name: "Reply", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const firstQuestion = page.getByRole("textbox", {
    name: "Question for quote 1",
  });
  await expect(firstQuestion).toBeFocused();
  if (
    await page.evaluate(
      () => matchMedia("(pointer: coarse)").matches || innerWidth <= 760,
    )
  ) {
    const animation = await page
      .locator(".quoteFootnoteEntering")
      .evaluate((note) => {
        const style = getComputedStyle(note);
        return {
          names: style.animationName,
          delays: style.animationDelay,
          durations: style.animationDuration,
        };
      });
    expect(animation).toEqual({
      names: "quoteFootnoteInputIn, quoteFootnoteAttention",
      delays: "0.32s, 0.5s",
      durations: "0.46s, 0.78s",
    });
  }
  await firstQuestion.fill("How should this behave on mobile?");
  await page.getByRole("button", { name: "Confirm question" }).click();

  const secondSource = await selectAssistantExcerpt(page, "Mock response");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Question for quote 2" })
    .fill("What should happen next?");
  await page.getByRole("button", { name: "Confirm question" }).click();

  await expect(page.locator(".quoteFootnote:visible")).toHaveCount(0);
  await expect(page.locator(".quoteReplySummaryButton")).toContainText(
    "2 linked replies",
  );
  await page.locator(".quoteReplyPin").first().click();
  await expect(page.locator(".quoteFootnoteQuestion").first()).toHaveText(
    "How should this behave on mobile?",
  );

  const promptRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/prompt") && request.method() === "POST",
  );
  await page.locator("#prompt").fill("Keep the answer concise.");
  await page.locator("#primaryButton").click();
  const payload = (await promptRequest).postDataJSON();

  expect(payload.message).toBe("Keep the answer concise.");
  expect(payload.attachments).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "quote-reply",
        label: "Excerpt 1",
        quote: "Image attachment support",
        question: "How should this behave on mobile?",
        source: expect.objectContaining({
          messageId: expect.any(String),
          startOffset: expect.any(Number),
          endOffset: expect.any(Number),
        }),
      }),
      expect.objectContaining({
        type: "quote-reply",
        label: "Excerpt 2",
        quote: "Mock response",
        question: "What should happen next?",
        source: expect.objectContaining({
          messageId: expect.any(String),
          startOffset: expect.any(Number),
          endOffset: expect.any(Number),
        }),
      }),
    ]),
  );
  await expect(
    page.locator(".message.user .submittedQuoteDetails").last(),
  ).toContainText("2 linked excerpts");
  await expect(page.locator(".quoteReplySummaryButton")).toBeHidden();

  await page.reload();
  await expect(
    page.locator(".message.user .submittedQuoteDetails").last(),
  ).toContainText("2 linked excerpts");
  await expect(page.locator(".quoteReplyMark")).toHaveCount(2);
  await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(2);
  await page
    .locator(".quoteReplyMark")
    .first()
    .evaluate((mark) => mark.scrollIntoView({ block: "center" }));
  await page.locator(".quoteReplyPin.submitted").first().click();
  await expect(
    page.locator(".quoteFootnote.open .quoteFootnoteQuestion"),
  ).toHaveText("How should this behave on mobile?");

  await app.idle(id);
  expect(app.requests(id)).toHaveLength(3);
  const last = app
    .requests(id)[2]!
    .messages.filter((row) => row.role === "user")
    .at(-1)!;
  const wireText =
    typeof last.content === "string"
      ? last.content
      : last.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("");
  const parsed = parseAttachmentMarkup(wireText);
  expect(parsed.text).toBe("Keep the answer concise.");
  expect(parsed.attachments).toEqual(payload.attachments);
  expect(parsed.attachments).toMatchObject([
    { source: firstSource },
    { source: secondSource },
  ]);
  const history = rows((await app.messages(id)).messages);
  for (const source of [firstSource, secondSource])
    expect(history.find((row) => row.entryId === source.messageId)?.role).toBe(
      "assistant",
    );
  expect(
    history.filter((row) => row.role === "user").at(-1)?.attachments,
  ).toEqual(payload.attachments);
});
