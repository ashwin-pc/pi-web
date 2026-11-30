import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test("overview restores local open state and controls without reading covered session", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }], sessionUnreadStates: [] });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByRole("tab", { name: "All lanes", exact: true }).click();
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search lanes" }).fill("mock");
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread");
  const reads: string[] = [];
  page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.url()); });
  await page.reload();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
  await expect(page.getByRole("searchbox", { name: "Search lanes" })).toHaveValue("mock");
  await expect(page.getByRole("tab", { name: "All lanes", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Show read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread");
  expect(reads).toEqual([]);
  await page.keyboard.press("Escape"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});

test("newer open/close intent wins over a delayed saved-open startup", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "pinned", layout: "cards", showRead: false, search: "", scrollTop: 0 })));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let seen!: () => void;
  const pending = new Promise<void>(resolve => { seen = resolve; });
  await page.route("**/api/session-ui-state", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch(); seen(); await gate; await route.fulfill({ response });
  });
  await page.goto("/"); await pending;
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search lanes" }).fill("new intent");
  await page.evaluate(() => {
    // Hold only the close's native DOM callback: initialization must settle
    // while the physical cover still exists but desired persisted state=false.
    document.startViewTransition = ((apply: () => void) => {
      let done!: () => void;
      const finished = new Promise<void>(resolve => { done = resolve; });
      (window as unknown as { finishHeldOverviewClose: () => void }).finishHeldOverviewClose = () => { apply(); done(); };
      return { ready: Promise.resolve(), updateCallbackDone: finished, finished, skipTransition() {} };
    }) as typeof document.startViewTransition;
  });
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(1);
  release();
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.waitForTimeout(150);
  await page.locator(".sessionLaneDrawerBody").evaluate(el => el.dispatchEvent(new Event("scroll")));
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).open)).toBe(false);
  await page.evaluate(() => (window as unknown as { finishHeldOverviewClose: () => void }).finishHeldOverviewClose());
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!))).toMatchObject({ open: false, layout: "list", search: "new intent" });
});

test("unavailable initialization does not create a phantom overview cover", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "pinned", layout: "cards", showRead: false, search: "", scrollTop: 0 })));
  await page.route("**/api/session-ui-state", route => route.fulfill({ status: 503, json: { ok: false, error: "fixture unavailable" } }));
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await page.getByRole("button", { name: "Session overview", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).open)).toBe(false);
});

test("removed persisted lane falls back to an existing lane", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "deleted-lane", layout: "cards", showRead: false, search: "", scrollTop: 0 })));
  await page.goto("/");
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
});
