import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { sessionDrawerAutoCloseQuery } from "../../src/layout/responsive.js";
async function boot(page: Page) {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }] });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
}
async function holdHydration(page: Page) {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route(/\/api\/messages(?:\?|$)/, async route => { const response = await route.fetch(); entered(); await gate; await route.fulfill({ response }); });
  return { release, held };
}

test("same-session selection records one loading entry before overlay close; Back restores Recents without reopening", async ({ page }) => {
  await boot(page); await page.locator("#sessionButton").click(); await expect(page.locator("#sessionDrawer")).toBeVisible();
  const before = await page.evaluate(() => history.length);
  const opened = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-current");
  await page.locator('.sessionItem[data-session-id="mock-current"] .sessionItemNavBtn').click(); await opened; await page.waitForLoadState("networkidle");
  const overlay = await page.evaluate(query => matchMedia(query).matches, sessionDrawerAutoCloseQuery);
  expect(await page.evaluate(() => history.length)).toBe(before + (overlay ? 1 : 0));
  if (overlay) await expect(page.locator("#sessionDrawer")).toBeHidden(); else await expect(page.locator("#sessionDrawer")).toBeVisible();
  const later: string[] = []; page.on("request", request => { const path = new URL(request.url()).pathname; if (["/api/sessions/open", "/api/session-ui-state/read"].includes(path)) later.push(path); });
  await page.goBack();
  if (overlay) await expect(page.locator("#sessionDrawer")).toBeVisible(); else await expect(page.locator("#sessionDrawer")).toBeHidden();
  await expect(page.locator("#messages")).toBeVisible(); expect(later).toEqual([]);
});

test("different-session selection preserves the prior Recents entry and traversal does not auto-close it", async ({ page }) => {
  await boot(page); await page.locator("#sessionButton").click(); await expect(page.locator("#sessionDrawer")).toBeVisible();
  const before = await page.evaluate(() => history.length);
  const olderRead = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-older");
  await page.locator('.sessionItem[data-session-id="mock-older"] .sessionItemNavBtn').click(); await olderRead;
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  const currentRead = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-current");
  await page.goBack(); await currentRead; await expect(page.locator("#sessionDrawer")).toBeVisible(); await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
});

test("Recents reopened during new-session hydration is not closed by late completion", async ({ page }) => {
  await boot(page); const held = await holdHydration(page);
  try {
    await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click()); await held.held;
    await expect(page).not.toHaveURL(/sessionId=mock-current/);
    await page.locator("#sessionButton").click(); await expect(page.locator("#sessionDrawer")).toBeVisible();
    held.release(); await page.waitForLoadState("networkidle"); await expect(page.locator("#sessionDrawer")).toBeVisible();
  } finally { held.release(); }
});

test("pane closed during new-session hydration stays closed, with prior Recents entry intact", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 }); await boot(page);
  await page.locator("#sessionButton").click(); await expect(page.locator("#sessionDrawer")).toBeVisible(); const held = await holdHydration(page);
  try {
    await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click()); await held.held;
    await expect(page.locator("#sessionDrawer")).toBeVisible(); await page.locator("#sessionCloseButton").click();
    held.release(); await page.waitForLoadState("networkidle"); await expect(page.locator("#sessionDrawer")).toBeHidden();
    const restoredRead = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-current");
    await page.goBack(); await restoredRead;
    await expect(page.locator("#sessionDrawer")).toBeVisible(); await expect(page).toHaveURL(/sessionId=mock-current/);
  } finally { held.release(); }
});
