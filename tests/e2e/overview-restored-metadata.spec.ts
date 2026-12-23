import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

async function seedRestoredOverview(page: Page, lane: "parked" | "bookmarks", search = "") {
  await page.request.post("/api/mock/reset");
  const now = new Date().toISOString();
  await seedSessionUiState(page, {
    lanes: [{ sessionId: "mock-older", lane, since: now }, { sessionId: "mock-current", lane: lane === "parked" ? "bookmarks" : "parked", since: now }],
    sessionOrigins: [], sessionUnreadStates: [{ sessionId: "mock-current", unreadAt: now }],
  });
  await seedOverviewHistory(page, { lane, search, layout: "cards", showRead: true, scrollTop: 0 });
  // The overview shows the window in front, which is restored from the remembered focus.
  await page.addInitScript(lane => { localStorage.setItem("pi-web-session-drawer-open", "false"); localStorage.setItem("pi-web-session-lane-focus", JSON.stringify({ lane, sessions: {} })); }, lane);
}
async function holdMetadata(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  await page.route(/\/api\/sessions(?:\?|$)/, async route => {
    count++;
    const response = await route.fetch(); await gate;
    try { await route.fulfill({ response }); } catch { /* Navigation may discard the previous document's read. */ }
  });
  return { release, count: () => count };
}
for (const [lane, search] of [["parked", "older mock"], ["bookmarks", "mobile composer"]] as const) {
  test(`saved-open ${lane} acquires title/first-message metadata for persisted search without manual reopen`, async ({ page }) => {
    await seedRestoredOverview(page, lane, search); const held = await holdMetadata(page);
    const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.url()); });
    try {
      await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
      await expect(page.locator("#sessionDrawer")).toBeHidden();
      const older = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]');
      await expect(older).toBeHidden();
      await expect.poll(held.count).toBe(1);
      const laneTab = page.getByRole("tab", { name: lane === "parked" ? "Parked" : "Bookmarks", exact: true });
      await expect(laneTab).toHaveAttribute("aria-selected", "true");
      held.release();
      await expect(older).toBeVisible();
      await expect(older.locator(".sessionLaneDrawerItemTitle")).toHaveText("Older mock session");
      await expect(older.locator(".sessionLaneDrawerItemFirstMessage")).toHaveText("Review the mobile composer layout");
      await expect(page.getByRole("searchbox")).toHaveValue(search);
      await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeHidden();
      await expect(laneTab).toHaveAttribute("aria-selected", "true");
      expect(reads).toEqual([]);
      await page.getByRole("searchbox").fill("");
      await expect(older).toBeVisible();
      await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]')).toBeHidden();
    } finally { held.release(); }
  });
}
test("late restored metadata patches only content and preserves newer controls and focus", async ({ page }) => {
  await seedRestoredOverview(page, "parked", "older mock"); const held = await holdMetadata(page);
  try {
    await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect.poll(held.count).toBe(1);
    await showOverviewOptions(page);
    const search = page.getByRole("searchbox"); await search.fill("composer layout");
    await page.getByRole("button", { name: "List", exact: true }).click(); await search.focus();
    const body = page.locator(".sessionLaneDrawerBody"); const scroll = await body.evaluate(el => el.scrollTop);
    held.release();
    await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]')).toBeVisible();
    await expect(search).toHaveValue("composer layout"); await expect(search).toBeFocused();
    await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
    expect(await body.evaluate(el => el.scrollTop)).toBe(scroll);
  } finally { held.release(); }
});
for (const intent of ["close", "deep link"] as const) test(`late restored metadata cannot override ${intent} intent`, async ({ page }) => {
  await seedRestoredOverview(page, "bookmarks", "older mock"); const held = await holdMetadata(page);
  try {
    await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect.poll(held.count).toBe(1);
    if (intent === "close") await page.getByRole("button", { name: "Close session overview", exact: true }).click();
    else {
      const read = page.waitForRequest(request => request.url().endsWith("/api/session-ui-state/read") && request.postDataJSON()?.sessionId === "mock-older");
      await page.goto("/?sessionId=mock-older"); await read;
      await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    }
    if (intent === "close") await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    else await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    held.release();
    await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    if (intent === "close") expect(await page.evaluate(() => history.state.piWebMainView.kind)).toBe("conversation");
    else await expect(page).toHaveURL(/sessionId=mock-older/);
  } finally { held.release(); }
});
test("failed metadata leaves inactive overview with a visible retry error instead of opening a default session", async ({ page }) => {
  await seedRestoredOverview(page, "parked");
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  let requests = 0;
  await page.route(/\/api\/sessions(?:\?|$)/, route => { requests++; return route.fulfill({ status: 503, body: "metadata unavailable" }); });
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect.poll(() => requests).toBeGreaterThanOrEqual(1);
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.url()); });
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator(".overviewNavigationError")).toContainText("metadata unavailable");
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); expect(reads).toEqual([]); expect(errors).toEqual([]);
});
