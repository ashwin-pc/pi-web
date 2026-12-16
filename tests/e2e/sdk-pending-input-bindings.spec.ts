import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("holds steering above the composer until it enters session history", async ({
  sdkApp: app,
  page,
}) => {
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

  const pending = page.locator('.pendingMessage[data-mode="steer"]', {
    hasText: "steer it this way",
  });
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute("aria-label", "Steering: steer it this way");
  await expect(page.locator(".message.user", { hasText: "steer it this way" })).toHaveCount(0);

  await Promise.all([
    expect(pending).toHaveCount(0, { timeout: 5000 }),
    (async () => {
      app.requireQueueInputs(binding);
      app.control.release(binding.sessionId, 1, "model");
    })(),
  ]);
  await expect(page.locator(".message.user", { hasText: "steer it this way" })).toBeVisible();

  const drain = await app.queueDrain(binding);
  expect(drain.requests).toBe(2);
  expect(drain.pendingMessageCount).toBe(0);
});

test("restores pending messages after a refresh", async ({ sdkApp: app, page }) => {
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
  const pending = page.locator('.pendingMessage[data-mode="steer"]', {
    hasText: "keep this queued through refresh",
  });
  await expect(pending).toBeVisible();

  await page.reload();
  await expect(pending).toBeVisible();

  expect(new URL(page.url()).searchParams.get("sessionId")).toBe(binding.sessionId);
  app.requireQueueInputs(binding);
  app.control.release(binding.sessionId, 1, "model");
  const drain = await app.queueDrain(binding);
  expect(drain.requests).toBe(2);
  expect(drain.pendingMessageCount).toBe(0);
});

test("holds follow-ups until the current run finishes", async ({ sdkApp: app, page }) => {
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

  const pending = page.locator('.pendingMessage[data-mode="followUp"]', {
    hasText: "summarize after that",
  });
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute("aria-label", "Follow up: summarize after that");
  await expect(page.locator(".message.user", { hasText: "summarize after that" })).toHaveCount(0);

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
