import { expect, test } from "@playwright/test";
import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
test("metadata overview reuses canonical running/waiting/unread activity and reduced-motion styles", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }] });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  const runtime = (isRunning: boolean, pendingMessageCount = 0) => ({ loaded: true, isRunning, isStreaming: isRunning, isRetrying: false, isCompacting: false, pendingMessageCount });
  await page.request.post("/api/mock/event", { data: { type: "settlement_dependencies_changed", sessionId: "mock-current", childIds: ["remote-session"] } });
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "remote-session", runtime: runtime(false, 1) } });
  await page.getByRole("button", { name: /^Session overview — / }).click();
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]'); const tab = page.locator('.sessionBarTab[data-session-id="mock-current"]');
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Waiting"); await expect(card.locator(".auroraRibbon")).toHaveCount(1); await expect(card).not.toHaveClass(/\bunread\b/);
  expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName)).toBe(await tab.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName));
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(true) } });
  await expect(card.locator(".sessionLaneDrawerStatus")).toHaveText("Running"); await expect(card.locator(".sessionBarTabSpark")).toHaveCount(12); await expect(card.locator(".auroraRibbon")).toHaveCount(0);
  for (const animation of ["fireworks", "pulse", "glow"]) {
    await page.locator("html").evaluate((el, value) => { el.dataset.loadingAnimation = value; }, animation);
    const styles = async (selector: string) => page.locator(selector).evaluate(el => ({ before: getComputedStyle(el, "::before").animationName, after: getComputedStyle(el, "::after").animationName, spark: getComputedStyle(el.querySelector(".sessionBarTabSpark")!).animationName }));
    expect(await styles('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toEqual(await styles('.sessionBarTab[data-session-id="mock-current"]'));
  }
  await page.emulateMedia({ reducedMotion: "reduce" }); expect(await card.evaluate(el => getComputedStyle(el, "::before").animationName)).toBe("none");
  await page.request.post("/api/mock/event", { data: { type: "session_runtime_changed", sessionId: "mock-current", runtime: runtime(false) } });
  await expect(card.locator(".auroraRibbon")).toHaveCount(1); expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 }); await showOverviewOptions(page); await page.getByRole("button", { name: "List", exact: true }).click();
    expect(await page.locator(".sessionLaneDrawer").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const bounds = (await card.boundingBox())!, ribbon = (await card.locator(".auroraRibbon").boundingBox())!;
    expect(Math.abs(bounds.x + bounds.width - ribbon.x - ribbon.width)).toBeLessThanOrEqual(1);
    expect(await card.locator(".auroraRibbon").evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  }
});
