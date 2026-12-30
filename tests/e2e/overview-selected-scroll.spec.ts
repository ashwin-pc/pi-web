import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

test("return target reveals once while saved scroll and explicit filters remain authoritative", async ({ page }) => {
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
  await page.getByRole("button", { name: /^Session overview — / }).click();
  const body = page.locator(".sessionLaneDrawerBody");
  const selected = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');
  await expect(selected).toHaveClass(/return-target/);
  await expect(selected).toBeInViewport(); expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const savedScroll = await body.evaluate(el => el.scrollTop);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).scrollTop)).toBe(savedScroll);
  await page.reload();
  await expect(selected).toBeInViewport();
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(savedScroll);
  await body.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: "mock-current" } });
  await expect(selected.locator(".sessionLaneDrawerStatus")).toHaveText("Unread");
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  await showOverviewOptions(page);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
  // Observe steady-state List traffic, not legitimate Cards work initiated
  // while the preceding scroll/click interaction was still in flight.
  const previewRequests: string[] = [];
  page.on("request", request => { if (request.url().includes("/response-previews?")) previewRequests.push(request.url()); });
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  await page.getByRole("button", { name: "Filter sessions by bucket", exact: true }).click();
  await page.getByRole("button", { name: "Show Green bucket", exact: true }).click();
  await expect(selected).toBeHidden();
  await expect(selected).not.toBeInViewport();
  await page.reload();
  await expect(page.locator(".sessionLaneDrawer")).toHaveAttribute("data-layout", "list");
  await expect(page.locator('.sessionLaneDrawerBucketFilters [aria-label="Show Green bucket"]')).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toBeHidden();
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await page.getByRole("button", { name: /^Session overview — / }).click();
  await expect(selected).toBeHidden();
  await expect(selected).not.toBeInViewport();
  expect(previewRequests).toEqual([]); // List and its hidden retained cards never hydrate.
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
});

for (const outcome of ["metadata failure", "confirmed empty", "newer scroll", "keyboard intent", "scrollbar pointer"] as const) test(`pending scroll settles after ${outcome} without persisting the temporary empty zero`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  const since = "2026-01-01T00:00:00.000Z";
  const lanes = outcome === "confirmed empty" ? [] : Array.from({ length: 24 }, (_, index) => ({ sessionId: `pending-scroll-${index}`, lane: "pinned" as const, since }));
  await seedSessionUiState(page, { lanes });
  await seedOverviewHistory(page, { showRead: true, layout: "list", lane: "all", scrollTop: 400 });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const held = new Promise<void>(resolve => { entered = resolve; });
  await page.route(/\/api\/sessions(?:\?|$)/, async route => {
    const response = await route.fetch(); const data = await response.json(); entered(); await gate;
    if (outcome === "metadata failure") await route.fulfill({ status: 503, body: "controlled metadata failure" });
    else await route.fulfill({ json: { ...data, ...(outcome === "confirmed empty" ? { sessions: [] } : {}) } });
  });
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).scrollTop);
  try {
    const uiReady = page.waitForResponse(response => new URL(response.url()).pathname === "/api/session-ui-state");
    await page.goto("/"); await held; await uiReady;
    const body = page.locator(".sessionLaneDrawerBody"); await expect(body).toBeVisible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await stored()).toBe(400);
    const userScroll = ["newer scroll", "keyboard intent", "scrollbar pointer"].includes(outcome);
    if (userScroll) {
      await body.evaluate((el, intent) => {
        if (intent === "keyboard intent") el.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
        else if (intent === "scrollbar pointer") el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        else el.dispatchEvent(new WheelEvent("wheel"));
        el.scrollTop = 120; el.dispatchEvent(new Event("scroll"));
      }, outcome);
      await expect.poll(stored).toBe(120);
    }
    const metadataDone = page.waitForResponse(response => /\/api\/sessions(?:\?|$)/.test(response.url()));
    release(); await (await metadataDone).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (outcome === "confirmed empty") { expect(await body.evaluate(el => el.scrollTop)).toBe(0); await expect.poll(stored).toBe(0); }
    else if (userScroll) { expect(await body.evaluate(el => el.scrollTop)).toBe(120); expect(await stored()).toBe(120); }
    else {
      await body.evaluate(el => { el.scrollTop = 80; el.dispatchEvent(new Event("scroll")); });
      await expect.poll(stored).toBe(80);
    }
  } finally { release(); }
});
