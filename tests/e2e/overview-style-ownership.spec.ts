import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.request.post("/api/mock/reset");
  const now = new Date().toISOString();
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }], sessionNotes: [{ sessionId: "mock-current", note: "A note must remain hidden in List", updatedAt: now }], sessionMarkers: [{ sessionId: "mock-current", color: "purple", updatedAt: now }] });
  await page.goto("/"); await openAllLaneOverview(page);
});
test("display return Cards reuse familiar inset highlight independently of running focus animations", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  const border = () => card.evaluate(el => { const style = getComputedStyle(el), rect = el.getBoundingClientRect(); return { shadow: style.boxShadow, border: style.borderColor, width: rect.width, height: rect.height }; });
  const idle = await border(); expect(idle.shadow).not.toBe("none"); await expect(card).not.toHaveClass(/\bcurrent\b/); await expect(card).toHaveClass(/return-target/);
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-current", runtime: { loaded: true, isRunning: true, isStreaming: true, isRetrying: false, isCompacting: false, pendingMessageCount: 0 } } });
  await expect(card).toHaveClass(/running/);
  const before = await border(); expect(before.width).toBe(idle.width); expect(before.height).toBe(idle.height);
  for (const animation of ["fireworks", "pulse", "glow"]) {
    await page.locator("html").evaluate((el, value) => { el.dataset.loadingAnimation = value; }, animation);
    await card.locator(".sessionLaneDrawerItem").focus(); expect(await border()).toEqual(before);
    const borderOwners = await card.evaluate(el => el.getAnimations().filter(value => value.effect instanceof KeyframeEffect && value.effect.target === el).flatMap(value => (value.effect as KeyframeEffect).getKeyframes()).some(frame => "boxShadow" in frame || "borderColor" in frame));
    expect(borderOwners).toBe(false);
    await page.waitForTimeout(60); expect(await border()).toEqual(before);
  }
});
test("lifted List card keeps row geometry hidden metadata and right-edge waiting ribbon", async ({ page }) => {
  await page.request.post("/api/mock/event", { data: { type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: ["remote-session"] } });
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "remote-session", runtime: { loaded: true, isRunning: false, isStreaming: false, isRetrying: false, isCompacting: false, pendingMessageCount: 1 } } });
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'), handle = card.locator(".sessionLaneDragHandle");
  await expect(card.locator(".auroraRibbon")).toHaveCount(1);
  const metrics = () => card.evaluate(el => { const rect = el.getBoundingClientRect(), status = el.querySelector(".sessionLaneDrawerStatus")!.getBoundingClientRect(), ribbon = el.querySelector(".auroraRibbon")!.getBoundingClientRect(), style = getComputedStyle(el); return { height: rect.height, color: style.color, background: style.backgroundColor, first: getComputedStyle(el.querySelector(".sessionLaneDrawerItemFirstMessage")!).display, note: getComputedStyle(el.querySelector(".sessionLaneDrawerItemNote")!).display, statusRight: Math.round(rect.right - status.right), ribbonRight: Math.round(rect.right - ribbon.right), ribbonWidth: ribbon.width }; });
  const original = await metrics(), box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 25, { steps: 5 });
  await expect(card).toHaveClass(/dragging/); await expect(card.locator("xpath=..")).toHaveClass(/sessionLaneDrawerBackdrop/);
  const lifted = await metrics(); expect(lifted.first).toBe("none"); expect(lifted.note).toBe("none"); expect(lifted.height).toBe(original.height); expect(lifted.color).toBe(original.color); expect(lifted.background).toBe(original.background); expect(lifted.ribbonWidth).toBe(original.ribbonWidth); expect(lifted.ribbonRight).toBe(original.ribbonRight); expect(lifted.statusRight).toBe(original.statusRight);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }))); await page.mouse.up(); await page.mouse.move(0, 0);
  await expect(card).not.toHaveClass(/dragging|reorder-pressed/); await expect(page.locator(".sessionLaneDrawerDropSlot")).toHaveCount(0); expect(await metrics()).toEqual(original);
});
