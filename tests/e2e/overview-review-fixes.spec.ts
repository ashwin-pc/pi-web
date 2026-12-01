import { expect, test, type Page } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
import { sessionLaneMeta } from "../../src/sessions/lanes.js";
import { panelOverlayModeQuery } from "../../src/layout/responsive.js";
import { settleForAutomaticRead } from "./helpers/automaticRead.js";
const now = "2026-01-01T00:00:00.000Z";
const unread = async (page: Page, id = "mock-current") => {
  await page.request.post("/api/session-ui-state/unread", { data: { sessionId: id } });
  if (id === "mock-current") await settleForAutomaticRead(page, id);
};
const unreadIds = async (page: Page) => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.sessionUnreadStates.map((entry: { sessionId: string }) => entry.sessionId);
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: now }, { sessionId: "mock-older", lane: "parked", since: now }] });
});
for (const dismiss of ["button", "Escape", "backdrop"] as const) test(`${dismiss} dismissal canonically reads the revealed conversation once`, async ({ page }) => {
  await page.goto("/"); await openAllLaneOverview(page); await unread(page);
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread");
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.postDataJSON()?.sessionId); });
  if (dismiss === "button") await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  else if (dismiss === "Escape") await page.keyboard.press("Escape");
  else await page.locator(".sessionLaneDrawerBackdrop").dispatchEvent("click");
  await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
  expect(reads).toEqual(["mock-current"]);
  await page.keyboard.press("Escape"); expect(reads).toEqual(["mock-current"]);
});
for (const destination of ["session", "Recents", "inspector"] as const) test(`${destination} exit reconciles only the conversation actually revealed`, async ({ page }) => {
  await page.goto("/"); await openAllLaneOverview(page); await unread(page); await unread(page, "mock-older");
  const reads: string[] = []; page.on("request", request => { if (request.url().endsWith("/api/session-ui-state/read")) reads.push(request.postDataJSON()?.sessionId); });
  if (destination === "Recents") await page.getByRole("button", { name: "Recents", exact: true }).click();
  else if (destination === "session") await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();
  else { await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerActions').click(); await page.locator(".sessionInspector").getByRole("button", { name: "↗ Open", exact: true }).click(); }
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  if (destination === "Recents") {
    if (await page.evaluate(query => matchMedia(query).matches, panelOverlayModeQuery)) {
      expect(await unreadIds(page)).toContain("mock-current"); expect(reads).not.toContain("mock-current");
    } else await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
    await page.locator("#sessionCloseButton").click();
    await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
  } else {
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session"); await expect.poll(() => unreadIds(page)).not.toContain("mock-older");
    expect(await unreadIds(page)).toContain("mock-current"); expect(reads).not.toContain("mock-current");
  }
});
test("saved-open dismissal reads current, while background dismissal does not", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, open: true, lane: "all", layout: "list", showRead: true, search: "", scrollTop: 0 })));
  await page.goto("/"); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await unread(page);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
  await openAllLaneOverview(page); await unread(page);
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => true }));
  await page.getByRole("button", { name: "Close session overview", exact: true }).click(); expect(await unreadIds(page)).toContain("mock-current");
  await page.evaluate(() => { delete (document as unknown as Record<string, unknown>).hidden; document.dispatchEvent(new Event("visibilitychange")); });
  await expect.poll(() => unreadIds(page)).not.toContain("mock-current");
});
test("launcher retains focused lane icon/name/highlight and opaque sticky geometry", async ({ page }) => {
  await page.goto("/"); await openAllLaneOverview(page);
  await page.locator('[data-lane="parked"].sessionLaneDrawerSection .sessionLaneDrawerHeading').click();
  const launcher = page.locator(".sessionOverviewButton"); await expect(launcher).toHaveAttribute("aria-label", "Session overview — Parked"); await expect(launcher).toHaveClass(/\bcur\b/);
  await expect(launcher.locator("path")).toHaveAttribute("d", sessionLaneMeta.parked.path);
  await openAllLaneOverview(page); await page.locator('[data-lane="bookmarks"].sessionLaneDrawerSection .sessionLaneDrawerHeading').click();
  await expect(launcher).toHaveAttribute("aria-label", "Session overview — Bookmarks"); await expect(launcher.locator("path")).toHaveAttribute("d", sessionLaneMeta.bookmarks.path);
  await openAllLaneOverview(page); await page.locator('[data-lane="pinned"].sessionLaneDrawerSection .sessionLaneDrawerHeading').click();
  await expect(launcher).toHaveAttribute("aria-label", "Session overview — Pinned"); await expect(launcher).not.toHaveClass(/\bcur\b/);
  const style = await launcher.evaluate(el => { const s = getComputedStyle(el); return { background: s.backgroundColor, border: s.borderRightWidth, width: s.width, position: s.position }; });
  expect(style.background).not.toBe("rgba(0, 0, 0, 0)"); expect(style.background).not.toBe("transparent"); expect(style.border).toBe("1px"); expect(style.width).toBe("38px"); expect(style.position).toBe("sticky");
});
test("metadata patches do not persist preferences; scroll writes coalesce and close/pagehide flush latest intent", async ({ page }) => {
  await seedSessionUiState(page, { lanes: ["mock-current", ...Array.from({ length: 30 }, (_, index) => `storage-${index}`)].map(sessionId => ({ sessionId, lane: "pinned", since: now })) });
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    (window as unknown as { overviewWrites: number }).overviewWrites = 0;
    Storage.prototype.setItem = function(key, value) { if (key === "pi-web.session-overview.v1") (window as unknown as { overviewWrites: number }).overviewWrites++; return original.call(this, key, value); };
  });
  await page.goto("/"); await openAllLaneOverview(page);
  const writes = () => page.evaluate(() => (window as unknown as { overviewWrites: number }).overviewWrites);
  await page.evaluate(() => { (window as unknown as { overviewWrites: number }).overviewWrites = 0; });
  await unread(page); await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerStatus')).toHaveText("Unread"); expect(await writes()).toBe(0);
  const body = page.locator(".sessionLaneDrawerBody");
  await body.evaluate(el => { for (let index = 0; index < 20; index++) { el.scrollTop = 200 + index; el.dispatchEvent(new Event("scroll")); } });
  await expect.poll(writes).toBe(1);
  await body.evaluate(el => { el.scrollTop = 300; el.dispatchEvent(new Event("scroll")); });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).scrollTop)).toBe(300);
  await body.evaluate(el => { el.scrollTop = 350; el.dispatchEvent(new Event("scroll")); });
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).open)).toBe(false);
  const closedWrites = await writes(); await unread(page); await page.waitForTimeout(150); expect(await writes()).toBe(closedWrites);
});
test("default hidden-read and filtered drag handles explain how to enable reordering", async ({ page }) => {
  await page.goto("/"); await page.getByRole("button", { name: /^Session overview — / }).click();
  const handle = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDragHandle');
  await expect(handle).toBeDisabled(); await expect(handle).toHaveAttribute("title", /Enable Show read/);
  await page.getByRole("button", { name: "Show read", exact: true }).click(); await expect(handle).toBeEnabled();
  await page.getByRole("searchbox").fill("mock"); await expect(handle).toHaveAttribute("title", /Clear search/);
  await page.getByRole("searchbox").fill("");
  await page.getByRole("button", { name: "Filter lanes by bucket" }).click(); await page.getByRole("button", { name: "Show Blue bucket", exact: true }).click();
  await expect(handle).toHaveAttribute("title", /Show all buckets/);
});
test("detached scroll owners cannot overwrite a rebuilt or closed overview's preferences", async ({ page }) => {
  const entries = ["mock-current", ...Array.from({ length: 30 }, (_, index) => `owner-${index}`)].map(sessionId => ({ sessionId, lane: "pinned", since: now }));
  await seedSessionUiState(page, { lanes: entries });
  await page.goto("/"); await openAllLaneOverview(page);
  await page.evaluate(() => {
    (window as unknown as { oldBody: Element }).oldBody = document.querySelector(".sessionLaneDrawerBody")!;
    const original = Storage.prototype.setItem;
    (window as unknown as { ownerWrites: number }).ownerWrites = 0;
    Storage.prototype.setItem = function(key, value) { if (key === "pi-web.session-overview.v1") (window as unknown as { ownerWrites: number }).ownerWrites++; return original.call(this, key, value); };
  });
  const writes = () => page.evaluate(() => (window as unknown as { ownerWrites: number }).ownerWrites);
  await seedSessionUiState(page, { lanes: [...entries, { sessionId: "owner-extra", lane: "pinned", since: now }] });
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="owner-extra"]')).toBeVisible();
  await page.locator(".sessionLaneDrawerBody").evaluate(el => { el.scrollTop = 333; el.dispatchEvent(new Event("scroll")); });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  const saved = await page.evaluate(() => localStorage.getItem("pi-web.session-overview.v1"));
  expect(JSON.parse(saved!).scrollTop).toBe(333);
  const disturbOld = () => page.evaluate(() => {
    const old = (window as unknown as { oldBody: HTMLElement }).oldBody;
    Object.defineProperty(old, "scrollTop", { configurable: true, value: 777 });
    old.dispatchEvent(new Event("scroll"));
  });
  const beforeStale = await writes();
  await disturbOld(); await page.waitForTimeout(150);
  expect(await page.evaluate(() => localStorage.getItem("pi-web.session-overview.v1"))).toBe(saved); expect(await writes()).toBe(beforeStale);
  await page.getByRole("button", { name: "Close session overview", exact: true }).click();
  const closed = await page.evaluate(() => localStorage.getItem("pi-web.session-overview.v1")), closedWrites = await writes();
  await disturbOld(); await page.waitForTimeout(150);
  expect(await page.evaluate(() => localStorage.getItem("pi-web.session-overview.v1"))).toBe(closed); expect(await writes()).toBe(closedWrites);
});
test("overflowing tabs scroll under an opaque stationary launcher", async ({ page }) => {
  const entries = ["mock-current", ...Array.from({ length: 24 }, (_, index) => `overflow-${index}`)].map(sessionId => ({ sessionId, lane: "pinned", since: now }));
  await seedSessionUiState(page, { lanes: entries }); await page.goto("/");
  const launcher = page.locator(".sessionOverviewButton"), bar = page.locator("#sessionBar");
  await expect(launcher).toBeVisible(); await expect.poll(() => bar.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const before = (await launcher.boundingBox())!;
  await bar.evaluate(el => { el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event("scroll")); });
  const after = (await launcher.boundingBox())!; expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
  expect(await bar.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  expect(await launcher.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  expect(await launcher.evaluate(el => getComputedStyle(el).borderRightWidth)).toBe("1px");
});
