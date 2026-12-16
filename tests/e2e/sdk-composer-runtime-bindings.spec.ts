import { record } from "../fixtures/scriptedHost.js";
import { openScriptedPage, pageSettings } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import {
  exactAttempt,
  expect,
  sentOnce,
  test,
} from "./helpers/scriptedProviderTest.js";

test("compact stop aborts streaming with one click", async ({
  sdkApp: app,
  page,
}) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.quietRuntime,
    pageSettings.stop,
  );
  let abortRequests = 0;
  await page.route("**/api/abort", async (route) => {
    abortRequests += 1;
    await route.continue();
  });

  await page.locator("#prompt").fill("quiet runtime");
  await page.locator("#primaryButton").click();

  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();

      await page.locator("#prompt").focus();
      await page.locator("#messages").click({ position: { x: 4, y: 4 } });
      await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
    })(),
    app.wait("hold", binding.sessionId),
  ]);

  await page.locator("#stopButton").click();

  await expect.poll(() => abortRequests).toBe(1);
  await page.waitForTimeout(100);
  expect(abortRequests).toBe(1);
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 3000 });

  // Only the actual UI Stop initiated cancellation; no release or API-abort preemption.
  await app.wait(
    "response",
    binding.sessionId,
    (row) => row.turn === 0 && row.stopReason === "aborted",
  );
  await app.idle(binding.sessionId);
  expect(
    app
      .log("response", binding.sessionId)
      .some((row) => row.turn === 0 && row.stopReason === "stop"),
  ).toBe(false);
  const messages = await sentOnce(app, binding);
  expect(
    messages.some(
      (message) =>
        message.role === "assistant" &&
        record(message.raw).stopReason === "aborted",
    ),
  ).toBe(true);
  exactAttempt(app, binding, "aborted");
});

test("open drawer + one streaming turn makes at most two /api/sessions requests", async ({
  sdkApp: app,
  page,
}) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.budgetRegression,
    undefined,
  );

  await expect(page.locator("#connectionStatus")).toBeHidden();

  let sessionListRequests = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/sessions")
      sessionListRequests += 1;
  });

  // Counter stays live from before the drawer click: drawer-open fetch (1) +
  // terminal reconciliation (1) must total <= 2.
  await page.locator("#sessionButton").click();
  await expect(page.locator("#sessionDrawer")).toBeVisible();

  const isOverlayMode = (page.viewportSize()?.width || 0) <= 1024;
  if (isOverlayMode) {
    // In overlay mode the drawer covers the composer, so close it before the
    // prompt is sent (realistic flow). The message_end refresh is then gated
    // off by the hidden-drawer check, keeping the budget trivially low.
    await page.locator("#sessionCloseButton").click();
    await expect(page.locator("#sessionDrawer")).toBeHidden();
  }

  // One basic streaming turn, with one actual SDK message_end.
  await page.locator("#prompt").fill("budget regression");
  await page.locator("#primaryButton").click();
  await expect(
    page.locator(".message.assistant", { hasText: "Mock response." }).last(),
  ).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 });

  // Allow terminal reconciliation to land before asserting the budget.
  await page.waitForTimeout(600);
  expect(sessionListRequests).toBeLessThanOrEqual(2);

  await app.wait(
    "response",
    binding.sessionId,
    (row) => row.turn === 0 && row.stopReason === "stop",
  );
  await app.idle(binding.sessionId);
  const messages = await sentOnce(app, binding);
  expect(
    messages
      .filter((message) => message.role === "assistant")
      .map((message) => message.text),
  ).toEqual(["Mock response."]);
  exactAttempt(app, binding, "done");
});
