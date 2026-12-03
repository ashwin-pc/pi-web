import { test, expect } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Additive real-SDK replacements. Original cases remain; canonical fixture owns client/app cleanup.
test("base-8feba965974a send-stop:148-164 holds steering above the composer until it enters session history", async ({ sdkApp: app, page }) => {
  const { binding } = await ScriptedProviderPage.open(app, page, "queueSteer", "stop");
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.control.waitMarker(binding.sessionId, 1, "held"),
  ]);

  await page.locator("#prompt").fill("steer it this way");
  await page.locator("#primaryButton").click();

  const pending = page.locator('.pendingMessage[data-mode="steer"]', { hasText: "steer it this way" });
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute("aria-label", "Steering: steer it this way");
  await expect(page.locator(".message.user", { hasText: "steer it this way" })).toHaveCount(0);

  // Start the original terminal observer before synchronous admission verification/release.
  await Promise.all([
    expect(pending).toHaveCount(0, { timeout: 5000 }),
    (async () => {
      app.requireQueueInputs(binding);
      app.control.release(binding.sessionId, 1, "model");
    })(),
  ]);
  await expect(page.locator(".message.user", { hasText: "steer it this way" })).toBeVisible();

  // Supplemental real SDK callbacks/context/queue drain only AFTER the six original oracles.
  const drain = await app.queueDrain(binding);
  expect(drain.requests).toBe(2);
  expect(drain.pendingMessageCount).toBe(0);
});

test("base-c8775bc9e0a8 send-stop:166-179 restores pending messages after a refresh", async ({ sdkApp: app, page }) => {
  const { binding } = await ScriptedProviderPage.open(app, page, "queueRefresh", "stop");
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.control.waitMarker(binding.sessionId, 1, "held"),
  ]);

  await page.locator("#prompt").fill("keep this queued through refresh");
  await page.locator("#primaryButton").click();
  const pending = page.locator('.pendingMessage[data-mode="steer"]', { hasText: "keep this queued through refresh" });
  await expect(pending).toBeVisible();

  await page.reload();
  await expect(pending).toBeVisible();

  // Same live session; gate was held through reload and ALL three original oracles.
  expect(new URL(page.url()).searchParams.get("sessionId")).toBe(binding.sessionId);
  app.requireQueueInputs(binding);
  app.control.release(binding.sessionId, 1, "model");
  const drain = await app.queueDrain(binding);
  expect(drain.requests).toBe(2);
  expect(drain.pendingMessageCount).toBe(0);
});

test("base-8c5e7b4bcf82 send-stop:181-200 holds follow-ups until the current run finishes", async ({ sdkApp: app, page }) => {
  const { binding } = await ScriptedProviderPage.open(app, page, "queueFollowUp", "stop");
  await page.locator("#prompt").focus();
  await page.locator("#queueToggle").click();
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.control.waitMarker(binding.sessionId, 1, "held"),
  ]);

  await page.locator("#prompt").fill("summarize after that");
  await page.locator("#primaryButton").click();

  const pending = page.locator('.pendingMessage[data-mode="followUp"]', { hasText: "summarize after that" });
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute("aria-label", "Follow up: summarize after that");
  await expect(page.locator(".message.user", { hasText: "summarize after that" })).toHaveCount(0);

  // Genuine continuation must complete within this SAME original Stop-hidden clock.
  await Promise.all([
    expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 }),
    (async () => {
      app.requireQueueInputs(binding);
      app.control.release(binding.sessionId, 1, "model");
    })(),
  ]);
  await expect(pending).toHaveCount(0);
  await expect(page.locator(".message.user", { hasText: "summarize after that" })).toBeVisible();

  const drain = await app.queueDrain(binding);
  expect(drain.requests).toBe(2);
  expect(drain.pendingMessageCount).toBe(0);
});

test("base-cd7ef97d3044 send-stop:202-226 shows multiple pending messages while the composer is focused and blurred", async ({ sdkApp: app, page }) => {
  const { binding } = await ScriptedProviderPage.open(app, page, "queueThree", "stop");
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.control.waitMarker(binding.sessionId, 1, "held"),
  ]);

  for (const text of ["first queued steer", "second queued steer", "third queued steer"]) {
    await page.locator("#prompt").fill(text);
    await page.locator("#primaryButton").click();
  }
  const pendingMessages = page.locator('.pendingMessage[data-mode="steer"]');
  await expect(pendingMessages).toHaveCount(3);
  await expect(page.locator("#runtimeStatus")).toBeVisible();
  const lastPendingBox = await pendingMessages.last().boundingBox();
  const runtimeBox = await page.locator("#runtimeStatus").boundingBox();
  expect(lastPendingBox).toBeTruthy();
  expect(runtimeBox).toBeTruthy();
  expect(lastPendingBox!.y + lastPendingBox!.height).toBeLessThanOrEqual(runtimeBox!.y);
  await page.locator("#prompt").focus();
  await expect(page.locator("#prompt")).toBeFocused();

  await page.locator("#messages").click({ position: { x: 4, y: 4 } });
  await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
  await expect(page.locator('.pendingMessage[data-mode="steer"]')).toHaveCount(3);

  // Natural cleanup AFTER all nine old predicates: one-at-a-time SDK callbacks1,2,3,4.
  app.requireQueueInputs(binding);
  app.control.release(binding.sessionId, 1, "model");
  const drain = await app.queueDrain(binding);
  expect(drain.requests).toBe(4);
  expect(drain.pendingMessageCount).toBe(0);
});
