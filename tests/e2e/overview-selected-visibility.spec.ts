import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

for (const mode of ["Cards", "List"]) test(`${mode}: selected read session bypasses only the default unread gate`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() },
    { sessionId: "mock-older", lane: "pinned", since: new Date().toISOString() },
    { sessionId: "remote-session", lane: "parked", since: new Date().toISOString() },
  ], sessionUnreadStates: [] });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("button", { name: mode, exact: true }).click();
  const current = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  const older = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
  await expect(page.getByRole("button", { name: "Show read", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(current).toBeVisible();
  await expect(current.locator(".sessionLaneDrawerStatus")).toHaveText("Read");
  await expect(older).toBeHidden();
  const search = page.getByRole("searchbox", { name: "Search lanes" });
  await search.fill("does not match any session"); await expect(current).toBeHidden();
  await search.fill(""); await expect(current).toBeVisible();
  await page.getByRole("tab", { name: "Parked", exact: true }).click(); await expect(current).toBeHidden();
  await page.getByRole("tab", { name: "All lanes", exact: true }).click(); await expect(current).toBeVisible(); await expect(older).toBeHidden();
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-older" } });
  await expect(older).toBeVisible();
  // Merely previewing must not clear unread state, even across hydration.
  await expect(older.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  await page.waitForTimeout(200);
  await expect(older.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
});
