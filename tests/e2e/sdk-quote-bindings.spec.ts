import { test, expect } from "./helpers/scriptedProviderTest.js";
import type { Page } from "@playwright/test";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Original quote-replies selection helper: legacy synthetic DOM selection, not fake SDK events.
async function selectAssistantExcerpt(page: Page, text: string) {
  const paragraph = page.locator(".message.assistant .body p").filter({ hasText: text }).first();
  await paragraph.scrollIntoViewIfNeeded();
  await paragraph.evaluate((paragraph: HTMLElement, selectedText: string) => {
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
    paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  }, text);
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`base-21e71bd1aee5 quote-replies:172-214 comment editor grows and read-only popups dismiss outside (${viewport.width}px)`, async ({ sdkApp: app, page }) => {
    await page.setViewportSize(viewport);
    const history = await ScriptedProviderPage.openQuotes(app, page, "quoteEditor");
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Question for quote 1" });
    await expect(input).toBeVisible();
    await expect(input).toHaveCSS("min-height", "68px");
    await input.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const initial = await input.boundingBox();
    expect(initial!.height).toBeGreaterThanOrEqual(64);
    const text = Array.from({ length: 8 }, (_, i) => `Question line ${i}: explain this in more detail.`).join("\n");
    await input.fill(text);
    const grown = await input.boundingBox();
    expect(grown!.height).toBeGreaterThan(initial!.height);
    await page.locator("#statusTitle").click();
    await expect(input).toBeVisible(); // Outside presses never discard an active edit.
    await page.getByRole("button", { name: "Confirm question" }).click();
    const pin = page.locator(".quoteReplyPin");
    await pin.click();
    const note = page.locator(".quoteFootnote.open");
    await expect(note).toContainText("Question line 0");
    await note.locator(".quoteFootnoteQuestion").click();
    await expect(note).toBeVisible();
    await page.locator("#statusTitle").click();
    await expect(note).toHaveCount(0);
    await pin.click();
    await page.getByRole("button", { name: "Edit question" }).click();
    await expect(input).toHaveValue(text);
    expect((await input.boundingBox())!.height).toBeGreaterThan(initial!.height);
    await input.fill("Short again");
    expect((await input.boundingBox())!.height).toBeLessThan(grown!.height);
    await input.press("Enter");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.user").last()).toContainText("Short again");
    await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(1);
    await page.locator(".quoteReplyMark").evaluate((mark) => mark.scrollIntoView({ block: "center" }));
    await pin.click();
    await expect(page.locator(".quoteFootnote.open")).toBeVisible();
    await page.locator("#statusTitle").click();
    await expect(page.locator(".quoteFootnote.open")).toHaveCount(0);

    // Supplemental actual seed/submission SDK contexts and entry/range attribution after old UI.
    await history.drainAndVerify();
  });

  test(`base-18b5df88b64d quote-replies:216-241 sends pending comments directly from the collapsed composer (${viewport.width}px)`, async ({ sdkApp: app, page }) => {
    await page.setViewportSize(viewport);
    const history = await ScriptedProviderPage.openQuotes(app, page, "quoteCollapsed");
    await expect(page.locator("#connectionStatus")).toBeHidden();
    await selectAssistantExcerpt(page, "Image attachment support");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const question = page.getByRole("textbox", { name: "Question for quote 1" });
    await question.fill("Explain this attachment support");
    await question.press("Enter");
    await page.locator("#prompt").blur();
    const composer = page.locator("#promptForm");
    const send = page.locator("#primaryButton");
    await expect(composer).toHaveClass(/compactInactive/);
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(send).toBeVisible();
    await expect(send).toBeEnabled();
    const bounds = await send.boundingBox();
    const shell = await composer.boundingBox();
    expect(bounds!.width).toBe(38);
    expect(bounds!.height).toBe(38);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(shell!.x + shell!.width);
    expect(shell!.height).toBeLessThanOrEqual(54);
    await send.click();
    await expect(page.locator(".message.user").last()).toContainText("Explain this attachment support");
    await expect(send).toBeDisabled();

    await history.drainAndVerify();
  });
}

test("base-b5957b806151 quote-replies:579-650 links questions to multiple assistant responses and sends structured quote pairs", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openQuotes(app, page, "quotePairs");
  await page.locator("#prompt").fill("Create another response");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.assistant", { hasText: "Mock response" })).toBeVisible();

  await selectAssistantExcerpt(page, "Image attachment support");
  await expect(page.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const firstQuestion = page.getByRole("textbox", { name: "Question for quote 1" });
  await expect(firstQuestion).toBeFocused();
  if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches || innerWidth <= 760)) {
    const animation = await page.locator(".quoteFootnoteEntering").evaluate((note) => {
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

  await selectAssistantExcerpt(page, "Mock response");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Question for quote 2" }).fill("What should happen next?");
  await page.getByRole("button", { name: "Confirm question" }).click();

  await expect(page.locator(".quoteFootnote:visible")).toHaveCount(0);
  await expect(page.locator(".quoteReplySummaryButton")).toContainText("2 linked replies");
  await page.locator(".quoteReplyPin").first().click();
  await expect(page.locator(".quoteFootnoteQuestion").first()).toHaveText("How should this behave on mobile?");

  const promptRequest = page.waitForRequest((request) => request.url().endsWith("/api/prompt") && request.method() === "POST");
  await page.locator("#prompt").fill("Keep the answer concise.");
  await page.locator("#primaryButton").click();
  const payload = (await promptRequest).postDataJSON();

  expect(payload.message).toBe("Keep the answer concise.");
  expect(payload.attachments).toEqual(expect.arrayContaining([
    expect.objectContaining({
      type: "quote-reply",
      label: "Excerpt 1",
      quote: "Image attachment support",
      question: "How should this behave on mobile?",
      source: expect.objectContaining({ messageId: expect.any(String), startOffset: expect.any(Number), endOffset: expect.any(Number) }),
    }),
    expect.objectContaining({
      type: "quote-reply",
      label: "Excerpt 2",
      quote: "Mock response",
      question: "What should happen next?",
      source: expect.objectContaining({ messageId: expect.any(String), startOffset: expect.any(Number), endOffset: expect.any(Number) }),
    }),
  ]));
  await expect(page.locator(".message.user .submittedQuoteDetails").last()).toContainText("2 linked excerpts");
  await expect(page.locator(".quoteReplySummaryButton")).toBeHidden();

  await page.reload();
  await expect(page.locator(".message.user .submittedQuoteDetails").last()).toContainText("2 linked excerpts");
  await expect(page.locator(".quoteReplyMark")).toHaveCount(2);
  await expect(page.locator(".quoteReplyPin.submitted")).toHaveCount(2);
  await page.locator(".quoteReplyMark").first().evaluate((mark) => mark.scrollIntoView({ block: "center" }));
  await page.locator(".quoteReplyPin.submitted").first().click();
  await expect(page.locator(".quoteFootnote.open .quoteFootnoteQuestion")).toHaveText("How should this behave on mobile?");

  await history.drainAndVerify();
});
