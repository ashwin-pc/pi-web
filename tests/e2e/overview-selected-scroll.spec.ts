import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test("fresh overview reveals selected once without overriding later scroll or explicit bucket", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.request.post("/api/mock/reset");
  const now = new Date().toISOString();
  const ids = Array.from({ length: 24 }, (_, i) => `scroll-fixture-${i}`);
  await seedSessionUiState(page, {
    lanes: [...ids, "mock-current"].map(sessionId => ({ sessionId, lane: "pinned", since: now })),
    sessionUnreadStates: ids.map(sessionId => ({ sessionId, unreadAt: now })),
    sessionMarkers: [{ sessionId: "mock-current", color: "purple", updatedAt: now }],
  });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  const body = page.locator(".sessionLaneDrawerBody");
  const selected = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  await expect(selected).toBeInViewport();
  expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const savedScroll = await body.evaluate(el => el.scrollTop);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).scrollTop)).toBe(savedScroll);
  await page.reload();
  await expect(selected).toBeInViewport();
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(savedScroll);
  await body.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  await expect(selected.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  const previewRequests: string[] = [];
  page.on("request", request => { if (request.url().includes("/response-previews?")) previewRequests.push(request.url()); });
  await page.getByRole("button", { name: "List", exact: true }).click();
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  await page.getByRole("button", { name: "Filter lanes by bucket", exact: true }).click();
  await page.getByRole("button", { name: "Show Green bucket", exact: true }).click();
  await expect(selected).toBeHidden();
  await expect(selected).not.toBeInViewport();
  await page.reload();
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
  await expect(page.locator('.sessionLaneDrawerBucketFilters [aria-label="Show Green bucket"]')).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toBeHidden();
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await expect(selected).toBeHidden();
  await expect(selected).not.toBeInViewport();
  expect(previewRequests).toEqual([]); // List and its hidden retained cards never hydrate.
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
});
