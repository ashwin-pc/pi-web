import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

test("overview restores history view and local controls without opening or reading a session", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }] });
  await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await showOverviewOptions(page);
  await page.getByRole("button", { name: "List", exact: true }).click(); await page.getByRole("tab", { name: "Pinned", exact: true }).click();
  await page.getByRole("button", { name: "Show read", exact: true }).click(); await page.getByRole("searchbox", { name: "Search this window" }).fill("mock");
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  const requests: string[] = []; page.on("request", request => requests.push(new URL(request.url()).pathname));
  await page.reload(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  await showOverviewOptions(page);
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list"); await expect(page.getByRole("searchbox", { name: "Search this window" })).toHaveValue("mock");
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Show read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread");
  expect(requests.filter(path => ["/api/state", "/api/messages", "/api/session-ui-state/read"].includes(path))).toEqual([]);
  await page.keyboard.press("Escape"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0); await page.waitForLoadState("networkidle");
  await page.reload(); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});

test("slow preference initialization cannot resurrect overview after a newer session-open intent", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedOverviewHistory(page, { lane: "pinned", layout: "cards", showRead: false, search: "", scrollTop: 0 });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/session-ui-state", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch(); entered(); await gate; await route.fulfill({ response });
  });
  try {
    await page.goto("/"); await held; await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    await showOverviewOptions(page);
    await page.getByRole("button", { name: "List", exact: true }).click(); await page.getByRole("searchbox").fill("new intent");
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    release(); await page.waitForLoadState("networkidle"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    const preferences = await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!));
    expect(preferences).toMatchObject({ layout: "list", search: "new intent" }); expect(preferences).not.toHaveProperty("open");
  } finally { release(); }
});

test("unavailable preferences do not change the history-owned overview view", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await seedOverviewHistory(page, { lane: "pinned", layout: "cards" });
  await page.route("**/api/session-ui-state", route => route.fulfill({ status: 503, json: { ok: false, error: "fixture unavailable" } }));
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => history.state.piWebMainView.kind)).toBe("overview"); await expect(page.locator("#messages")).toBeHidden();
});

test("removed local lane falls back without overriding the history main view", async ({ page }) => {
  await page.request.post("/api/mock/reset"); await seedOverviewHistory(page, { lane: "deleted-lane", layout: "cards", showRead: false });
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true");
});
