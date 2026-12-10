import { test, expect, exactAttempt, sentOnce } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { record } from "../fixtures/scriptedProviderHostApp.js";

test("base-3ebff6c21c44 send-stop:64-85 compact stop aborts streaming with one click", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "quietRuntime", "stop");
  const { binding } = owner;
  let abortRequests = 0;
  await page.route("**/api/abort", async (route) => {
    abortRequests += 1;
    await route.continue();
  });

  await page.locator("#prompt").fill("quiet runtime");
  await page.locator("#primaryButton").click();
  // Preserve original first visibility clock and subsequent layout sequence while SDK enters.
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();

      await page.locator("#prompt").focus();
      await page.locator("#messages").click({ position: { x: 4, y: 4 } });
      await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
    })(),
    app.control.waitMarker(binding.sessionId, 1, "held"),
  ]);

  await page.locator("#stopButton").click();

  await expect.poll(() => abortRequests).toBe(1);
  await page.waitForTimeout(100);
  expect(abortRequests).toBe(1);
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 3000 });

  // Only the actual UI Stop initiated cancellation; no release or API-abort preemption.
  await app.control.waitMarker(binding.sessionId, 1, "aborted");
  await app.idle(binding.sessionId);
  expect(app.control.has(binding.sessionId, 1, "done")).toBe(false);
  const messages = await sentOnce(app, binding);
  expect(messages.some(message => message.role === "assistant" && record(message.raw).stopReason === "aborted")).toBe(true);
  exactAttempt(app, binding, "aborted");
});

test("base-5330d178803b send-stop:106-137 both stop and send buttons visible when streaming with text typed", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "quietRuntime", "stop");
  const { binding } = owner;
  await page.locator("#prompt").fill("quiet runtime");
  await page.locator("#primaryButton").click();

  // Keep the old DOM sequence immediate; readiness cannot postpone either old observer.
  await Promise.all([
    (async () => {
      await expect(page.locator("#stopButton")).toBeVisible();

      // type into the prompt while streaming
      await page.locator("#prompt").fill("steer it this way");

      // Read both controls in one browser frame. Separate locator calls can straddle
      // a composer layout update and pair a stale visibility assertion with a
      // hidden element's null bounding box.
      await expect.poll(() => page.locator(".composerFooter").evaluate((footer) => {
        const stop = footer.querySelector<HTMLButtonElement>("#stopButton");
        const send = footer.querySelector<HTMLButtonElement>("#primaryButton");
        if (!stop || !send) return false;
        const stopStyle = getComputedStyle(stop);
        const sendStyle = getComputedStyle(send);
        const stopBox = stop.getBoundingClientRect();
        const sendBox = send.getBoundingClientRect();
        return stopStyle.display !== "none" &&
          stopStyle.visibility !== "hidden" &&
          sendStyle.display !== "none" &&
          sendStyle.visibility !== "hidden" &&
          stopBox.width > 0 && stopBox.height > 0 &&
          sendBox.width > 0 && sendBox.height > 0 &&
          !send.disabled &&
          Math.abs(stopBox.x + stopBox.width - sendBox.x) <= 1 &&
          stopStyle.borderRightWidth === "0px" &&
          sendStyle.borderLeftWidth === "0px";
      })).toBe(true);
    })(),
    app.control.waitMarker(binding.sessionId, 1, "held"),
  ]);

  // Presentation-only case: normal SDK cleanup AFTER both old oracles, not a UI Stop claim.
  expect(await app.abort(binding.sessionId)).toMatchObject({ ok: true, idle: true, pendingMessageCount: 0 });
  await app.control.waitMarker(binding.sessionId, 1, "aborted");
  expect(app.control.has(binding.sessionId, 1, "done")).toBe(false);
  await sentOnce(app, binding);
  exactAttempt(app, binding, "aborted");
});

test("base-435ae1c2048b session-refresh-budget:15-44 open drawer + one streaming turn makes at most two /api/sessions requests", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "budgetRegression", "reset-only");
  // Original session-refresh-budget beforeEach observer, not send-stop or pi-web settings.
  await expect(page.locator("#connectionStatus")).toBeHidden();

  let sessionListRequests = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/sessions") sessionListRequests += 1;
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
  await expect(page.locator(".message.assistant", { hasText: "Mock response." }).last()).toBeVisible();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 });

  // Allow terminal reconciliation to land before asserting the budget.
  await page.waitForTimeout(600);
  expect(sessionListRequests).toBeLessThanOrEqual(2);

  await app.control.waitMarker(owner.binding.sessionId, 1, "done");
  await app.idle(owner.binding.sessionId);
  const messages = await sentOnce(app, owner.binding);
  expect(messages.filter(message => message.role === "assistant").map(message => message.text)).toEqual(["Mock response."]);
  exactAttempt(app, owner.binding, "done");
});
