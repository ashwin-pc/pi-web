import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test("selected preview loading and late completion cannot override explicit lane membership or search", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const since = new Date().toISOString();
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "pinned", since },
    { sessionId: "mock-older", lane: "pinned", since },
  ], sessionUnreadStates: [] });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requested!: () => void;
  const started = new Promise<void>(resolve => { requested = resolve; });
  await page.route("**/api/sessions/response-previews?*", async route => {
    const response = await route.fetch(); requested(); await gate;
    try { await route.fulfill({ response }); } catch { /* Scope change can abort stale hydration. */ }
  });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await started;
  const current = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  await expect(current).toBeVisible();
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]')).toBeHidden();
  await page.getByRole("searchbox", { name: "Search lanes" }).fill("nonmatching explicit search");
  await expect(current).toBeHidden();
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "parked", since },
    { sessionId: "mock-older", lane: "pinned", since },
  ] });
  release();
  await expect(current).toHaveAttribute("data-lane", "parked");
  await expect(current).toBeHidden();
  await page.getByRole("searchbox", { name: "Search lanes" }).fill("");
  await expect(current).toBeHidden();
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  await expect(current).toBeVisible();
  await expect(current.locator(".sessionLaneDrawerStatus")).toHaveText("Read");
});
