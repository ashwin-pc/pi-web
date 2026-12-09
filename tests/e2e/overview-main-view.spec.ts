import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
const stamp = "2026-01-01T00:00:00.000Z";
async function setup(page: Page) {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: stamp }], sessionUnreadStates: [{ sessionId: "mock-current", unreadAt: stamp, updatedAt: stamp }] });
}
async function overviewBoot(page: Page, returnSessionId = "mock-current") {
  await page.addInitScript(returnSessionId => {
    if (!history.state?.piWebMainView) history.replaceState({ ...history.state, piWebSessionId: returnSessionId, piWebMainView: { kind: "overview", returnSessionId } }, "", `?sessionId=${returnSessionId}`);
    localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, showRead: true, layout: "list", lane: "all" }));
  }, returnSessionId);
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Session overview", exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
}
function requests(page: Page) {
  const seen: string[] = [];
  page.on("request", request => seen.push(new URL(request.url()).pathname));
  return seen;
}
const forbidden = (seen: string[]) => seen.filter(path => ["/api/state", "/api/messages", "/api/session-ui-state/read", "/api/sessions/open"].includes(path));
async function unread(page: Page) {
  return (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
}

test("history overview boot and reload never open/load/read a conversation", async ({ page }) => {
  await setup(page); const seen = requests(page); await overviewBoot(page);
  expect(forbidden(seen)).toEqual([]); expect(await unread(page)).toContain("mock-current");
  await expect(page.locator("#messages")).toBeHidden(); await expect(page.locator("#promptForm")).toBeHidden();
  await expect(page.locator("#messages")).toHaveJSProperty("inert", true);
  seen.length = 0; await page.reload(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  expect(forbidden(seen)).toEqual([]); expect(await unread(page)).toContain("mock-current");
});

test("legacy localStorage open cannot override conversation boot", async ({ page }) => {
  await setup(page);
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true })));
  await page.goto("/?sessionId=mock-current"); await expect(page.locator("#messages")).toBeVisible(); await page.waitForLoadState("networkidle");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await expect.poll(() => unread(page)).not.toContain("mock-current");
});

test("leaving overview really opens the same session and marks even manual unread read", async ({ page }) => {
  await setup(page); await overviewBoot(page); const seen = requests(page);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0); await expect(page.locator("#messages")).toBeVisible();
  await expect.poll(() => unread(page)).not.toContain("mock-current");
  expect(seen).toContain("/api/sessions/open"); expect(seen).toContain("/api/session-ui-state/read");
  expect(await page.evaluate(() => history.state.piWebMainView)).toEqual({ kind: "conversation" });
});

test("held failed open leaves overview for conversation loading then repairs the current entry without reading", async ({ page }) => {
  await setup(page); await overviewBoot(page); const seen = requests(page);
  const before = await page.evaluate(() => ({ state: history.state, length: history.length, url: location.href }));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/sessions/open", async route => { entered(); await gate; await route.fulfill({ status: 503, body: "controlled open failure" }); });
  try {
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await held;
    await expect(page.locator("body")).toHaveAttribute("data-main-view", "conversation"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    release(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect(page.locator(".overviewNavigationError")).toContainText("controlled open failure");
    expect(await page.evaluate(() => ({ state: history.state, url: location.href }))).toEqual({ state: before.state, url: before.url });
    expect(await page.evaluate(() => history.length)).toBe(before.length + 1);
    expect(seen).not.toContain("/api/session-ui-state/read"); expect(await unread(page)).toContain("mock-current");
  } finally { release(); }
});

test("Recents and its same-view history traversal do not open a conversation", async ({ page }) => {
  await setup(page); await overviewBoot(page); const seen = requests(page);
  await page.getByRole("button", { name: "Recents", exact: true }).click(); await expect(page.locator("#sessionDrawer")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-main-view", "overview");
  await page.goBack(); await expect(page.locator("#sessionDrawer")).toBeHidden(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  expect(forbidden(seen)).toEqual([]); expect(await unread(page)).toContain("mock-current");
});

test("Back/Forward restores overview versus the same conversation through actual open", async ({ page }) => {
  await setup(page); await overviewBoot(page);
  const closed = page.waitForResponse(response => response.url().endsWith("/api/session-ui-state/read") && response.request().postDataJSON().sessionId === "mock-current");
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  // Visible loading chrome/networkidle is not canonical open completion. Its
  // legitimate conversation requests must finish before observing the whole Back transition.
  await (await closed).finished(); await expect(page.locator("#messages")).toBeVisible();
  const seen = requests(page); await page.goBack(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.waitForLoadState("networkidle");
  expect(forbidden(seen)).toEqual([]); seen.length = 0;
  await page.goForward(); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0); await expect(page.locator("#messages")).toBeVisible();
  await expect.poll(() => seen.includes("/api/sessions/open")).toBe(true);
});

test("previous conversation finishes as raw server unread while overview is the main view", async ({ page }) => {
  await setup(page); await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Session overview — / }).click(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  const seen = requests(page);
  for (const type of ["agent_start", "agent_end", "agent_settled"]) await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId: "mock-current", event: { type } } });
  await expect.poll(() => unread(page)).toContain("mock-current");
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread");
  expect(seen).not.toContain("/api/session-ui-state/read"); expect(seen).not.toContain("/api/messages");
  await expect(page.locator("#messages")).toBeHidden();
});

