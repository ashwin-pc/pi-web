import { record,rows } from "../fixtures/scriptedProviderHostApp.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { exactAttempt,expect,sentOnce,test } from "./helpers/scriptedProviderTest.js";

test("base-79323d46af46 send-stop:55-61 clicking stop aborts streaming", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "slowTask", "stop");
  const { binding } = owner;
  const wire = await app.observePrefix(binding);
  await page.locator("#prompt").fill("slow running task");
  await page.locator("#primaryButton").click();

  // Start the original visibility clock immediately after Send; require real SDK entry too.
  await Promise.all([
    expect(page.locator("#stopButton")).toBeVisible(),
    (async () => {
      await app.control.waitMarker(binding.sessionId, 1, "prefix");
      expect(await wire.prefix()).toEqual({ sessionId: binding.sessionId, text: "Prefix — ", deltas: 1, cumulativePartial: false });
    })(),
  ]);
  // Gate remains CLOSED; actual button is the first/only cancellation initiator.
  await page.locator("#stopButton").click();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 3000 });

  // Supplemental SDK causality, AFTER the uninterrupted old click/hidden oracle.
  await app.control.waitMarker(binding.sessionId, 1, "prefix");
  expect(await wire.prefix()).toEqual({ sessionId: binding.sessionId, text: "Prefix — ", deltas: 1, cumulativePartial: false });
  await app.control.waitMarker(binding.sessionId, 1, "aborted");
  await app.idle(binding.sessionId);
  expect(app.control.has(binding.sessionId, 1, "done")).toBe(false);
  const messages = await sentOnce(app, binding);
  const assistant = messages.find(message => message.role === "assistant" && record(message.raw).stopReason === "aborted");
  expect(assistant).toBeDefined();
  expect(record(assistant?.raw).content).toEqual([{ type: "text", text: "Prefix — " }]);
  for (const message of messages.filter(message => message.role === "assistant")) {
    expect(rows(record(message.raw).content).some(block => typeof block.text === "string" && block.text.includes("Tail complete"))).toBe(false);
  }
  exactAttempt(app, binding, "aborted");
});

test("base-c322d317d08a thinking-and-stop-reason:7-23 streams assistant thinking parts as separate cards", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "thinkingCard", "reset-only");
  const { binding } = owner;
  await page.locator("#prompt").fill("please show a thinking card");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--thinking").last();
  // Old DOM observer starts immediately after Send, concurrently with real SDK readiness.
  await Promise.all([
    (async () => {
      await expect(card.locator(".toolCardName")).toHaveText("thinking");
      await expect(card).toHaveClass(/toolCard--thinkingStreaming/);
      await expect(card.locator(".toolCardBody")).toContainText("First I will inspect the request");
      await expect(page.locator(".message.assistant > .body:empty")).toHaveCount(0);
      await expect(card.locator(".toolCardThinkingHeading")).toHaveText("Inspecting request");
      await expect(card.locator(".toolCardThinkingHeading")).toHaveCSS("font-weight", "800");
      await expect(card.locator(".toolCardBody")).not.toContainText("**Inspecting request**");
    })(),
    app.control.waitMarker(binding.sessionId, 1, "thinking-prefix"),
  ]);
  // Only after ALL seven live predicates: finish real SDK thinking and text, no timer sleep.
  app.control.release(binding.sessionId, 1, "model");
  await expect(page.locator(".message.assistant").last()).toContainText("Final answer after thinking.");
  await expect(page.locator(".message.assistant").last()).not.toContainText("First I will inspect");

  await app.control.waitMarker(binding.sessionId, 1, "done");
  await app.idle(binding.sessionId);
  const messages = await sentOnce(app, binding);
  const assistants = messages.filter(message => message.role === "assistant");
  expect(assistants).toHaveLength(1);
  expect(record(assistants[0]?.raw).content).toEqual([
    { type: "thinking", thinking: "**Inspecting request**\n\nFirst I will inspect the request and decide what to answer." },
    { type: "text", text: "Final answer after thinking." },
  ]);
  exactAttempt(app, binding, "done");
});
