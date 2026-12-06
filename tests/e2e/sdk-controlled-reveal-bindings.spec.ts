import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { nextRealtimeHello } from "./helpers/realtimeReady.js";

for (const [label, first, continuation] of [["acute", "e", "\u0301"], ["family", "👨", "‍👩‍👧‍👦"], ["surrogate", "\uD83D", "\uDE00"]] as const) {
  test(`base-010f6a1e8af6 streaming-reveal:173-226 real Markdown stream keeps ${label} in its paragraph through finalization`, async ({ sdkApp: app, page }) => {
    const fixture = await ScriptedProviderPage.prepareControlledReveal(app, page, label);
    const hello = nextRealtimeHello(page);
    const target = new URL("/", app.listenerReceipt.origin);
    target.searchParams.set("sessionId", fixture.binding.sessionId);
    await page.goto(target.href);
    await hello;
    if (first !== "\uD83D") {
      await page.evaluate(value => {
        const observer = new MutationObserver(() => {
          const span = [...document.querySelectorAll(".message.assistant p .streamingWordReveal")].find(node => node.textContent === value);
          if (!span) return;
          (window as typeof window & { __graphemeApp?: { paragraph: Element; span: Element; text: ChildNode; animation?: Animation } }).__graphemeApp =
            { paragraph: span.parentElement!, span, text: span.firstChild!, animation: span.getAnimations()[0] };
          observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }, first);
    }
    // Old agent_start/text_start/first-delta producer setup is now one genuine
    // SDK prompt and provider-prefix receipt. No extra UI Fill/Send is invented.
    await fixture.start();
    const body = page.locator(".message.assistant .body").last();
    if (first !== "\uD83D") {
      await page.waitForFunction(() => Boolean((window as typeof window & { __graphemeApp?: unknown }).__graphemeApp));
    } else {
      // An empty paragraph proves the batch rendered without exposing a lone surrogate.
      await expect(body.locator("p")).toHaveCount(1);
      await expect(body.locator("p")).toHaveText("");
    }
    await fixture.release("model");
    const complete = first + continuation;
    await expect(body.locator("p")).toHaveText(complete);
    if (first !== "\uD83D") {
      expect(await body.evaluate(element => {
        const saved = (window as typeof window & { __graphemeApp?: { paragraph: Element; span: Element; text: ChildNode; animation?: Animation } }).__graphemeApp!;
        const spans = element.querySelectorAll(".streamingWordReveal");
        return saved.paragraph.isConnected && saved.paragraph === element.querySelector("p")
          && (saved.span.isConnected
            ? spans.length === 1 && spans[0] === saved.span && saved.span.firstChild === saved.text && saved.span.getAnimations()[0] === saved.animation
            : spans.length === 0 && saved.text.parentElement === saved.paragraph);
      })).toBe(true);
    }
    await fixture.release("finish");
    await expect(body.locator("p")).toHaveText(complete);
    await expect(body.locator(".streamingWordReveal")).toHaveCount(0);
    // Native SDK settlement replaces the old synthetic agent_settled publication.
    await expect(page.locator("#stopButton")).toBeHidden();
    await fixture.drainAndVerify();
  });
}

test("base-091897124b2c streaming-reveal:408-453 a settled text selection survives a later delta in the same paragraph", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareControlledReveal(app, page, "selection");
  const hello = nextRealtimeHello(page);
  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", fixture.binding.sessionId);
  await page.goto(target.href);
  await hello;
  await expect(page.locator("#prompt")).toBeVisible();
  const prefix = "Hello **bold";
  const suffix = "** world";
  await fixture.start();
  const body = page.locator(".message.assistant .body").last();
  await expect(body).toContainText(prefix);
  // Hold the prefix until its real fade has settled and the selection is made.
  // The next delta is test-controlled, not a transient 420ms opportunity.
  await expect(body.locator(".streamingWordReveal")).toHaveCount(0);
  await body.locator("p").evaluate(paragraph => {
    const text = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT).nextNode();
    if (!(text instanceof Text) || !text.data.startsWith("Hello")) throw new Error("settled selection text missing");
    getSelection()?.setBaseAndExtent(text, 0, text, 5);
    (globalThis as typeof globalThis & { __settledSelection?: { paragraph: Element; text: Text } }).__settledSelection = { paragraph, text };
  });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("Hello");

  await fixture.release("model");
  await expect(body).toContainText("Hello bold world");
  expect(await page.evaluate(() => {
    const saved = (globalThis as typeof globalThis & { __settledSelection?: { paragraph: Element; text: Text } }).__settledSelection;
    return saved?.paragraph.isConnected
      && saved.text.isConnected
      && saved.text.parentElement === saved.paragraph
      && getSelection()?.toString() === "Hello";
  })).toBe(true);
  await fixture.release("finish");
  await expect(body.locator("strong")).toHaveText("bold");
  await expect(body.locator(".streamingWordReveal")).toHaveCount(0);
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 5_000 });
  await fixture.drainAndVerify();
});
