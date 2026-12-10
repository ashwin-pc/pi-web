import { test, expect } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { rows, type ScriptedProviderHostApp } from "../fixtures/scriptedProviderHostApp.js";

const seedInput = "Can you add image attachments?";
const seedText = ("## Image attachment support\n\nImage attachment support is **enabled**.\n\n- Upload images\n- Preview images\n\n```ts\nconst enabled = true;\n```\n\n").repeat(18);
const streamInput = "slow pending tool refresh";
const streamText = "Let me check that for you.";

/** Release only after the original text observer has started its own clock. */
async function releaseText(app: ScriptedProviderHostApp, sessionId: string): Promise<void> {
  await app.control.waitMarker(sessionId, 2, "held");
  app.control.release(sessionId, 2, "model");
}

/** Additional SDK checks follow, never postpone or replace, the old UI oracles. */
async function settledTranscript(app: ScriptedProviderHostApp, owner: ScriptedProviderPage): Promise<void> {
  const id = owner.binding.sessionId;
  await app.control.waitMarker(id, 2, "prefix");
  app.control.release(id, 2, "finish");
  await app.control.waitMarker(id, 2, "context");
  await app.control.waitMarker(id, 2, "done");
  await app.idle(id, true);
  const messages = rows((await app.messages(id)).messages);
  expect(messages.filter(message => message.role === "user").map(message => message.text))
    .toEqual([seedInput, streamInput]);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text))
    .toEqual([seedText, streamText]);
  expect(app.control.attempts().map(item => ({ sessionId: item.sessionId, admitted: item.admitted, outcome: item.outcome })))
    .toEqual([{ sessionId: id, admitted: 1, outcome: "done" }, { sessionId: id, admitted: 2, outcome: "done" }]);
}

// The canonical fresh SDK fixture replaces mock/reset. open() seeds the exact
// old long transcript through a real SDK turn BEFORE navigating, not DOM/history
// injection. Original device settings and test/assertion deadlines are inherited.
test("base-179f099e31ad stream-follow:7-47 user scroll intent pauses stream following before the next streamed update", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "streamFollow", "reset-only");
  await expect(page.locator("#prompt")).toBeVisible();

  await page.locator("#messages").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });

  await page.locator("#prompt").fill("slow pending tool refresh");
  await page.locator("#primaryButton").click();
  // Retain the original 50ms programmatic-scroll setup; the finite provider
  // holds request2 before text instead of relying on the mock's 750ms delay.
  await page.waitForTimeout(50);

  // Intent must pause follow before browser movement/the next streamed delta.
  await page.locator("#messages").dispatchEvent("wheel", { deltaY: -320 });
  const scrollTopAfterIntent = await page.locator("#messages").evaluate((el) => el.scrollTop);

  await expect(page.locator(".jumpToLatestButton")).toBeVisible();
  await Promise.all([
    expect(page.locator(".message.assistant", { hasText: "Let me check that for you." })).toBeVisible({ timeout: 3000 }),
    releaseText(app, owner.binding.sessionId),
  ]);

  const scrollTopAfterDelta = await page.locator("#messages").evaluate((el) => el.scrollTop);
  expect(scrollTopAfterDelta).toBeLessThanOrEqual(scrollTopAfterIntent + 1);
  await expect(page.locator(".jumpToLatestButton")).toBeVisible();

  // Within 48px is not the physical bottom: preserve End and settled-position
  // reconciliation, including both explicit native scroll-event dispatches.
  await page.locator("#messages").evaluate((el) => {
    el.scrollTop = el.scrollHeight - el.clientHeight - 20;
    el.dispatchEvent(new Event("scroll"));
  });
  await page.locator("#messages").dispatchEvent("keydown", { key: "End" });
  await page.locator("#messages").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator(".jumpToLatestButton")).toBeHidden();

  await settledTranscript(app, owner);
});

test("base-2607c4c64358 stream-follow:48-71 input in the same task as the submit's automatic scroll still pauses following", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "streamFollow", "reset-only");
  await page.locator("#prompt").fill("slow pending tool refresh");
  await expect(page.locator("#primaryButton")).toBeEnabled();
  const messages = page.locator("#messages");
  await messages.evaluate(element => {
    const spacer = document.createElement("div");
    spacer.style.height = "1600px";
    element.append(spacer);
    element.scrollTop = element.scrollHeight;
  });
  // Keep click and wheel in ONE browser task, before the zero-delay ownership
  // timer; no fixture await is inserted between these synchronous operations.
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>("#primaryButton")!.click();
    document.querySelector("#messages")!.dispatchEvent(new WheelEvent("wheel", { deltaY: -320, bubbles: true }));
  });
  await expect(page.locator(".jumpToLatestButton")).toBeVisible();
  const top = await messages.evaluate(element => element.scrollTop);
  await Promise.all([
    expect(page.locator(".message.assistant", { hasText: "Let me check that for you." })).toBeVisible(),
    releaseText(app, owner.binding.sessionId),
  ]);
  expect(await messages.evaluate(element => element.scrollTop)).toBeLessThanOrEqual(top + 1);
  await expect(page.locator(".jumpToLatestButton")).toBeVisible();

  await settledTranscript(app, owner);
});

test("base-fd3e80307ad0 stream-follow:72-89 an upward wheel gesture on short content does not disable following", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "streamFollow", "reset-only");
  await expect(page.locator("#prompt")).toBeVisible();
  await page.locator("#messages").evaluate((el) => {
    el.replaceChildren();
    el.scrollTop = 0;
  });

  await page.locator("#prompt").fill("slow pending tool refresh");
  await page.locator("#primaryButton").click();
  await page.waitForTimeout(50);

  await page.locator("#messages").dispatchEvent("wheel", { deltaY: -320 });
  await expect(page.locator(".jumpToLatestButton")).toBeHidden();
  await Promise.all([
    expect(page.locator(".message.assistant", { hasText: "Let me check that for you." })).toBeVisible({ timeout: 3000 }),
    releaseText(app, owner.binding.sessionId),
  ]);
  await expect(page.locator(".jumpToLatestButton")).toBeHidden();

  await settledTranscript(app, owner);
});
