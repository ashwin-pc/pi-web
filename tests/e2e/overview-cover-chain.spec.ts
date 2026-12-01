import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
const now = "2026-01-01T00:00:00.000Z";
const ids = async (page: Page): Promise<string[]> => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((value: { sessionId: string }) => value.sessionId);
async function markUnread(page: Page, id = "mock-current") {
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: id } });
}
function reads(page: Page) { const result: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) result.push(request.postDataJSON()?.sessionId); }); return result; }
async function holdOlderOpen(page: Page, fail = false) {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let count = 0;
  await page.route("**/api/sessions/open", async route => {
    if (route.request().postDataJSON()?.sessionId !== "mock-older") return route.continue();
    count++; await gate;
    if (fail) await route.fulfill({ status: 503, body: "controlled activation failure" }); else await route.continue();
  });
  return { release, count: () => count };
}
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }, { sessionId: "mock-older", lane: "parked", since: now }] });
  await page.goto("/"); await openAllLaneOverview(page); await markUnread(page);
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread");
});
for (const lane of ["pinned", "bookmarks"] as const) test(`${lane} heading opens its selected session or stays in overview when empty`, async ({ page }) => {
  const read = reads(page); let opens = 0; page.on("request", request => { if (new URL(request.url()).pathname === "/api/sessions/open") opens++; });
  await page.locator(`.sessionLaneDrawerSection[data-lane="${lane}"] .sessionLaneDrawerHeading`).click();
  if (lane === "pinned") {
    await expect.poll(() => ids(page)).not.toContain("mock-current"); expect(read).toEqual(["mock-current"]); expect(opens).toBe(1);
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  } else {
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); expect(await ids(page)).toContain("mock-current"); expect(read).toEqual([]); expect(opens).toBe(0);
  }
});
test("Recents cover chain clears server unread and a remote tab after actual reveal", async ({ page, context }) => {
  const remote = await context.newPage();
  await remote.goto("/?sessionId=mock-older"); await expect(remote.locator("#statusTitle")).toHaveText("Older mock session");
  await remote.locator("#sessionButton").click();
  const remoteCurrent = remote.locator('.sessionItem[data-session-id="mock-current"]'); await expect(remoteCurrent).toHaveClass(/\bunread\b/);
  await page.bringToFront(); const read = reads(page);
  await page.getByRole("button", { name: "Recents", exact: true }).click(); await expect(page.locator("#sessionDrawer")).toBeVisible();
  expect(await ids(page)).toContain("mock-current"); expect(read).toEqual([]); await expect(remoteCurrent).toHaveClass(/\bunread\b/);
  await page.locator("#sessionCloseButton").click(); expect(await ids(page)).toContain("mock-current");
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect.poll(() => ids(page)).not.toContain("mock-current");
  await expect(remoteCurrent).not.toHaveClass(/\bunread\b/); expect(read).toEqual(["mock-current"]);
  await remote.close();
});
test("Recents overlay-to-pane mode change reconciles actual visibility", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByRole("button", { name: "Recents", exact: true }).click(); expect(await ids(page)).toContain("mock-current");
  const read = reads(page); await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator("#sessionDrawer")).toBeVisible(); expect(await ids(page)).toContain("mock-current"); expect(read).toEqual([]);
  await page.setViewportSize({ width: 800, height: 900 }); await page.locator("#sessionCloseButton").click();
  expect(await ids(page)).toContain("mock-current"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect.poll(() => ids(page)).not.toContain("mock-current");
});
test("held activation cannot read behind reopened overview; dismiss reads only settled target", async ({ page }) => {
  await markUnread(page, "mock-older"); const held = await holdOlderOpen(page); const read = reads(page);
  try {
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click(); await expect.poll(held.count).toBe(1);
    expect(await ids(page)).toEqual(expect.arrayContaining(["mock-current", "mock-older"])); expect(read).toEqual([]);
    await openAllLaneOverview(page); held.release();
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect(page.locator("#statusTitle")).toBeHidden(); await page.waitForTimeout(100);
    expect(await ids(page)).toEqual(expect.arrayContaining(["mock-current", "mock-older"])); expect(read).toEqual([]);
    await page.getByRole("button", { name: "Close session overview", exact: true }).click();
    await expect.poll(() => ids(page)).not.toContain("mock-older"); expect(await ids(page)).toContain("mock-current"); expect(read).toEqual(["mock-older"]);
  } finally { held.release(); }
});
test("superseded held activation never replays a read for its obsolete target", async ({ page }) => {
  await markUnread(page, "mock-older"); const held = await holdOlderOpen(page); const read = reads(page);
  try {
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click(); await expect.poll(held.count).toBe(1);
    await openAllLaneOverview(page); await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();
    await expect.poll(() => ids(page)).not.toContain("mock-current"); held.release(); await page.waitForTimeout(150);
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session"); expect(await ids(page)).toContain("mock-older"); expect(read).not.toContain("mock-older");
  } finally { held.release(); }
});
for (const reopen of [false, true]) test(`failed activation never invents a read for the restored session (reopen=${reopen})`, async ({ page }) => {
  // A manual A unread must survive failed B; rollback is not a successful open.
  await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();
  await page.locator(".sessionInspector").getByRole("button", { name: "Mark as read", exact: true }).click();
  await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();
  await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
  await markUnread(page, "mock-older"); const held = await holdOlderOpen(page, true); const read = reads(page);
  try {
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click(); await expect.poll(held.count).toBe(1);
    if (reopen) await openAllLaneOverview(page);
    held.release(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    if (!reopen) await expect(page.locator(".overviewNavigationError")).toContainText("controlled activation failure");
    else await page.waitForTimeout(100);
    expect(await ids(page)).toContain("mock-current"); expect(await ids(page)).toContain("mock-older"); expect(read).toEqual([]);
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();
    await expect.poll(() => ids(page)).not.toContain("mock-current"); expect(await ids(page)).toContain("mock-older"); expect(read).toEqual(["mock-current"]);
  } finally { held.release(); }
});
test("hidden exit still opens the session, while explicit overview Mark read remains intentional", async ({ page }) => {
  await markUnread(page, "mock-older"); const read = reads(page);
  await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerActions').click();
  await page.locator(".sessionInspector").getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect.poll(() => ids(page)).not.toContain("mock-older"); expect(await ids(page)).toContain("mock-current"); expect(read).toEqual(["mock-older"]);
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect.poll(() => ids(page)).not.toContain("mock-current");
  await page.evaluate(() => { delete (document as unknown as Record<string, unknown>).hidden; document.dispatchEvent(new Event("visibilitychange")); });
  await expect.poll(() => ids(page)).not.toContain("mock-current"); expect(read).toEqual(["mock-older", "mock-current"]);
});
