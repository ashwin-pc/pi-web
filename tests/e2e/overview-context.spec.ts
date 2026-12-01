import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

test("missing return selects a valid remembered focused-lane session from fresh metadata", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }, { sessionId: "mock-older", lane: "parked", since: "2026-01-01T00:00:00.000Z" }] });
  await seedOverviewHistory(page, { lane: "all", showRead: true }, "deleted-return");
  await page.addInitScript(() => localStorage.setItem("pi-web-session-lane-focus", JSON.stringify({ lane: "parked", sessions: { parked: "mock-older" } })));
  const opened: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/sessions/open")) opened.push(request.postDataJSON().sessionId); });
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session"); expect(opened).toEqual(["mock-older"]);
});

for (const returnSessionId of ["mock-current", ""]) test(`overview file panel uses explicit return context or unavailable, never default (return=${returnSessionId})`, async ({ page }) => {
  await page.request.post("/api/mock/reset"); await seedOverviewHistory(page, {}, returnSessionId);
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  const files: URL[] = []; const forbidden: string[] = [];
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/files/")) files.push(url); if (["/api/state", "/api/messages", "/api/session-ui-state/read"].includes(url.pathname)) forbidden.push(url.pathname); });
  await page.locator("#filesButton").evaluate((button: HTMLButtonElement) => button.click()); await expect(page.locator("#filesPanel")).toBeVisible();
  if (returnSessionId) { await expect.poll(() => files.length).toBeGreaterThan(0); expect(files.every(url => url.searchParams.get("sessionId") === returnSessionId)).toBe(true); }
  else { await expect(page.locator("#filesPanel")).toContainText("Session context is unavailable"); expect(files).toEqual([]); }
  await expect(page.locator("body")).toHaveAttribute("data-main-view", "overview"); await expect(page.locator("#messages")).toBeHidden(); expect(forbidden).toEqual([]);
});
