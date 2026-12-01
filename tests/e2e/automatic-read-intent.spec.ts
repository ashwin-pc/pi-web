import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
import { settleForAutomaticRead } from "./helpers/automaticRead.js";
const stamp = "2026-01-01T00:00:00.000Z";
const unreadIds = async (page: Page): Promise<string[]> => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
function readRequests(page: Page) { const result: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) result.push(request.postDataJSON()?.sessionId); }); return result; }
async function manualUnreadInOverview(page: Page, id = "mock-current", waitForServer = true) {
  const actions = page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"] .sessionLaneDrawerActions`);
  await actions.click();
  if (await page.locator(".sessionInspector").getByRole("button", { name: "Mark as read", exact: true }).isVisible()) {
    await page.locator(".sessionInspector").getByRole("button", { name: "Mark as read", exact: true }).click(); await actions.click();
  }
  await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
  await expect(page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"] .sessionLaneDrawerStatus`)).toHaveText("Unread");
  if (waitForServer) await expect.poll(() => unreadIds(page)).toContain(id);
}
async function holdMessages(page: Page, id: string) {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let count = 0;
  await page.route(/\/api\/messages(?:\?|$)/, async route => {
    if (new URL(route.request().url()).searchParams.get("sessionId") !== id) return route.continue();
    const response = await route.fetch(); count++; await gate; await route.fulfill({ response });
  });
  return { release, count: () => count };
}
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }, { sessionId: "mock-older", lane: "parked", since: stamp }] });
  const initialRead = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON()?.sessionId === "mock-current");
  await page.goto("/"); await initialRead;
});
for (const source of ["overview", "Recents", "tab"] as const) test(`local current manual unread from ${source} survives reveal/visibility/media and passive refresh`, async ({ page, context }) => {
  if (source === "overview") { await openAllLaneOverview(page); await manualUnreadInOverview(page); }
  else if (source === "Recents") {
    await page.setViewportSize({ width: 1280, height: 900 }); await page.locator("#sessionButton").click();
    await page.locator('.sessionItem[data-session-id="mock-current"] .sessionItemActionsBtn').click();
    await page.getByRole("menuitem", { name: "Mark as unread", exact: true }).click();
  } else {
    await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
    await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
  }
  const reads = readRequests(page);
  if (source === "overview") await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  if (source === "Recents") await page.locator("#sessionCloseButton").click();
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); delete (document as unknown as Record<string, unknown>).hidden; document.dispatchEvent(new Event("visibilitychange")); });
  await page.setViewportSize({ width: 800, height: 900 }); await page.setViewportSize({ width: 1280, height: 900 });
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/messages");
  await page.request.post("/api/mock/event", { data: { type: "state_changed", sessionId: "mock-current", sourceClientId: "passive-refresh-test" } }); await refreshed;
  expect(await unreadIds(page)).toContain("mock-current"); expect(reads).toEqual([]);
  const remote = await context.newPage(); await remote.goto("/?sessionId=mock-older"); await expect(remote.locator("#statusTitle")).toHaveText("Older mock session");
  await remote.locator("#sessionButton").click(); await expect(remote.locator('.sessionItem[data-session-id="mock-current"]')).toHaveClass(/\bunread\b/);
  await page.bringToFront(); expect(await unreadIds(page)).toContain("mock-current"); expect(reads).toEqual([]); await remote.close();
});
test("manual unread cancels a genuine deferred settlement before held refresh completion; new activity can read later", async ({ page }) => {
  await openAllLaneOverview(page); const held = await holdMessages(page, "mock-current");
  try {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } }); await expect.poll(held.count).toBeGreaterThan(0);
    await manualUnreadInOverview(page); const reads = readRequests(page); held.release(); await page.waitForTimeout(100);
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); expect(await unreadIds(page)).toContain("mock-current"); expect(reads).toEqual([]);
    await page.unroute(/\/api\/messages(?:\?|$)/); await settleForAutomaticRead(page);
    await expect.poll(() => unreadIds(page)).not.toContain("mock-current"); expect(reads).toEqual(["mock-current"]);
  } finally { held.release(); }
});
for (const target of ["mock-current", "mock-older"] as const) test(`held bootstrap/deep-link read for ${target} cannot undo a later local manual unread`, async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "all", layout: "list", showRead: true, search: "", scrollTop: 0 })));
  const held = await holdMessages(page, target);
  try {
    await page.goto(target === "mock-older" ? "/?sessionId=mock-older" : "/"); await expect.poll(held.count).toBeGreaterThan(0);
    await openAllLaneOverview(page); await manualUnreadInOverview(page, target); const reads = readRequests(page);
    held.release(); await page.waitForTimeout(100); await page.getByRole("button", { name: "Close session overview", exact: true }).click();
    expect(await unreadIds(page)).toContain(target); expect(reads).toEqual([]);
  } finally { held.release(); }
});
test("late bootstrap completion cannot bind to a later session or consume its manual unread", async ({ page }) => {
  const held = await holdMessages(page, "mock-current");
  try {
    await page.goto("/"); await expect.poll(held.count).toBeGreaterThan(0); await openAllLaneOverview(page);
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click(); await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await openAllLaneOverview(page); await manualUnreadInOverview(page, "mock-older"); const reads = readRequests(page);
    held.release(); await page.waitForTimeout(100); await page.getByRole("button", { name: "Close session overview", exact: true }).click();
    expect(await unreadIds(page)).toContain("mock-older"); expect(reads).toEqual([]);
  } finally { held.release(); }
});
test("already-enqueued automatic read then local manual unread keeps the later FIFO winner", async ({ page }) => {
  let release!: () => void, seen!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }), captured = new Promise<void>(resolve => { seen = resolve; });
  await page.route("**/api/session-ui-state/read", async route => { const response = await route.fetch(); seen(); await gate; await route.fulfill({ response }); });
  try {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } }); await captured;
    await openAllLaneOverview(page); await manualUnreadInOverview(page, "mock-current", false);
    release(); await expect.poll(() => unreadIds(page)).toContain("mock-current");
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await page.waitForTimeout(100); expect(await unreadIds(page)).toContain("mock-current");
  } finally { release(); }
});
