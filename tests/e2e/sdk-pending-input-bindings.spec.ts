import { openScriptedPage, pageSettings } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("holds steering above the composer until it enters session history", async ({
  sdkApp: app,
  page,
}) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.queueSteer,
    pageSettings.stop,
  );
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.wait("hold", binding.sessionId),
  ]);

  await page.locator("#prompt").fill("steer it this way");
  await page.locator("#primaryButton").click();

  const pending = page.locator('.pendingMessage[data-mode="steer"]', {
    hasText: "steer it this way",
  });
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute(
    "aria-label",
    "Steering: steer it this way",
  );
  await expect(
    page.locator(".message.user", { hasText: "steer it this way" }),
  ).toHaveCount(0);

  await Promise.all([
    expect(pending).toHaveCount(0, { timeout: 5000 }),
    (async () => {
      expect(app.log("input", binding.sessionId).at(-1)).toMatchObject({
        text: "steer it this way",
        streamingBehavior: "steer",
      });
      app.release("model");
    })(),
  ]);
  await expect(
    page.locator(".message.user", { hasText: "steer it this way" }),
  ).toBeVisible();

  const state = await app.idle(binding.sessionId);
  expect(app.requests(binding.sessionId)).toHaveLength(2);
  expect(
    app
      .requests(binding.sessionId)[1]!
      .messages.filter((row) => row.role === "user")
      .map((row) =>
        typeof row.content === "string"
          ? row.content
          : row.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join(""),
      ),
  ).toEqual(["slow queue demo", "steer it this way"]);
  expect(state.queue).toMatchObject({ steering: [], followUp: [] });
});

test("restores pending messages after a refresh", async ({
  sdkApp: app,
  page,
}) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.queueRefresh,
    pageSettings.stop,
  );
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.wait("hold", binding.sessionId),
  ]);

  await page.locator("#prompt").fill("keep this queued through refresh");
  await page.locator("#primaryButton").click();
  const pending = page.locator('.pendingMessage[data-mode="steer"]', {
    hasText: "keep this queued through refresh",
  });
  await expect(pending).toBeVisible();

  await page.reload();
  await expect(pending).toBeVisible();

  expect(new URL(page.url()).searchParams.get("sessionId")).toBe(
    binding.sessionId,
  );
  expect(app.log("input", binding.sessionId).at(-1)).toMatchObject({
    text: "keep this queued through refresh",
    streamingBehavior: "steer",
  });
  app.release("model");
  const state = await app.idle(binding.sessionId);
  expect(app.requests(binding.sessionId)).toHaveLength(2);
  expect(
    app
      .requests(binding.sessionId)[1]!
      .messages.filter((row) => row.role === "user")
      .map((row) =>
        typeof row.content === "string"
          ? row.content
          : row.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join(""),
      ),
  ).toEqual(["slow queue demo", "keep this queued through refresh"]);
  expect(state.queue).toMatchObject({ steering: [], followUp: [] });
});

test("holds follow-ups until the current run finishes", async ({
  sdkApp: app,
  page,
}) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.queueFollowUp,
    pageSettings.stop,
  );
  await page.locator("#prompt").focus();
  await page.locator("#queueToggle").click();
  await page.locator("#prompt").fill("slow queue demo");
  await page.locator("#primaryButton").click();
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();
      await page.waitForTimeout(200);
    })(),
    app.wait("hold", binding.sessionId),
  ]);

  await page.locator("#prompt").fill("summarize after that");
  await page.locator("#primaryButton").click();

  const pending = page.locator('.pendingMessage[data-mode="followUp"]', {
    hasText: "summarize after that",
  });
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute(
    "aria-label",
    "Follow up: summarize after that",
  );
  await expect(
    page.locator(".message.user", { hasText: "summarize after that" }),
  ).toHaveCount(0);

  await Promise.all([
    expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 }),
    (async () => {
      expect(app.log("input", binding.sessionId).at(-1)).toMatchObject({
        text: "summarize after that",
        streamingBehavior: "followUp",
      });
      app.release("model");
    })(),
  ]);
  await expect(pending).toHaveCount(0);
  await expect(
    page.locator(".message.user", { hasText: "summarize after that" }),
  ).toBeVisible();

  const state = await app.idle(binding.sessionId);
  expect(app.requests(binding.sessionId)).toHaveLength(2);
  expect(
    app
      .requests(binding.sessionId)[1]!
      .messages.filter((row) => row.role === "user")
      .map((row) =>
        typeof row.content === "string"
          ? row.content
          : row.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join(""),
      ),
  ).toEqual(["slow queue demo", "summarize after that"]);
  expect(state.queue).toMatchObject({ steering: [], followUp: [] });
});
