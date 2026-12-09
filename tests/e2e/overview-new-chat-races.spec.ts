import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";

test("pinned candidate discovery cannot open or create over newer overview navigation", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { defaults: { pinNewSessions: true } } });
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }] });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  try {
    await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
    await page.route(/\/api\/state\?.*includeSessionUiState=false/, async route => { const response = await route.fetch(); entered(); await gate; await route.fulfill({ response }); });
    await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click()); await held;
    await openAllLaneOverview(page);
    const mutations: string[] = []; page.on("request", request => { if (request.method() === "POST") mutations.push(new URL(request.url()).pathname); });
    const finished = page.waitForEvent("requestfinished", request => request.url().includes("includeSessionUiState=false")); release(); await finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect(page.locator("#messages")).toBeHidden();
    expect(mutations.filter(path => ["/api/sessions/new", "/api/sessions/open", "/api/session-ui-state/read"].includes(path))).toEqual([]);
  } finally { release?.(); await page.request.patch("/api/settings", { data: { defaults: { pinNewSessions: false } } }); }
});

test("confirmed-empty overview new-chat failure is visible and can be retried without opening the old session", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }] });
  // Start restored overview with an unknown return: cached known returns now
  // deliberately skip discovery and are covered by overview-cached-return.
  await page.addInitScript(() => history.replaceState({ ...history.state, piWebSessionId: "unknown-return", piWebMainView: { kind: "overview", returnSessionId: "unknown-return" } }, "", "?sessionId=unknown-return"));
  await page.route(/\/api\/sessions(?:\?|$)/, async route => { const response = await route.fetch(); const data = await response.json(); await route.fulfill({ json: { ...data, sessions: [] } }); });
  await page.goto("/"); await page.waitForLoadState("networkidle"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  let attempts = 0;
  await page.route("**/api/sessions/new", async route => {
    if (++attempts === 1) await route.fulfill({ status: 503, body: "controlled new-chat failure" });
    else await route.continue();
  });
  const seen: string[] = []; page.on("request", request => seen.push(new URL(request.url()).pathname));
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator(".overviewNavigationError")).toContainText("controlled new-chat failure");
  await expect(page.locator("body")).toHaveAttribute("data-main-view", "overview"); await expect(page.locator("#messages")).toBeHidden();
  expect(seen.filter(path => ["/api/state", "/api/messages", "/api/sessions/open", "/api/session-ui-state/read"].includes(path))).toEqual([]);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0); await expect(page.locator("#messages")).toBeVisible();
  await expect(page).not.toHaveURL(/sessionId=mock-current/); expect(attempts).toBe(2);
});