for (const fail of [false, true]) test(`panel push during a held open survives completion (failure=${fail})`, async ({ page }) => {
  await setup(page); await overviewBoot(page);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/sessions/open", async route => {
    const response = fail ? undefined : await route.fetch(); entered(); await gate;
    if (fail) await route.fulfill({ status: 503, body: "held open failure" }); else await route.fulfill({ response });
  });
  try {
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await held;
    await page.locator("#filesButton").evaluate((button: HTMLButtonElement) => button.click()); await expect(page.locator("#filesPanel")).toBeVisible();
    const panelState = await page.evaluate(() => history.state.piWebPanels);
    const seen = requests(page); release();
    if (fail) await expect(page.locator(".overviewNavigationError")).toBeVisible(); else await expect.poll(() => unread(page)).not.toContain("mock-current");
    expect(await page.evaluate(() => history.state.piWebPanels)).toEqual(panelState); await expect(page.locator("#filesPanel")).toBeVisible();
    if (fail) { expect(await page.evaluate(() => history.state.piWebMainView.kind)).toBe("overview"); expect(seen).not.toContain("/api/session-ui-state/read"); }
    else expect(await page.evaluate(() => history.state.piWebMainView.kind)).toBe("conversation");
    await page.goBack();
    if (fail) await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); else await expect(page.locator("#filesPanel")).toBeHidden();
  } finally { release(); }
});

test("held unknown-return Close metadata cannot reopen after newer conversation and overview navigation", async ({ page }) => {
  await setup(page); await overviewBoot(page, "unknown-return");
  let release!: () => void, entered!: () => void; let first = true;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route(/\/api\/sessions(?:\?|$)/, async route => {
    if (!first) { await route.continue(); return; } first = false;
    const response = await route.fetch(); entered(); await gate; await route.fulfill({ response });
  });
  try {
    await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await held;
    const seen = requests(page);
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click(); await expect(page.locator("#messages")).toBeVisible();
    await expect.poll(() => unread(page)).not.toContain("mock-current");
    await page.getByRole("button", { name: /^Session overview — / }).click(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    const finished = page.waitForEvent("requestfinished", r => /\/api\/sessions(?:\?|$)/.test(r.url())); release(); await finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); expect(seen.filter(path => path === "/api/sessions/open")).toHaveLength(1);
  } finally { release(); }
});

test("late new-chat response cannot activate over a newer overview intent", async ({ page }) => {
  await setup(page); await page.goto("/?sessionId=mock-current"); await page.waitForLoadState("networkidle");
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route("**/api/sessions/new", async route => { const response = await route.fetch(); entered(); await gate; await route.fulfill({ response }); });
  try {
    await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click()); await held;
    await page.getByRole("button", { name: /^Session overview — / }).click(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    const seen = requests(page); const finished = page.waitForEvent("requestfinished", r => r.url().endsWith("/api/sessions/new")); release(); await finished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); expect(forbidden(seen)).toEqual([]);
    expect(await page.evaluate(() => history.state.piWebMainView)).toEqual({ kind: "overview", returnSessionId: "mock-current" });
  } finally { release(); }
});
