import { expect, test, exactAttempt, sentOnce } from "./helpers/scriptedProviderTest.js";
import type { Binding } from "../fixtures/scriptedProviderControl.js";
import { record, rows, ScriptedProviderHostApp } from "../fixtures/scriptedProviderHostApp.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-b9f2ab3db97a send-stop:15-22 appears while streaming and hides after", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "slowTask", "stop");
  const { binding } = owner;
  const wire = await app.observePrefix(binding);
  await page.locator("#prompt").fill("slow running task");
  await page.locator("#primaryButton").click();

  await expect(page.locator("#stopButton")).toBeVisible();
  // Start the ORIGINAL 5000ms observer before waiting for/releasing the causal SDK prefix.
  // No second timeout clock, Stop click, API prompt, API abort, or arbitrary sleep.
  await Promise.all([
    expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 }),
    (async () => {
      await app.control.waitMarker(binding.sessionId, 1, "prefix");
      expect(await wire.prefix()).toEqual({ sessionId: binding.sessionId, text: "Prefix — ", deltas: 1, cumulativePartial: false });
      app.control.release(binding.sessionId, 1, "model");
    })(),
  ]);
  await app.control.waitMarker(binding.sessionId, 1, "done");
  await app.idle(binding.sessionId);
  await sentOnce(app, binding);
  exactAttempt(app, binding, "done");
});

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

async function finishHeldPresentation(app: ScriptedProviderHostApp, binding: Binding): Promise<void> {
  // Supplemental cleanup, not an old UI Stop-click oracle: leave gate closed and abort via normal API.
  expect(await app.abort(binding.sessionId)).toMatchObject({ ok: true, idle: true, pendingMessageCount: 0 });
  await app.control.waitMarker(binding.sessionId, 1, "aborted");
  expect(app.control.has(binding.sessionId, 1, "done")).toBe(false);
  await sentOnce(app, binding);
  exactAttempt(app, binding, "aborted");
}

test("base-fb53588cccff send-stop:38-54 has red background while streaming", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "slowTask", "stop");
  const { binding } = owner;
  const wire = await app.observePrefix(binding);
  await page.locator("#prompt").fill("slow running task");
  await page.locator("#primaryButton").click();

  // Original DOM sequence starts immediately after Send, not after SDK prefix readiness.
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();

      const styles = await page.locator("#stopButton").evaluate((el) => {
        const computed = getComputedStyle(el);
        return { background: computed.backgroundColor, color: computed.color };
      });
      expect(styles.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(styles.background).not.toBe("transparent");
      const [red, green, blue] = styles.color.match(/\d+/g)!.map(Number);
      expect(red).toBeGreaterThan(green);
      expect(red).toBeGreaterThan(blue);
    })(),
    (async () => {
      await app.control.waitMarker(binding.sessionId, 1, "prefix");
      expect(await wire.prefix()).toEqual({ sessionId: binding.sessionId, text: "Prefix — ", deltas: 1, cumulativePartial: false });
    })(),
  ]);
  await finishHeldPresentation(app, binding);
});

test("base-8a7fa464eb46 send-stop:139-147 send button disabled during streaming with no input", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "slowTask", "stop");
  const { binding } = owner;
  const wire = await app.observePrefix(binding);
  await page.locator("#prompt").fill("slow running task");
  await page.locator("#primaryButton").click();

  // Preserve old visible→disabled ordering and original implicit visibility clock.
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      // no text in prompt - send should be disabled
      await expect(page.locator("#primaryButton")).toBeDisabled();
    })(),
    (async () => {
      await app.control.waitMarker(binding.sessionId, 1, "prefix");
      expect(await wire.prefix()).toEqual({ sessionId: binding.sessionId, text: "Prefix — ", deltas: 1, cumulativePartial: false });
    })(),
  ]);
  await finishHeldPresentation(app, binding);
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

test("base-c74cc3294b9d pi-web:1531-1541 renders normal assistant responses as markdown", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "markdown", "markdown");
  await page.locator("#prompt").fill("please return markdown");
  await page.locator("#primaryButton").click();

  const latestAssistant = page.locator(".message.assistant", { hasText: "Here is" }).last();
  await expect(latestAssistant.locator(".markdownBody strong")).toHaveText("bold");
  await expect(latestAssistant.locator(".markdownBody li")).toHaveText(["one", "two"]);
  await expect(latestAssistant.locator(".markdownBody pre code")).toContainText("const answer = 42;");
  await expect(latestAssistant.locator(".body")).not.toContainText("**bold**");

  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  await sentOnce(app, owner.binding);
  exactAttempt(app, owner.binding, "done");
});
