import { expect, test } from "@playwright/test";
import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

for (const mode of ["Cards", "List"]) test(`${mode}: inactive return target bypasses only the read filter, never explicit filters`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [
    { sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() },
    { sessionId: "mock-older", lane: "pinned", since: new Date().toISOString() },
    { sessionId: "remote-session", lane: "parked", since: new Date().toISOString() },
  ], sessionUnreadStates: [] });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Session overview — / }).click(); await showOverviewOptions(page); await page.getByRole("button", { name: mode, exact: true }).click();
  const previous = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  const older = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
  const read = page.getByRole("button", { name: "Show read", exact: true });
  await expect(read).toHaveAttribute("aria-pressed", "false"); await expect(previous).toBeVisible(); await expect(previous).toHaveClass(/return-target/); await expect(older).toBeHidden();
  await expect(page.locator(".sessionLaneDrawerCard.current,.sessionBarTab.active")).toHaveCount(0);
  await read.click(); await expect(previous).toBeVisible(); await expect(older).toBeVisible();
  await expect(previous.locator(".sessionLaneDrawerStatus")).toHaveText("Read");
  const search = page.getByRole("searchbox", { name: "Search this window" });
  await search.fill("does not match any session"); await expect(previous).toBeHidden(); await search.fill(""); await expect(previous).toBeVisible();
  await page.getByRole("tab", { name: "Parked", exact: true }).click(); await expect(previous).toBeHidden();
  await page.getByRole("tab", { name: "Pinned", exact: true }).click(); await expect(previous).toBeVisible();
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-older" } });
  await read.click(); await expect(previous).toBeVisible(); await expect(older).toBeVisible();
  await expect(older.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
});
