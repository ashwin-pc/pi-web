import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
const stamp = "2026-01-01T00:00:00.000Z";
const unreadIds = async (page: Page): Promise<string[]> => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }, { sessionId: "mock-older", lane: "parked", since: stamp }] });
  const initialRead = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-current");
  await page.goto("/?sessionId=mock-current"); await initialRead; await page.waitForLoadState("networkidle");
});
for (const source of ["Recents", "tab"] as const) test(`ordinary conversation manual unread from ${source} survives passive refresh and panel/visibility changes`, async ({ page, context }) => {
  if (source === "Recents") {
    await page.locator("#sessionButton").click(); await page.locator('.sessionItem[data-session-id="mock-current"] .sessionItemActionsBtn').click();
    await page.getByRole("menuitem", { name: "Mark as unread", exact: true }).click(); await page.locator("#sessionCloseButton").click();
  } else {
    await page.locator('.sessionBarTab[data-session-id="mock-current"]').click({ button: "right" });
    await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
  }
  await expect.poll(() => unreadIds(page)).toContain("mock-current");
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.url()); });
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await page.setViewportSize({ width: 800, height: 900 }); await page.setViewportSize({ width: 1280, height: 900 });
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/messages");
  await page.request.post("/api/mock/event", { data: { type: "state_changed", sessionId: "mock-current", sourceClientId: "passive-refresh-test" } }); await refreshed;
  expect(await unreadIds(page)).toContain("mock-current"); expect(reads).toEqual([]);
  const remote = await context.newPage(); await remote.goto("/?sessionId=mock-older"); await expect(remote.locator("#statusTitle")).toHaveText("Older mock session");
  await remote.locator("#sessionButton").click(); await expect(remote.locator('.sessionItem[data-session-id="mock-current"]')).toHaveClass(/\bunread\b/); await remote.close();
});
test("queued conversation read then manual unread keeps FIFO until a newer actual session open", async ({ page }) => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/session-ui-state/read", async route => { const response = await route.fetch(); entered(); await gate; await route.fulfill({ response }); });
  try {
    await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type: "agent_settled" } } }); await held;
    await openAllLaneOverview(page); await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();
    await page.locator(".sessionInspector").getByRole("button", { name: "Mark as unread", exact: true }).click();
    release(); await expect.poll(() => unreadIds(page)).toContain("mock-current");
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
  } finally { release(); }
});
